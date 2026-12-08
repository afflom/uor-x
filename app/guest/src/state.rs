//! A value as bytes and back: the form `holo_state` gives a session's resident state in, and `holo_restore` takes it
//! back (`hologram:guest/core-wasm@3`, the checkpoint world).
//!
//! The bytes are canonical: a value is written as the distinct values it is made of, each once, children before
//! parents, in the order a left-to-right walk first finishes them, and the value itself last. Two values that are
//! equal are written as the same bytes, however their parts were shared when they were built, so a host can name a
//! state by the κ of its bytes. Read back, every value written once is one shared value again.
//!
//! The bytes begin with the magic (format.json `state.magic`) and the SHA-256 of the program the state belongs to: a
//! state is a value of one program's types (its constructor tags and field names are that program's numbering), so a
//! state is restored only into the program that wrote it. Then the number of values, then each value: its kind
//! (format.json `state.numbers.kind`), then
//!   a number: its sign and its magnitude's bytes, least significant first (`Num` and `Big` alike);
//!   bytes or a string: its length and its bytes;
//!   a truth value: 0 or 1;
//!   a list (`List.nil`, or `List.cons` cells that end in one): its count of elements, and each element's position;
//!   a constructor: its tag, its count of fields, and each field's position in the list;
//!   a record: its count of fields, then each field's name and its value's position;
//!   a value held elsewhere (`kappa`): the κ of the fragment that holds it, its raw digest (format.json
//!   `skeleton.bytes` of them).
//! A list is one value, as it is one value to the program that reads it: a list of n elements is written in its n
//! positions, not as n constructors of two fields each, and read back as the cells it was.
//! Every count, length, tag and position is an unsigned LEB128 number. Anything else is a trap.
//!
//! A fragment is a state too, whose value is the one its κ names. Read, a `kappa` value is a lazy value
//! (lib.rs `V::Lazy`), every one of a κ the same; written, a lazy value the host never supplied is a `kappa` value
//! again, and one it supplied is the value it is. So a value and its parts held elsewhere are written differently
//! from the same value whole: the host, which splits a state into fragments, splits every state it is given at the
//! same places, and a state's κ stays a function of its content.

use crate::int::Big;
use crate::{ctor, lazy, norm, sha256, trap, Fields, Items, KAPPA_BYTES, SHA256_BYTES, V};
use alloc::rc::Rc;
use alloc::vec::Vec;

/// The magic and a value's kinds (format.json `state`), which app/host/equations.mjs reads by it too.
use crate::format::program::tag::{LIST_CONS, LIST_NIL};
use crate::format::state::kind::{BYTES, CONSTRUCTOR, KAPPA, LIST, NUMBER, RECORD, STRING, TRUTH, UNIT};
const MAGIC: &[u8] = &crate::format::state::MAGIC;

/// LEB128: seven bits of a number to each byte, least significant first; the top bit says another byte follows.
const SEVEN: u32 = 7;
const MORE: u8 = 1 << SEVEN;
const LOW: u64 = (MORE as u64) - 1;

fn leb(out: &mut Vec<u8>, mut n: u64) {
    loop {
        let low = (n & LOW) as u8;
        n >>= SEVEN;
        if n == 0 {
            out.push(low);
            return;
        }
        out.push(low | MORE);
    }
}

/// A table from keys to positions, open addressing over a power-of-two array of slots. A key is a run of bytes kept
/// in `keys`; a slot holds the position plus one, zero when empty.
struct Table {
    slots: Vec<u32>,
    starts: Vec<usize>,
    keys: Vec<u8>,
}

/// FNV-1a, 64-bit: the offset basis and prime the algorithm fixes.
const FNV_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

fn hash(bytes: &[u8]) -> u64 {
    bytes.iter().fold(FNV_BASIS, |h, b| (h ^ *b as u64).wrapping_mul(FNV_PRIME))
}

impl Table {
    fn new() -> Table {
        Table { slots: alloc::vec![0; 2], starts: alloc::vec![0], keys: Vec::new() }
    }

    fn key(&self, position: usize) -> &[u8] {
        &self.keys[self.starts[position]..self.starts[position + 1]]
    }

    /// The position of `key`, adding it as the next position when it is new. Returns `(position, added)`.
    fn intern(&mut self, key: &[u8]) -> (u32, bool) {
        let mask = self.slots.len() - 1;
        let mut at = hash(key) as usize & mask;
        loop {
            match self.slots[at] {
                0 => break,
                held => {
                    if self.key(held as usize - 1) == key {
                        return (held - 1, false);
                    }
                    at = (at + 1) & mask;
                }
            }
        }
        let position = self.starts.len() - 1;
        self.keys.extend_from_slice(key);
        self.starts.push(self.keys.len());
        self.slots[at] = position as u32 + 1;
        // Grown when half full, so a probe ends at an empty slot.
        if 2 * self.starts.len() > self.slots.len() {
            let mut slots = alloc::vec![0u32; 2 * self.slots.len()];
            let mask = slots.len() - 1;
            for p in 0..self.starts.len() - 1 {
                let mut at = hash(self.key(p)) as usize & mask;
                while slots[at] != 0 {
                    at = (at + 1) & mask;
                }
                slots[at] = p as u32 + 1;
            }
            self.slots = slots;
        }
        (position as u32, true)
    }
}

/// Where a shared part was already written, by the address of what it shares: a part reached twice is walked once.
struct Seen {
    slots: Vec<(usize, u32)>,
    count: usize,
}

impl Seen {
    fn new() -> Seen {
        Seen { slots: alloc::vec![(0, 0); 2], count: 0 }
    }

    fn at(&self, address: usize) -> usize {
        let mask = self.slots.len() - 1;
        let mut at = hash(&address.to_le_bytes()) as usize & mask;
        while self.slots[at].0 != 0 && self.slots[at].0 != address {
            at = (at + 1) & mask;
        }
        at
    }

    fn get(&self, address: usize) -> Option<u32> {
        let slot = self.slots[self.at(address)];
        if slot.0 == address { Some(slot.1) } else { None }
    }

    fn put(&mut self, address: usize, position: u32) {
        let at = self.at(address);
        if self.slots[at].0 == 0 {
            self.count += 1;
        }
        self.slots[at] = (address, position);
        if 2 * self.count > self.slots.len() {
            let grown = alloc::vec![(0, 0); 2 * self.slots.len()];
            let old = core::mem::replace(&mut self.slots, grown);
            self.count = 0;
            for (address, position) in old {
                if address != 0 {
                    self.put(address, position);
                }
            }
        }
    }
}

/// The address a value shares its parts at, when it has shared parts.
fn shared(v: &V) -> Option<usize> {
    match v {
        V::Ctor(_, items) => Some(Rc::as_ptr(items) as *const u8 as usize),
        V::Rec(fields) => Some(Rc::as_ptr(fields) as *const u8 as usize),
        V::Bytes(b) | V::Str(b) => Some(Rc::as_ptr(b) as usize),
        V::Big(b) => Some(Rc::as_ptr(b) as usize),
        V::Lazy(l) => Some(Rc::as_ptr(l) as usize),
        _ => None,
    }
}

/// `v` as it is written: a lazy value the host supplied as the value supplied, any other as it is.
fn as_written(v: &V) -> V {
    match v {
        V::Lazy(l) => match l.value.get() {
            Some(supplied) => supplied.clone(),
            None => v.clone(),
        },
        _ => v.clone(),
    }
}

/// Whether the value written at `position` is of `v`'s kind (and, for a constructor, has its tag): two values of
/// different kinds can share one part (a string and the bytes it encodes to), so a part's address alone is not
/// enough to say a value was written.
fn same_kind(table: &Table, position: u32, v: &V) -> bool {
    let key = table.key(position as usize);
    match v {
        V::Ctor(tag, _) => {
            let mut r = Reader { bytes: key, at: 1 };
            (key[0] == LIST && (*tag == LIST_CONS || *tag == LIST_NIL)) || (key[0] == CONSTRUCTOR && r.leb() == *tag as usize)
        }
        V::Rec(_) => key[0] == RECORD,
        V::Bytes(_) => key[0] == BYTES,
        V::Str(_) => key[0] == STRING,
        V::Big(_) => key[0] == NUMBER,
        V::Lazy(_) => key[0] == KAPPA,
        _ => false,
    }
}

/// The elements of `v` when it is a list: `List.nil`, or `List.cons` cells that end in one; a cell held elsewhere
/// is in the list when it is supplied, and ends a list of constructors when it is not.
fn listed(v: &V) -> Option<Vec<V>> {
    let mut elements = Vec::new();
    let mut at = as_written(v);
    loop {
        let next = match &at {
            V::Ctor(LIST_NIL, items) if items.is_empty() => return Some(elements),
            V::Ctor(LIST_CONS, items) if items.len() == 2 => {
                elements.push(items[0].clone());
                as_written(&items[1])
            }
            _ => return None,
        };
        at = next;
    }
}

fn number(out: &mut Vec<u8>, b: &Big) {
    out.push(NUMBER);
    out.push(b.neg as u8);
    let bytes = b.magnitude_bytes();
    leb(out, bytes.len() as u64);
    out.extend_from_slice(&bytes);
}

/// The canonical bytes of `value` for the program whose digest is `program`.
pub fn write(value: &V, program: &[u8; SHA256_BYTES]) -> Vec<u8> {
    let mut table = Table::new();
    let mut seen = Seen::new();
    // A walk with an explicit stack, as the evaluator's: (value, its elements when it is a list, its children's
    // positions so far).
    let value = as_written(value);
    let mut stack: Vec<(V, Option<Vec<V>>, Vec<u32>)> = alloc::vec![(value.clone(), listed(&value), Vec::new())];
    let mut last = 0u32;
    let mut key = Vec::new();
    while let Some((v, elements, done)) = stack.pop() {
        let children: &[V] = match (&elements, &v) {
            (Some(elements), _) => elements,
            (None, V::Ctor(_, items)) => items,
            _ => &[],
        };
        let fields = match &v {
            V::Rec(fields) => fields.len(),
            _ => 0,
        };
        let total = children.len() + fields;
        if done.len() < total {
            let next = as_written(if fields > 0 {
                match &v {
                    V::Rec(f) => &f[done.len()].1,
                    _ => trap(),
                }
            } else {
                &children[done.len()]
            });
            if let Some(position) = shared(&next).and_then(|a| seen.get(a)).filter(|p| same_kind(&table, *p, &next)) {
                let mut done = done;
                done.push(position);
                stack.push((v, elements, done));
            } else {
                let listed = listed(&next);
                stack.push((v, elements, done));
                stack.push((next, listed, Vec::new()));
            }
            continue;
        }
        key.clear();
        match &v {
            V::Num(n) => number(&mut key, &Big::of(i128::from(*n))),
            V::Big(b) => number(&mut key, b),
            V::Bytes(b) | V::Str(b) => {
                key.push(if matches!(v, V::Bytes(_)) { BYTES } else { STRING });
                leb(&mut key, b.len() as u64);
                key.extend_from_slice(b);
            }
            V::Bool(b) => {
                key.push(TRUTH);
                key.push(*b as u8);
            }
            V::Unit => key.push(UNIT),
            V::Ctor(_, _) if elements.is_some() => {
                key.push(LIST);
                leb(&mut key, done.len() as u64);
                for p in &done {
                    leb(&mut key, *p as u64);
                }
            }
            V::Ctor(tag, _) => {
                key.push(CONSTRUCTOR);
                leb(&mut key, *tag as u64);
                leb(&mut key, done.len() as u64);
                for p in &done {
                    leb(&mut key, *p as u64);
                }
            }
            V::Rec(f) => {
                key.push(RECORD);
                leb(&mut key, f.len() as u64);
                for (field, p) in f.iter().zip(done.iter()) {
                    leb(&mut key, field.0 as u64);
                    leb(&mut key, *p as u64);
                }
            }
            V::Lazy(l) => {
                key.push(KAPPA);
                key.extend_from_slice(&l.kappa);
            }
        }
        let (position, _) = table.intern(&key);
        if let Some(address) = shared(&v) {
            seen.put(address, position);
        }
        last = position;
        if let Some((_, _, parent)) = stack.last_mut() {
            parent.push(position);
        }
    }
    let count = table.starts.len() - 1;
    let mut counted = Vec::new();
    leb(&mut counted, count as u64);
    let mut out = Vec::with_capacity(MAGIC.len() + program.len() + counted.len() + table.keys.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(program);
    out.extend_from_slice(&counted);
    out.extend_from_slice(&table.keys);
    // The value itself is the last one finished, which is the last one written.
    if count == 0 || last as usize != count - 1 {
        trap();
    }
    out
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn byte(&mut self) -> u8 {
        match self.bytes.get(self.at) {
            Some(b) => {
                self.at += 1;
                *b
            }
            None => trap(),
        }
    }

    fn take(&mut self, n: usize) -> &[u8] {
        match self.at.checked_add(n) {
            Some(end) if end <= self.bytes.len() => {
                let out = &self.bytes[self.at..end];
                self.at = end;
                out
            }
            _ => trap(),
        }
    }

    fn leb(&mut self) -> usize {
        let mut n: u64 = 0;
        let mut shift = 0u32;
        loop {
            let b = self.byte();
            if shift >= u64::BITS {
                trap();
            }
            n |= ((b as u64) & LOW) << shift;
            if b & MORE == 0 {
                break;
            }
            shift += SEVEN;
        }
        match usize::try_from(n) {
            Ok(n) => n,
            Err(_) => trap(),
        }
    }
}

/// The value `bytes` holds, which `write` wrote for the program whose digest is `program`.
pub fn read(bytes: &[u8], program: &[u8; SHA256_BYTES]) -> V {
    let mut r = Reader { bytes, at: 0 };
    if r.take(MAGIC.len()) != MAGIC || r.take(program.len()) != program {
        trap();
    }
    let count = r.leb();
    let mut values: Vec<V> = Vec::new();
    let nil = ctor(LIST_NIL, []);
    let earlier = |values: &Vec<V>, p: usize| -> V {
        match values.get(p) {
            Some(v) => v.clone(),
            None => trap(),
        }
    };
    for _ in 0..count {
        let v = match r.byte() {
            NUMBER => {
                let neg = r.byte() != 0;
                let n = r.leb();
                norm(Big::from_bytes(r.take(n), neg))
            }
            BYTES => {
                let n = r.leb();
                V::Bytes(Rc::new(r.take(n).to_vec()))
            }
            STRING => {
                let n = r.leb();
                let b = r.take(n).to_vec();
                if core::str::from_utf8(&b).is_err() {
                    trap();
                }
                V::Str(Rc::new(b))
            }
            TRUTH => V::Bool(r.byte() != 0),
            LIST => {
                let n = r.leb();
                let mut elements = Vec::with_capacity(n);
                for _ in 0..n {
                    let p = r.leb();
                    elements.push(earlier(&values, p));
                }
                elements.into_iter().rev().fold(nil.clone(), |tail, element| ctor(LIST_CONS, [element, tail]))
            }
            UNIT => V::Unit,
            CONSTRUCTOR => {
                let tag = r.leb() as u32;
                let n = r.leb();
                let mut items = Vec::with_capacity(n);
                for _ in 0..n {
                    let p = r.leb();
                    items.push(earlier(&values, p));
                }
                V::Ctor(tag, Items::of(items.into()))
            }
            RECORD => {
                let n = r.leb();
                let mut fields = Vec::with_capacity(n);
                for _ in 0..n {
                    let field = r.leb() as u32;
                    let p = r.leb();
                    fields.push((field, earlier(&values, p)));
                }
                V::Rec(Fields::of(fields.into()))
            }
            KAPPA => match <[u8; KAPPA_BYTES]>::try_from(r.take(KAPPA_BYTES)) {
                Ok(kappa) => lazy(kappa),
                Err(_) => trap(),
            },
            _ => trap(),
        };
        values.push(v);
    }
    if r.at != bytes.len() {
        trap();
    }
    match values.pop() {
        Some(v) => v,
        None => trap(),
    }
}

/// The digest a state names its program by: SHA-256 of the program's bytes as the linker placed them.
pub fn program_digest(program: &[u8]) -> [u8; SHA256_BYTES] {
    sha256(program)
}
