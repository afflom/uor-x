//! uor-x's evaluator guest: one fixed Core-Wasm module (`hologram:guest/core-wasm@1`) that runs a κ-root's model.
//!
//! It is prism-code's evaluator guest (prism-code 0.11.14, `guest/evaluator`, which this file was copied from and
//! whose build reproduces prism-code's pinned κ) with one change: an integer is as wide as its value. prism-code's
//! guest holds 128 signed bits and traps past them; its reference evaluator (`model-eval.mjs`) holds any integer,
//! and so does this guest (`int.rs`). A program says so with its own magic (format.json `program.magic`), and spells
//! a constant with as many bytes as it needs (app/host/program.mjs writes it), so neither guest runs the other's
//! programs. The program's and state's numbers are format.json's, which the host reads too (build.rs).
//!
//! Nothing is compiled for an app. The program, written from the model's semantic snapshot, is attached to this
//! module as one data segment at `__heap_base`. A request runs the program's entry on the request bytes and
//! answers with the bytes it returns. It mirrors the reference evaluator term for term.
//!
//! Anything this module cannot do exactly is a trap, never an answer: memory that cannot grow. A trap reaches the
//! host as a failed request.
#![no_std]

extern crate alloc;

mod float;
mod int;
mod local;
mod state;

/// The program and state formats' numbers, made by build.rs from format.json, which app/host/program.mjs reads too:
/// `format::program` and `format::state`, each its magic and a module of numbers for each of its lists, and
/// `format::skeleton::BYTES`, how many bytes a κ's raw digest takes.
#[allow(dead_code)]
mod format {
    include!(concat!(env!("OUT_DIR"), "/format.rs"));
}

use alloc::collections::BTreeMap;
use alloc::rc::{Rc, Weak};
use alloc::vec::Vec;
use core::alloc::{GlobalAlloc, Layout};
use core::cell::OnceCell;
use core::cmp::Ordering;
use core::mem::ManuallyDrop;
use int::Big;

extern "C" {
    static __heap_base: u8;
}

fn trap() -> ! {
    core::arch::wasm32::unreachable()
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    trap()
}

/// Where the program is: the first byte after this module's own data.
fn base() -> usize {
    // The linker defines `__heap_base`; only its address is taken.
    core::ptr::addr_of!(__heap_base) as usize
}

/// One 32-bit word of the program.
fn word(index: usize) -> u32 {
    // SAFETY: the app's linker placed the program at `base()` and grew the memory to hold it; every index read
    // comes from the program's own tables, which the linker wrote.
    unsafe { core::ptr::read_unaligned((base() + WORD * index) as *const u32) }
}

/// The program's layout (format.json `program.words`), as app/host/program.mjs writes it: the header (`header`),
/// a function's words (`function`: its parameters, its slots and its body node), a node's (`node`: its kind and
/// three operands), a match branch's (`branch`: its tag, its body, its binder count and where its slots are listed)
/// and a record field's (`field`: its field id and its value node). The header's `step` and `initial` are a
/// session's functions, each as its index plus one (zero when the program has none): the step, from a state and a
/// request to the next state and the answer, and the state a session starts in.
use format::program::{branch, field, function, header, node, primitive};
/// The program's magic: its first word.
const MAGIC: u32 = u32::from_le_bytes(format::program::MAGIC);
/// The program's words, as app/host/program.mjs writes them.
const WORD: usize = core::mem::size_of::<u32>();

/// An allocator of power-of-two blocks, one free list for each size: a block a value drops is the next one of its
/// size, so a request holds the memory its live values take, not all it ever made. A host runs every request on a
/// fresh instance.
struct Blocks;
static mut NEXT: usize = 0;
/// One free list per power of two an address can hold: 2^0 to 2^(usize::BITS).
const CLASSES: usize = usize::BITS as usize + 1;
static mut FREE: [usize; CLASSES] = [0; CLASSES];
/// The least block: a free block holds the address of the next one on its list.
const LEAST_BLOCK: usize = core::mem::size_of::<usize>();
/// WebAssembly's page, the unit memory grows by (WebAssembly Core Specification 2.0, 2.3.8 Memory Types).
const PAGE: usize = 65536;

/// The size class of a block: the least power of two at least `size`, `align` and `LEAST_BLOCK`.
fn class(size: usize, align: usize) -> usize {
    let need = if size > align { size } else { align };
    let need = if need > LEAST_BLOCK { need } else { LEAST_BLOCK };
    match need.checked_next_power_of_two() {
        Some(p) => p.trailing_zeros() as usize,
        None => trap(),
    }
}

fn bump(size: usize, align: usize) -> *mut u8 {
    // SAFETY: a guest is single-threaded, so `NEXT` has one reader and writer.
    unsafe {
        let mut next = core::ptr::read(core::ptr::addr_of!(NEXT));
        if next == 0 {
            next = base() + if word(header::MAGIC) == MAGIC { word(header::TOTAL) as usize } else { 0 };
        }
        let at = match next.checked_add(align - 1) {
            Some(up) => up & !(align - 1),
            None => trap(),
        };
        let end = match at.checked_add(size) {
            Some(end) => end,
            None => trap(),
        };
        let have = core::arch::wasm32::memory_size(0) * PAGE;
        if end > have {
            let pages = (end - have).div_ceil(PAGE);
            if core::arch::wasm32::memory_grow(0, pages) == usize::MAX {
                trap();
            }
        }
        core::ptr::write(core::ptr::addr_of_mut!(NEXT), end);
        at as *mut u8
    }
}

// SAFETY: every block is aligned to its own size, which is at least the layout's size and alignment; a block is
// on a free list only after it is freed, and leaves it before it is handed out again.
unsafe impl GlobalAlloc for Blocks {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let c = class(layout.size(), layout.align());
        let lists = core::ptr::addr_of_mut!(FREE) as *mut usize;
        let head = *lists.add(c);
        if head != 0 {
            *lists.add(c) = *(head as *const usize);
            return head as *mut u8;
        }
        // A block is aligned to its size up to a page: no layout a value asks for is aligned past a page.
        let block = 1usize << c;
        bump(block, if block < PAGE { block } else { PAGE })
    }
    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        let c = class(layout.size(), layout.align());
        let lists = core::ptr::addr_of_mut!(FREE) as *mut usize;
        *(at as *mut usize) = *lists.add(c);
        *lists.add(c) = at as usize;
    }
}

#[global_allocator]
static ALLOCATOR: Blocks = Blocks;

// ---- Values.

#[derive(Clone)]
enum V {
    /// An integer that fits 64 signed bits, so a value takes two words of memory, not four.
    Num(i64),
    /// An integer outside `i64`; never one inside it (`norm`).
    Big(Rc<Big>),
    Bool(bool),
    Unit,
    Bytes(Rc<Vec<u8>>),
    Str(Rc<Vec<u8>>),
    Ctor(u32, Rc<Items>),
    Rec(Rc<Fields>),
    /// A constructor, record or list held elsewhere, named by its κ (`Lazy`): carried, stored, returned and dropped
    /// as it is, and read only when a run looks into it.
    Lazy(Rc<Lazy>),
}

// ---- Values held elsewhere. A state may name a part of itself by κ (format.json `state`, a `kappa` value), a
// fragment the host keeps apart, so a session restored from a checkpoint reads only the parts its runs look into, as
// it links only the code they call. Reading a state makes each such part a lazy value. Every place that looks into a
// value (a match, a field, a primitive or jet that reads a constructor, record or list, equality) looks through a
// lazy value the host has supplied, and stops at one it has not: the run stops before that step, with nothing
// changed, as it stops at a call whose code is not linked, and goes on once the host supplies the fragment
// (`holo_needs`, `holo_supply`, `holo_resume`). A primitive is pure, so one that stops part-way is run whole again.

/// How many bytes a κ takes: its raw digest's (format.json `skeleton.bytes`).
const KAPPA_BYTES: usize = format::skeleton::BYTES;

/// A value held elsewhere: the κ of the fragment that holds it, and the value, once the host has supplied it.
/// Every lazy value of one κ is one `Lazy` (`lazy`), so supplying it supplies every reference to it.
pub struct Lazy {
    kappa: [u8; KAPPA_BYTES],
    value: OnceCell<V>,
}

/// What a run stopped for: a value held elsewhere that it looks into before the host has supplied it.
pub struct Wanted(Rc<Lazy>);

/// The value `lazy` stands for, once supplied; else what the run waits for. Out of line, as every place that looks
/// into a value reaches it only for a lazy one: a run that holds none pays for no more than the check.
#[cold]
#[inline(never)]
fn supplied(lazy: &Rc<Lazy>) -> Result<&V, Wanted> {
    match lazy.value.get() {
        Some(v) => Ok(v),
        None => Err(Wanted(lazy.clone())),
    }
}

/// `v` looked into: a lazy value as the value supplied for it, any other as it is.
#[inline(always)]
fn look(v: &V) -> Result<&V, Wanted> {
    match v {
        V::Lazy(lazy) => supplied(lazy),
        _ => Ok(v),
    }
}

/// The lazy value of each κ a state has named, while a value holds it.
static mut LAZIES: BTreeMap<[u8; KAPPA_BYTES], Weak<Lazy>> = BTreeMap::new();

/// The value held elsewhere under `kappa`: the one already named so, or a new one, not yet supplied.
fn lazy(kappa: [u8; KAPPA_BYTES]) -> V {
    // SAFETY: a guest is single-threaded, and no reference to the table is held across a call.
    let lazies = unsafe { &mut *core::ptr::addr_of_mut!(LAZIES) };
    if let Some(held) = lazies.get(&kappa).and_then(Weak::upgrade) {
        return V::Lazy(held);
    }
    let made = Rc::new(Lazy { kappa, value: OnceCell::new() });
    lazies.insert(kappa, Rc::downgrade(&made));
    V::Lazy(made)
}

/// The constructors the guest knows (format.json `program.numbers.tag`); a model's own are numbered after them.
use format::program::tag::{
    BOOL_FALSE, BOOL_TRUE, LIST_CONS, LIST_NIL, NAT_SUCC, NAT_ZERO, OPTION_NONE, OPTION_SOME, ORDERING_EQ, ORDERING_GT,
    ORDERING_LT, PROD_MK,
};

/// The constructor `tag` of `args`, a vector or an array, in one block.
fn ctor(tag: u32, args: impl Into<Rc<[V]>>) -> V {
    V::Ctor(tag, Items::of(args.into()))
}

/// Structural equality, with a worklist rather than recursion: a list a hundred thousand long is as deep. Two lazy
/// values of one κ are equal unread; a lazy value is otherwise compared by what is supplied for it.
fn equal(a: &V, b: &V) -> Result<bool, Wanted> {
    match (a, b) {
        (V::Num(p), V::Num(q)) => return Ok(p == q),
        (V::Bool(p), V::Bool(q)) => return Ok(p == q),
        (V::Bytes(p), V::Bytes(q)) | (V::Str(p), V::Str(q)) => return Ok(p == q),
        _ => {}
    }
    let mut pending: Vec<(V, V)> = alloc::vec![(a.clone(), b.clone())];
    while let Some((x, y)) = pending.pop() {
        let same = match (&x, &y) {
            (V::Num(p), V::Num(q)) => p == q,
            (V::Big(p), V::Big(q)) => p == q,
            (V::Bool(p), V::Bool(q)) => p == q,
            (V::Unit, V::Unit) => true,
            (V::Bytes(p), V::Bytes(q)) | (V::Str(p), V::Str(q)) => p == q,
            (V::Ctor(s, p), V::Ctor(t, q)) => {
                let shape = s == t && p.len() == q.len();
                if shape {
                    pending.extend(p.iter().cloned().zip(q.iter().cloned()));
                }
                shape
            }
            (V::Rec(p), V::Rec(q)) => {
                let shape = p.len() == q.len() && p.iter().zip(q.iter()).all(|(f, g)| f.0 == g.0);
                if shape {
                    pending.extend(p.iter().map(|f| f.1.clone()).zip(q.iter().map(|g| g.1.clone())));
                }
                shape
            }
            (V::Lazy(p), V::Lazy(q)) if p.kappa == q.kappa => true,
            (V::Lazy(p), _) => {
                pending.push((supplied(p)?.clone(), y.clone()));
                true
            }
            (_, V::Lazy(q)) => {
                pending.push((x.clone(), supplied(q)?.clone()));
                true
            }
            _ => false,
        };
        if !same {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Whether two numbers (or other values that are never held elsewhere) are equal.
fn same(a: &V, b: &V) -> bool {
    match equal(a, b) {
        Ok(same) => same,
        Err(_) => trap(),
    }
}

/// A constructor's items, in the one block their `Rc` holds with its counts. They drop their own children with a
/// worklist, not by recursion: dropping a long list would otherwise nest one call per cell (`release`). A value that
/// is not a constructor or a record has no drop of its own, so dropping one is no more than its `Rc`'s count. Each
/// item is dropped by `Items`' own drop, once, so none is dropped again with the block.
#[repr(transparent)]
struct Items([ManuallyDrop<V>]);

/// A record's fields, each its name's number and its value; they drop their values as `Items` drops its own.
#[repr(transparent)]
struct Fields([ManuallyDrop<(u32, V)>]);

impl Items {
    /// `items` as a constructor's, in one block.
    fn of(items: Rc<[V]>) -> Rc<Items> {
        // SAFETY: `Items` is `[V]` alone, each item in a `ManuallyDrop` (both `repr(transparent)`), so the pointer
        // and its length are the same.
        unsafe { Rc::from_raw(Rc::into_raw(items) as *const Items) }
    }

    /// The item at `at` of items no other value holds, taken out: unit is left, for `Items`' drop to drop.
    fn take(&mut self, at: usize) -> V {
        core::mem::replace(&mut *self.0[at], V::Unit)
    }
}

impl Fields {
    /// `fields` as a record's, in one block.
    fn of(fields: Rc<[(u32, V)]>) -> Rc<Fields> {
        // SAFETY: `Fields` is `[(u32, V)]` alone, each field in a `ManuallyDrop` (both `repr(transparent)`), so the
        // pointer and its length are the same.
        unsafe { Rc::from_raw(Rc::into_raw(fields) as *const Fields) }
    }
}

impl core::ops::Deref for Items {
    type Target = [V];
    fn deref(&self) -> &[V] {
        // SAFETY: `ManuallyDrop<V>` is `V` (`repr(transparent)`).
        unsafe { &*(&self.0 as *const [ManuallyDrop<V>] as *const [V]) }
    }
}

impl core::ops::Deref for Fields {
    type Target = [(u32, V)];
    fn deref(&self) -> &[(u32, V)] {
        // SAFETY: `ManuallyDrop<(u32, V)>` is `(u32, V)` (`repr(transparent)`).
        unsafe { &*(&self.0 as *const [ManuallyDrop<(u32, V)>] as *const [(u32, V)]) }
    }
}

impl Drop for Items {
    fn drop(&mut self) {
        // SAFETY: this is the items' one drop: each is taken once, and the block drops none of them again.
        release(self.0.iter_mut().map(|item| unsafe { ManuallyDrop::take(item) }));
    }
}

impl Drop for Fields {
    fn drop(&mut self) {
        // SAFETY: as for `Items`: each field is taken once.
        release(self.0.iter_mut().map(|field| unsafe { ManuallyDrop::take(field) }.1));
    }
}

/// The values whose own items or fields are still to drop, and whether a `release` is already dropping them.
static mut PENDING: Vec<V> = Vec::new();
static mut RELEASING: bool = false;

/// Drop `values` and, with one worklist (`PENDING`), every value they alone hold: a value that holds values alone
/// waits on it, and any other is dropped where it stands, which reaches no further. A drop that a drop on the
/// worklist starts only adds to it, so drops never nest more than one deep.
fn release(values: impl Iterator<Item = V>) {
    let pending = core::ptr::addr_of_mut!(PENDING);
    for v in values {
        if owns_children(&v) {
            // SAFETY: a guest is single-threaded, and no reference to the worklist is held across a drop.
            unsafe { (*pending).push(v) };
        }
    }
    // SAFETY: as above.
    unsafe {
        if RELEASING {
            return;
        }
        RELEASING = true;
        while let Some(v) = (*pending).pop() {
            drop(v);
        }
        RELEASING = false;
    }
}

/// Whether dropping `v` drops values it holds: a constructor or record with items that no other value shares.
fn owns_children(v: &V) -> bool {
    match v {
        V::Ctor(_, items) => !items.is_empty() && Rc::strong_count(items) == 1,
        V::Rec(fields) => !fields.is_empty() && Rc::strong_count(fields) == 1,
        _ => false,
    }
}

/// An integer the primitives work on in 128 bits: one past them is refused.
fn num(v: &V) -> i128 {
    match small(v) {
        Some(n) => n,
        None => trap(),
    }
}

fn truth(v: &V) -> bool {
    match v {
        V::Bool(b) => *b,
        _ => trap(),
    }
}

fn bytes(v: &V) -> &Rc<Vec<u8>> {
    match v {
        V::Bytes(b) => b,
        _ => trap(),
    }
}

fn exact(n: Option<i128>) -> i128 {
    match n {
        Some(n) => n,
        None => trap(),
    }
}

// ---- Integers: `i64` while they fit, `Big` past it. Arithmetic runs on 64 bits while its result fits them, then on
// 128, then as wide as it takes, so every result is exact whichever form its operands are in.

fn big(v: &V) -> Big {
    match v {
        V::Num(n) => Big::of(i128::from(*n)),
        V::Big(b) => (**b).clone(),
        _ => trap(),
    }
}

/// An integer as a value, in the narrowest form that holds it.
fn int(n: i128) -> V {
    match i64::try_from(n) {
        Ok(n) => V::Num(n),
        Err(_) => V::Big(Rc::new(Big::of(n))),
    }
}

fn norm(b: Big) -> V {
    match b.small() {
        Some(n) => int(n),
        None => V::Big(Rc::new(b)),
    }
}

/// An operation on two integers: `narrow` on 64 bits, else `middle` on 128, else `wide` on `Big`s, each when the one
/// before has no exact result.
fn arithmetic(a: &V, b: &V, narrow: fn(i64, i64) -> Option<i64>, middle: fn(i128, i128) -> Option<i128>, wide: impl FnOnce(Big, Big) -> V) -> V {
    if let (V::Num(x), V::Num(y)) = (a, b) {
        if let Some(r) = narrow(*x, *y) {
            return V::Num(r);
        }
    }
    if let (Some(x), Some(y)) = (small(a), small(b)) {
        if let Some(r) = middle(x, y) {
            return int(r);
        }
    }
    wide(big(a), big(b))
}

fn plus(a: &V, b: &V) -> V {
    arithmetic(a, b, i64::checked_add, i128::checked_add, |x, y| norm(x.add(&y)))
}

fn minus(a: &V, b: &V) -> V {
    arithmetic(a, b, i64::checked_sub, i128::checked_sub, |x, y| norm(x.sub(&y)))
}

fn times(a: &V, b: &V) -> V {
    arithmetic(a, b, i64::checked_mul, i128::checked_mul, |x, y| norm(x.mul(&y)))
}

fn negated(a: &V) -> V {
    if let V::Num(x) = a {
        if let Some(s) = x.checked_neg() {
            return V::Num(s);
        }
    }
    if let Some(s) = small(a).and_then(i128::checked_neg) {
        return int(s);
    }
    norm(big(a).neg())
}

/// Quotient (or remainder) rounding toward zero; the divisor is not zero.
fn divide(a: &V, b: &V, remainder: bool) -> V {
    let wide = |x: Big, y: Big| {
        let (q, r) = x.divrem(&y);
        norm(if remainder { r } else { q })
    };
    if remainder {
        arithmetic(a, b, i64::checked_rem, i128::checked_rem, wide)
    } else {
        arithmetic(a, b, i64::checked_div, i128::checked_div, wide)
    }
}

fn order(a: &V, b: &V) -> Ordering {
    match (a, b) {
        (V::Num(x), V::Num(y)) => x.cmp(y),
        _ => match (small(a), small(b)) {
            (Some(x), Some(y)) => x.cmp(&y),
            _ => big(a).cmp(&big(b)),
        },
    }
}

/// `power` (uor-x's jet of a power by squaring, app/host/program.mjs JETS): `base` raised to the low `fuel` bits of
/// `exponent`, the value core's Bits.powBy and JavaScript's Number.powBy give, each squaring once per bit with
/// one unit of fuel. Both are naturals.
fn power(base: &V, exponent: &V, fuel: &V) -> V {
    let two = V::Num(2);
    let mut result = V::Num(1);
    let mut square = base.clone();
    let mut rest = exponent.clone();
    let mut bits = small(fuel);
    while !is_zero(&rest) && bits != Some(0) {
        if !is_zero(&divide(&rest, &two, true)) {
            result = times(&result, &square);
        }
        rest = divide(&rest, &two, false);
        bits = bits.map(|b| b - 1);
        if !is_zero(&rest) && bits != Some(0) {
            square = times(&square, &square);
        }
    }
    result
}

/// `bits` (uor-x's jet of core's Float.floatBits, app/host/program.mjs JETS): how many bits the natural `value`
/// takes, counting at most `fuel`, the value floatBits gives by halving once per bit with one unit of fuel.
fn bits(value: &V, fuel: &V) -> V {
    let length = match small(value) {
        Some(n) => (i128::BITS - n.leading_zeros()) as i128,
        None => {
            let bytes = big(value).magnitude_bytes();
            let top = bytes.iter().rposition(|b| *b != 0).map_or(0, |i| i + 1);
            let byte = u8::BITS as usize;
            if top == 0 { 0 } else { ((top - 1) * byte) as i128 + (u8::BITS - bytes[top - 1].leading_zeros()) as i128 }
        }
    };
    match small(fuel) {
        Some(f) if f < length => int(f),
        _ => int(length),
    }
}

/// A cell node's fields (core's Cells.node): its value, its left subtree and its right subtree.
const CELL_VALUE: usize = 0;
const CELL_LEFT: usize = 1;
const CELL_RIGHT: usize = 2;
const CELL_FIELDS: usize = 3;

/// `cells_get` (uor-x's jet of core's Eval.cellsGet, app/host/program.mjs JETS): the value at `index` of a Braun tree
/// of cells, a node holding its value and its two subtrees and an empty tree holding nothing. Its steps are
/// `branch_of`'s, as JavaScript's trees take them.
fn cells_get(cells: &V, index: &V) -> Result<V, Wanted> {
    let mut here = cells.clone();
    let mut at = index.clone();
    loop {
        let fields = match &here {
            V::Ctor(_, fields) if fields.len() == CELL_FIELDS => fields.clone(),
            V::Ctor(_, fields) if fields.is_empty() => return Ok(option(None)),
            V::Lazy(lazy) => {
                here = supplied(lazy)?.clone();
                continue;
            }
            _ => trap(),
        };
        let (side, next) = match branch_of(&at) {
            Branch::Here => return Ok(option(Some(fields[CELL_VALUE].clone()))),
            Branch::Odd(next) => (CELL_LEFT, next),
            Branch::Even(next) => (CELL_RIGHT, next),
        };
        here = fields[side].clone();
        at = next;
    }
}

/// `cells_set` (uor-x's jet of core's Eval.cellsSet): the tree with the value at `index` replaced, or placed when
/// `index` is the empty tree it reaches at position 0; any other empty tree is left as it is. `node` is the tag of a
/// node, which the program passes because an empty tree cannot say it.
fn cells_set(cells: &V, index: &V, value: &V, node: u32) -> Result<V, Wanted> {
    Ok(match cells {
        V::Ctor(tag, fields) if fields.len() == CELL_FIELDS => {
            match branch_of(index) {
                Branch::Here => ctor(*tag, [value.clone(), fields[CELL_LEFT].clone(), fields[CELL_RIGHT].clone()]),
                Branch::Odd(next) => ctor(*tag, [fields[CELL_VALUE].clone(), cells_set(&fields[CELL_LEFT], &next, value, node)?, fields[CELL_RIGHT].clone()]),
                Branch::Even(next) => ctor(*tag, [fields[CELL_VALUE].clone(), fields[CELL_LEFT].clone(), cells_set(&fields[CELL_RIGHT], &next, value, node)?]),
            }
        }
        V::Ctor(_, fields) if fields.is_empty() => {
            if is_zero(index) { ctor(node, [value.clone(), cells.clone(), cells.clone()]) } else { cells.clone() }
        }
        V::Lazy(lazy) => return cells_set(supplied(lazy)?, index, value, node),
        _ => trap(),
    })
}

/// `cells_put` (uor-x's jet of core's Eval.cellsPut): the tree with the value at `index` replaced when the tree holds
/// `index`, none when it does not (an empty tree reached).
fn cells_put(cells: &V, index: &V, value: &V) -> Result<V, Wanted> {
    fn put(cells: &V, index: &V, value: &V) -> Result<Option<V>, Wanted> {
        let put_in = |subtree: &V, next: &V| -> Result<Option<V>, Wanted> { put(subtree, next, value) };
        Ok(match cells {
            V::Ctor(tag, fields) if fields.len() == CELL_FIELDS => Some(match branch_of(index) {
                Branch::Here => ctor(*tag, [value.clone(), fields[CELL_LEFT].clone(), fields[CELL_RIGHT].clone()]),
                Branch::Odd(next) => match put_in(&fields[CELL_LEFT], &next)? {
                    Some(left) => ctor(*tag, [fields[CELL_VALUE].clone(), left, fields[CELL_RIGHT].clone()]),
                    None => return Ok(None),
                },
                Branch::Even(next) => match put_in(&fields[CELL_RIGHT], &next)? {
                    Some(right) => ctor(*tag, [fields[CELL_VALUE].clone(), fields[CELL_LEFT].clone(), right]),
                    None => return Ok(None),
                },
            }),
            V::Ctor(_, fields) if fields.is_empty() => None,
            V::Lazy(lazy) => return put(supplied(lazy)?, index, value),
            _ => trap(),
        })
    }
    Ok(option(put(cells, index, value)?))
}

/// `pick` (uor-x's jet of Js.Runtime nativeOpOf and builtinOf, a dispatch's choice by a name): the item of `items` at
/// the place of the first of `names` equal to `name`, or the constructor `missing` (no fields) when no name is, or
/// `items` ends first.
fn pick(name: &V, names: &V, items: &V, missing: u32) -> Result<V, Wanted> {
    let (mut names, mut items) = (names.clone(), items.clone());
    loop {
        let (n, i) = match (look(&names)?, look(&items)?) {
            (V::Ctor(LIST_CONS, n), V::Ctor(LIST_CONS, i)) => (n.clone(), i.clone()),
            (V::Ctor(LIST_NIL | LIST_CONS, _), V::Ctor(LIST_NIL | LIST_CONS, _)) => return Ok(ctor(missing, [])),
            _ => trap(),
        };
        if equal(&n[0], name)? {
            return Ok(i[0].clone());
        }
        names = n[1].clone();
        items = i[1].clone();
    }
}

/// Where a property's entry (Js.Runtime encodeProp) keeps what a get reads: its value, getter and setter.
const ENTRY_VALUE: usize = 1;
const ENTRY_GETTER: usize = 3;
const ENTRY_SETTER: usize = 4;

/// `prop_got` (uor-x's jet of Js.Runtime propGot): what a get of `key` finds in the property store `ps` (`prop_entry`,
/// whose tags it takes first), as a `Got` (entryGot): missing when the store keeps no entry for it, a getter with
/// `receiver` when the entry's getter or setter is not the unit, else the entry's value; an entry's missing field
/// reads as unit. Then come the tags of `Got.value`, `Got.getter` and `Got.missing`.
/// Where `prop_got`'s tags are given: the unit's, and `Got.missing`'s.
const PROP_GOT_UNIT: usize = 1;
const PROP_GOT_MISSING: usize = 7;

fn prop_got(ps: &V, key: &V, receiver: &V, given: &[V]) -> Result<V, Wanted> {
    const ENTRY_SHAPES: usize = 5;
    let (shapes, got) = match given {
        [tuple, unit, _, _, _, value, getter, missing, ..] => (Shapes { tuple: tag(tuple), unit: tag(unit) }, [tag(value), tag(getter), tag(missing)]),
        _ => trap(),
    };
    let [value, getter, missing] = got;
    let entry = match prop_entry(ps, key, &given[..ENTRY_SHAPES])? {
        V::Ctor(OPTION_SOME, found) => found[0].clone(),
        _ => return Ok(ctor(missing, [])),
    };
    let fields = match shapes.fields(&entry)? {
        Some(fields) => fields.clone(),
        None => list(&[]),
    };
    let read = |at| shapes.field(&fields, at);
    let is_unit = |v: &V| -> Result<bool, Wanted> { Ok(matches!(look(v)?, V::Ctor(tag, _) if *tag == shapes.unit)) };
    let (get, set) = (read(ENTRY_GETTER)?, read(ENTRY_SETTER)?);
    Ok(if is_unit(&get)? && is_unit(&set)? {
        ctor(value, [read(ENTRY_VALUE)?])
    } else {
        ctor(getter, [get, receiver.clone()])
    })
}

/// The tags, constants and fields a walk up a prototype chain reads, which the program passes after the call's own
/// arguments (app/host/program.mjs JETS `extra`): the numbers of the fields `heap` (a store's) and `old`, `base` and
/// `young` (a heap's), whereby a heap cell is found (core's heapGet), and the tags of `Value.adt`, `Value.pointer` and
/// `Root.heap`, whereby an object and its prototype's address are read.
struct Heap {
    heap: u32,
    old: u32,
    base: u32,
    young: u32,
    adt: u32,
    pointer: u32,
    root_heap: u32,
}

/// The number of the constants `Heap` reads.
const HEAP_GIVEN: usize = 7;

impl Heap {
    fn of(given: &[V]) -> Heap {
        match given {
            [heap, old, base, young, adt, pointer, root_heap, ..] => Heap {
                heap: tag(heap),
                old: tag(old),
                base: tag(base),
                young: tag(young),
                adt: tag(adt),
                pointer: tag(pointer),
                root_heap: tag(root_heap),
            },
            _ => trap(),
        }
    }

    /// core's heapGet (arrayGet): the cell at `addr` of the store's heap, if it holds one: in its old cells below its
    /// base, in its young cells, from the base on, above.
    fn get(&self, store: &V, addr: &V) -> Result<Option<V>, Wanted> {
        let heap = field(store, self.heap)?;
        let base = field(&heap, self.base)?;
        let found = if below(addr, &base) {
            cells_get(&field(&heap, self.old)?, addr)?
        } else {
            cells_get(&field(&heap, self.young)?, &minus(addr, &base))?
        };
        Ok(match found {
            V::Ctor(OPTION_SOME, found) => Some(found[0].clone()),
            _ => None,
        })
    }

    /// A heap object's fields as `Value.adt` keeps them (its discriminant, then its fields), if `cell` is one.
    fn object<'a>(&self, cell: &'a V) -> Result<Option<(&'a V, &'a V)>, Wanted> {
        Ok(match look(cell)? {
            V::Ctor(tag, parts) if *tag == self.adt => Some((&parts[1], &parts[2])),
            _ => None,
        })
    }

    /// The address a value points to in the heap (`Value.pointer (Root.heap a) _`), if it does.
    fn address(&self, v: &V) -> Result<Option<V>, Wanted> {
        Ok(match look(v)? {
            V::Ctor(tag, parts) if *tag == self.pointer => match look(&parts[0])? {
                V::Ctor(root, at) if *root == self.root_heap => Some(at[0].clone()),
                _ => None,
            },
            _ => None,
        })
    }
}

/// Where an object's heap cell keeps its property store, its prototype and its elements (Js.Constants OBJECT_FIELDS).
const OBJECT_PROPS: usize = 0;
const OBJECT_PROTO: usize = 1;
const OBJECT_ELEMENTS: usize = 3;

/// What a walk up a prototype chain reads after `Heap`'s (app/host/program.mjs JETS `extra`): the number of the field
/// `magnitude` (an object's class), Js.Constants classArray (the least arrayish class), and Js.Runtime lengthKey.
struct Chain {
    heap: Heap,
    magnitude: u32,
    class_array: V,
    length_key: V,
}

/// The number of the constants `Chain` reads, with `Heap`'s.
const CHAIN_GIVEN: usize = HEAP_GIVEN + 3;

/// Where a walk reads an arrayish object's own property.
enum Own {
    /// Its caller reads it: the walk stops there.
    Stop,
    /// Its property store gives it, as an ordinary object's does.
    Store,
    /// It has none (a hole at the index): the walk goes on from its prototype.
    Skip,
}

/// How a walk up a prototype chain ends.
enum Walked {
    /// What an object's property store gives for the key.
    Found(V),
    /// The fuel ran out, an address holds no object, or a prototype is not one.
    Missing,
    /// An arrayish object, at this address, whose own property the walk's caller reads.
    Arrayish(V),
}

impl Chain {
    fn of(given: &[V]) -> Chain {
        match &given[HEAP_GIVEN..] {
            [magnitude, class_array, length_key, ..] => {
                Chain { heap: Heap::of(given), magnitude: tag(magnitude), class_array: class_array.clone(), length_key: length_key.clone() }
            }
            _ => trap(),
        }
    }

    /// Js.Runtime elementish: whether `key` is the key `length` or its first unit is a decimal digit, from `zero` to
    /// `nine` (Js.Constants codeZero and codeNine), as every array index's is.
    fn elementish(&self, key: &V, zero: &V, nine: &V) -> Result<bool, Wanted> {
        Ok(equal(key, &self.length_key)?
            || match look(key)? {
                V::Ctor(LIST_CONS, unit) => at_most(zero, &unit[0]) && at_most(&unit[0], nine),
                _ => false,
            })
    }

    /// The walk from the object at `addr`, one unit of `fuel` an object: what `found` gives for the first object's
    /// property store (the unit when its cell lacks one) that gives something, an arrayish object's own property read
    /// where `own` says from its cell's fields.
    fn walk(
        &self,
        fuel: &V,
        store: &V,
        addr: &V,
        unit: u32,
        own: impl Fn(&V) -> Result<Own, Wanted>,
        found: impl Fn(&V) -> Result<Option<V>, Wanted>,
    ) -> Result<Walked, Wanted> {
        let (mut fuel, mut addr) = (fuel.clone(), addr.clone());
        loop {
            fuel = match spend(&fuel) {
                Some(rest) => rest,
                None => return Ok(Walked::Missing),
            };
            let cell = match self.heap.get(store, &addr)? {
                Some(cell) => cell,
                None => return Ok(Walked::Missing),
            };
            let (discriminant, fields) = match self.heap.object(&cell)? {
                Some(object) => object,
                None => return Ok(Walked::Missing),
            };
            let read = if at_most(&self.class_array, &field(discriminant, self.magnitude)?) { own(fields)? } else { Own::Store };
            match read {
                Own::Stop => return Ok(Walked::Arrayish(addr)),
                Own::Store => {
                    if let Some(v) = found(&item(fields, OBJECT_PROPS)?.unwrap_or_else(|| ctor(unit, [])))? {
                        return Ok(Walked::Found(v));
                    }
                }
                Own::Skip => {}
            }
            let next = match item(fields, OBJECT_PROTO)? {
                Some(proto) => self.heap.address(&proto)?,
                None => None,
            };
            addr = match next {
                Some(next) => next,
                None => return Ok(Walked::Missing),
            };
        }
    }
}

/// `walk_chain` (uor-x's jet of Js.Runtime walkChain): what a get of `key` finds from the object at `addr` up its
/// prototype chain (`Chain::walk`, stopping at an arrayish object when the key is elementish), as a `Walk`:
/// `Walk.got` of what a property store gives (`prop_got`, with `receiver`) that is not `Got.missing`, or of
/// `Got.missing`; `Walk.arrayish` of the address where it stopped. `given` is `Chain`'s, then Js.Constants codeZero
/// and codeNine, then `prop_got`'s tags after adt and magnitude (a tuple, the unit, `Value.int`, `Got.value`,
/// `Got.getter` and `Got.missing`), then those of `Walk.got` and `Walk.arrayish`.
fn walk_chain(fuel: &V, store: &V, addr: &V, key: &V, receiver: &V, given: &[V]) -> Result<V, Wanted> {
    let chain = Chain::of(given);
    let (elementish, prop, walk_got, walk_arrayish) = match (&given[..CHAIN_GIVEN], &given[CHAIN_GIVEN..]) {
        ([_, _, _, _, adt, _, _, magnitude, ..], [zero, nine, tuple, unit, int, value, getter, missing, walk_got, walk_arrayish, ..]) => (
            chain.elementish(key, zero, nine)?,
            [tuple.clone(), unit.clone(), int.clone(), adt.clone(), magnitude.clone(), value.clone(), getter.clone(), missing.clone()],
            tag(walk_got),
            tag(walk_arrayish),
        ),
        _ => trap(),
    };
    let missing = tag(&prop[PROP_GOT_MISSING]);
    let own = |_: &V| Ok(if elementish { Own::Stop } else { Own::Store });
    let walked = chain.walk(fuel, store, addr, tag(&prop[PROP_GOT_UNIT]), own, |props| {
        let got = prop_got(props, key, receiver, &prop)?;
        Ok(if matches!(&got, V::Ctor(tag, _) if *tag == missing) { None } else { Some(got) })
    })?;
    Ok(match walked {
        Walked::Found(got) => ctor(walk_got, [got]),
        Walked::Missing => ctor(walk_got, [ctor(missing, [])]),
        Walked::Arrayish(at) => ctor(walk_arrayish, [at]),
    })
}

/// The entry of `key` a property store keeps (`prop_entry`, whose tags `shapes` are), if it keeps one.
fn entry_of(props: &V, key: &V, shapes: &[V]) -> Result<Option<V>, Wanted> {
    Ok(match prop_entry(props, key, shapes)? {
        V::Ctor(OPTION_SOME, found) => Some(found[0].clone()),
        _ => None,
    })
}

/// What a `Found` is made of: its tags (`Found.entry`, `Found.missing`, `Found.arrayish`) after `prop_entry`'s.
fn found_of(walked: Walked, tags: &[V]) -> V {
    match (walked, tags) {
        (Walked::Found(e), [entry, ..]) => ctor(tag(entry), [e]),
        (Walked::Missing, [_, missing, ..]) => ctor(tag(missing), []),
        (Walked::Arrayish(at), [_, _, arrayish, ..]) => ctor(tag(arrayish), [at]),
        _ => trap(),
    }
}

/// `walk_entry` (uor-x's jet of Js.Runtime walkEntry): the entry of `key` the first property store up the prototype
/// chain from the object at `addr` keeps (`Chain::walk`, stopping at an arrayish object when the key is elementish),
/// as a `Found`: `Found.entry` of it, `Found.missing`, or `Found.arrayish` of the address where the walk stopped.
/// `given` is `Chain`'s, then Js.Constants codeZero and codeNine, then the tags of a tuple, the unit and `Value.int`
/// (`prop_entry`'s, with adt and magnitude), then those of `Found.entry`, `Found.missing` and `Found.arrayish`.
fn walk_entry(fuel: &V, store: &V, addr: &V, key: &V, given: &[V]) -> Result<V, Wanted> {
    let chain = Chain::of(given);
    let (elementish, shapes, tags) = match (&given[..CHAIN_GIVEN], &given[CHAIN_GIVEN..]) {
        ([_, _, _, _, adt, _, _, magnitude, ..], [zero, nine, tuple, unit, int, tags @ ..]) => {
            (chain.elementish(key, zero, nine)?, [tuple.clone(), unit.clone(), int.clone(), adt.clone(), magnitude.clone()], tags)
        }
        _ => trap(),
    };
    let own = |_: &V| Ok(if elementish { Own::Stop } else { Own::Store });
    Ok(found_of(chain.walk(fuel, store, addr, tag(&shapes[PROP_GOT_UNIT]), own, |props| entry_of(props, key, &shapes))?, tags))
}

/// `walk_entry_at` (uor-x's jet of Js.Runtime walkEntryAt): `walk_entry` for a key whose array index is `index` (an
/// option), as an arrayish object answers it (ownPropAt): it stops there for the key `length` or an element it
/// holds, goes on from its prototype for a hole, and reads its property store for an index past its elements or
/// none. An object's elements are `[count, tree]` (Js.Runtime elemsGet: a natural, as natOf reads it, and a Braun
/// tree, `bt_get`). `given` is `Chain`'s, then the tags of a tuple, the unit and `Value.int`, of `Value.uninit` (a
/// hole), and of `Found.entry`, `Found.missing` and `Found.arrayish`.
fn walk_entry_at(fuel: &V, store: &V, addr: &V, key: &V, index: &V, given: &[V]) -> Result<V, Wanted> {
    let chain = Chain::of(given);
    let (shapes, hole, tags) = match (&given[..CHAIN_GIVEN], &given[CHAIN_GIVEN..]) {
        ([_, _, _, _, adt, _, _, magnitude, ..], [tuple, unit, int, hole, tags @ ..]) => {
            ([tuple.clone(), unit.clone(), int.clone(), adt.clone(), magnitude.clone()], tag(hole), tags)
        }
        _ => trap(),
    };
    let trees = Shapes::of(&shapes);
    let index = match look(index)? {
        V::Ctor(OPTION_SOME, i) => Some(i[0].clone()),
        _ => None,
    };
    let is_length = equal(key, &chain.length_key)?;
    let own = |fields: &V| {
        if is_length {
            return Ok(Own::Stop);
        }
        let i = match &index {
            Some(i) => i,
            None => return Ok(Own::Store),
        };
        let elements = item(fields, OBJECT_ELEMENTS)?.unwrap_or_else(|| ctor(trees.unit, []));
        let parts = match trees.fields(&elements)? {
            Some(parts) => parts.clone(),
            None => list(&[]),
        };
        let count = match item(&parts, ELEMENTS_COUNT)?.as_ref().map(look).transpose()? {
            Some(V::Ctor(tag, n)) if *tag == chain.heap.adt => field(&n[1], chain.magnitude)?,
            _ => V::Num(0),
        };
        if !below(i, &count) {
            return Ok(Own::Store);
        }
        Ok(match bt_get(&plus(i, &V::Num(1)), &trees.field(&parts, ELEMENTS_TREE)?, i, &trees)? {
            V::Ctor(OPTION_SOME, v) if matches!(look(&v[0])?, V::Ctor(tag, _) if *tag == hole) => Own::Skip,
            V::Ctor(OPTION_SOME, _) => Own::Stop,
            _ => Own::Store,
        })
    };
    Ok(found_of(chain.walk(fuel, store, addr, trees.unit, own, |props| entry_of(props, key, &shapes))?, tags))
}

/// Where an array's elements `[count, tree]` keep their count and their Braun tree (Js.Runtime mkElems).
const ELEMENTS_COUNT: usize = 0;
const ELEMENTS_TREE: usize = 1;

/// `callee_of` (uor-x's jet of Js.Runtime calleeOf): what calling `v` calls: the closure an object keeps in its field
/// Js.Constants objectCallField, when it keeps a `Value.closure` there, and `v` itself otherwise. `given` is `Heap`'s
/// fields and tags, then objectCallField and the tag of `Value.closure`.
fn callee_of(store: &V, v: &V, given: &[V]) -> Result<V, Wanted> {
    let heap = Heap::of(given);
    let (call_field, closure) = match &given[HEAP_GIVEN..] {
        [call_field, closure, ..] => (call_field, tag(closure)),
        _ => trap(),
    };
    let cell = match heap.address(v)? {
        Some(addr) => heap.get(store, &addr)?,
        None => None,
    };
    let target = match cell.as_ref().map(|cell| heap.object(cell)).transpose()?.flatten() {
        Some((_, fields)) => match small(call_field).and_then(|at| usize::try_from(at).ok()) {
            Some(at) => item(fields, at)?,
            None => None,
        },
        None => None,
    };
    let is_closure = matches!(target.as_ref().map(look).transpose()?, Some(V::Ctor(tag, _)) if *tag == closure);
    Ok(match target {
        Some(target) if is_closure => target,
        _ => v.clone(),
    })
}

/// `number_index` (uor-x's jet of Js.Runtime numberIndex): the array index a number's bit pattern `x` is, if it is
/// one: zero for either zero; for a pattern below maxIndexBits whose biased exponent `e` (its quotient by twoPow52)
/// is at least exponentBias, its significand (twoPow52 plus the remainder) over two to integralExponent less `e`,
/// when that divides it. `given` is Js.Constants signBit, maxIndexBits, twoPow52, exponentBias and integralExponent.
fn number_index(x: &V, given: &[V]) -> V {
    let (sign_bit, max_index_bits, two_pow52, bias, integral) = match given {
        [sign_bit, max_index_bits, two_pow52, bias, integral, ..] => (sign_bit, max_index_bits, two_pow52, bias, integral),
        _ => trap(),
    };
    if is_zero(x) || same(x, sign_bit) {
        return option(Some(V::Num(0)));
    }
    if !below(x, max_index_bits) {
        return option(None);
    }
    let e = over(x, two_pow52, false);
    if below(&e, bias) {
        return option(None);
    }
    let m = plus(two_pow52, &over(x, two_pow52, true));
    let unit = pow2(&monus(integral, &e));
    option(if is_zero(&over(&m, &unit, true)) { Some(over(&m, &unit, false)) } else { None })
}

/// `codes_eq` (uor-x's jet of Js.Values codesEq): whether two lists of naturals are the same, item by item.
fn codes_eq(a: &V, b: &V) -> Result<V, Wanted> {
    Ok(V::Bool(equal(a, b)?))
}

/// `string_of` (uor-x's jet of Js.Values stringOf): the JavaScript string of the code units `units`, as stringOf
/// builds it: `Value.adt "string"`, its discriminant the count of units (a `Signed` record, `negative` then
/// `magnitude`, as stringNode writes it) and one field, the Braun tree (`bt_of`, with one more unit of fuel than the
/// count) of the units as values (`unit_values`). `given` is the tag of `Value.int` and Js.Constants unitBits
/// (`unit_values`), the tags of a tuple and of the unit (`Shapes`), the tag of `Value.adt` and Js.Values stringName
/// (the name it carries), and the numbers of the fields `negative` and `magnitude`.
fn string_of(units: &V, given: &[V]) -> Result<V, Wanted> {
    let (int_tag, unit_bits, shapes, adt, name, negative, magnitude) = match given {
        [int_tag, unit_bits, tuple, unit, adt, name, negative, magnitude, ..] => {
            (tag(int_tag), unit_bits, Shapes { tuple: tag(tuple), unit: tag(unit) }, tag(adt), name.clone(), tag(negative), tag(magnitude))
        }
        _ => trap(),
    };
    let values = unit_values(units, int_tag, unit_bits)?;
    let count = int(items(&values)?.len() as i128);
    let tree = bt_of(&plus(&count, &V::Num(1)), &values, &shapes)?;
    let length = V::Rec(Fields::of(Rc::from([(negative, V::Bool(false)), (magnitude, count)])));
    Ok(ctor(adt, [name, length, list(&[tree])]))
}

/// `text_units` (uor-x's jet of Js.Values textUnits): the UTF-16 code units of a text, its UTF-8 bytes read by
/// `utf8_units` from the first, with as much fuel as it has bytes, with the constants of `table` (Js.Values utf8Table,
/// read once a request).
fn text_units(text: &V, table: &V) -> Result<V, Wanted> {
    let bytes = match look(text)? {
        V::Str(bytes) => bytes,
        _ => trap(),
    };
    Ok(match Utf8::table(table)? {
        Some(u) => utf8_units(&int(bytes.len() as i128), bytes, &V::Num(0), &u),
        None => list(&[]),
    })
}

/// `list_put` (uor-x's jet of Rust's Mir putValue, app/host/program.mjs JETS): the list with the item at `index`
/// replaced, its tail after the item shared, when the list holds `index`; none when it does not. Any list's items.
fn list_put(values: &V, index: &V, value: &V) -> Result<V, Wanted> {
    let Some(at) = small(index).and_then(size) else { return Ok(option(None)) };
    let mut front = Vec::new();
    let mut cell = values;
    loop {
        match look(cell)? {
            V::Ctor(LIST_CONS, parts) if front.len() == at => return Ok(option(Some(before(&front, ctor(LIST_CONS, [value.clone(), parts[1].clone()]))))),
            V::Ctor(LIST_CONS, parts) => {
                front.push(parts[0].clone());
                cell = &parts[1];
            }
            V::Ctor(LIST_NIL, _) => return Ok(option(None)),
            _ => trap(),
        }
    }
}

/// A constructor tag the program passes as a natural: a program word.
fn tag(v: &V) -> u32 {
    match small(v).and_then(|n| u32::try_from(n).ok()) {
        Some(n) => n,
        None => trap(),
    }
}

// ---- uor-x's jets of JavaScript's Braun trees (js/src/Js/Values.lex.tex btGet and btSet, app/host/program.mjs
// JETS). A node is `Value.tuple [value, odd, even]`: index 0 is the node's value, an odd index `2k + 1` is `k` in
// the odd subtree, an even one `2k + 2` is `k` in the even subtree. Any other value is a leaf. Each level spends one
// unit of fuel, as the model's recursion does, so the jets give the model's value for every input.

/// Where a node keeps its value and its two subtrees.
const BT_VALUE: usize = 0;
const BT_ODD: usize = 1;
const BT_EVEN: usize = 2;

/// The constructor tags of the values a Braun-tree jet reads and builds, which the program passes after the call's
/// own arguments (app/host/program.mjs JETS `extra`): `Value.tuple`, a node, and `Value.unit`, the field a node
/// lacks.
struct Shapes {
    tuple: u32,
    unit: u32,
}

impl Shapes {
    /// The tags passed after a jet's arguments, in the order its `extra` names them.
    fn of(tags: &[V]) -> Shapes {
        match tags {
            [tuple, unit, ..] => Shapes { tuple: tag(tuple), unit: tag(unit) },
            _ => trap(),
        }
    }

    /// The fields of a node, the list its `Value.tuple` holds; none for a leaf.
    fn fields<'a>(&self, t: &'a V) -> Result<Option<&'a V>, Wanted> {
        match t {
            V::Ctor(tag, parts) if *tag == self.tuple => Ok(parts.first()),
            V::Lazy(lazy) => self.fields(supplied(lazy)?),
            _ => Ok(None),
        }
    }

    /// Js.Values field: the item at `at` of a node's fields, `Value.unit` when they are shorter.
    fn field(&self, fields: &V, at: usize) -> Result<V, Wanted> {
        Ok(item(fields, at)?.unwrap_or_else(|| ctor(self.unit, [])))
    }

    /// Js.Values btNode.
    fn node(&self, value: V, odd: V, even: V) -> V {
        ctor(self.tuple, [list(&[value, odd, even])])
    }
}

/// The item at `at` of a list, as `prim index` gives it.
fn item(list: &V, at: usize) -> Result<Option<V>, Wanted> {
    Ok(match from(list, at)? {
        Some(V::Ctor(LIST_CONS, parts)) => Some(parts[0].clone()),
        _ => None,
    })
}

/// Where a Braun-tree index leads from a node: to the node itself, or to an index in its odd or even subtree.
enum Branch {
    Here,
    Odd(V),
    Even(V),
}

fn branch_of(index: &V) -> Branch {
    if is_zero(index) {
        return Branch::Here;
    }
    let two = V::Num(2);
    let half = divide(index, &two, false);
    if is_zero(&divide(index, &two, true)) { Branch::Even(minus(&half, &V::Num(1))) } else { Branch::Odd(half) }
}

/// One unit of fuel spent: the fuel left, or none when there was none.
fn spend(fuel: &V) -> Option<V> {
    if is_zero(fuel) { None } else { Some(minus(fuel, &V::Num(1))) }
}

/// `bt_get` (uor-x's jet of Js.Values btGet): the value at `index` of the tree `t`, an option; none when the fuel
/// runs out or the index reaches a leaf.
fn bt_get(fuel: &V, t: &V, index: &V, shapes: &Shapes) -> Result<V, Wanted> {
    let (mut fuel, mut t, mut index) = (fuel.clone(), t.clone(), index.clone());
    loop {
        fuel = match spend(&fuel) {
            Some(rest) => rest,
            None => return Ok(option(None)),
        };
        let fields = match shapes.fields(&t)? {
            Some(fields) => fields.clone(),
            None => return Ok(option(None)),
        };
        // A missing subtree is `Value.unit`, a leaf, where the walk ends in none whatever fuel is left.
        let (at, next) = match branch_of(&index) {
            Branch::Here => return Ok(option(item(&fields, BT_VALUE)?)),
            Branch::Odd(next) => (BT_ODD, next),
            Branch::Even(next) => (BT_EVEN, next),
        };
        t = match item(&fields, at)? {
            Some(subtree) => subtree,
            None => return Ok(option(None)),
        };
        index = next;
    }
}

/// `bt_set` (uor-x's jet of Js.Values btSet): the tree `t` with `value` at `index`. A leaf at index 0 becomes a node
/// holding `value`; a leaf elsewhere, or the tree where the fuel runs out, is kept as it is, and every node on the way
/// to it is built again, as the model builds it.
fn bt_set(fuel: &V, t: &V, index: &V, value: &V, shapes: &Shapes) -> Result<V, Wanted> {
    let (mut fuel, mut t, mut index) = (fuel.clone(), t.clone(), index.clone());
    // The nodes walked through, each its value, the subtree not taken, and whether the odd one was taken.
    let mut path: Vec<(V, V, bool)> = Vec::new();
    let mut built = loop {
        fuel = match spend(&fuel) {
            Some(rest) => rest,
            None => break t,
        };
        let fields = match shapes.fields(&t)? {
            Some(fields) => fields.clone(),
            None if is_zero(&index) => break shapes.node(value.clone(), ctor(shapes.unit, []), ctor(shapes.unit, [])),
            None => break t,
        };
        let (here, odd, even) = (shapes.field(&fields, BT_VALUE)?, shapes.field(&fields, BT_ODD)?, shapes.field(&fields, BT_EVEN)?);
        match branch_of(&index) {
            Branch::Here => break shapes.node(value.clone(), odd, even),
            Branch::Odd(next) => {
                path.push((here, even, true));
                t = odd;
                index = next;
            }
            Branch::Even(next) => {
                path.push((here, odd, false));
                t = even;
                index = next;
            }
        }
    };
    while let Some((here, other, odd)) = path.pop() {
        built = if odd { shapes.node(here, built, other) } else { shapes.node(here, other, built) };
    }
    Ok(built)
}

/// `bt_list` (uor-x's jet of Js.Values btList): the items of the tree `t` as btList lists them, one unit of fuel a
/// level: a node's value, then its odd and its even subtree's lists interleaved (interleave: one of each in turn, then
/// what is left of the longer); a leaf, or a level the fuel does not reach, lists nothing. The walk keeps its own
/// stack: each node's subtrees are listed before the node joins them.
fn bt_list(fuel: &V, t: &V, shapes: &Shapes) -> Result<V, Wanted> {
    enum Task {
        Visit(V, V),
        Join(V),
    }
    let mut tasks = Vec::from([Task::Visit(t.clone(), fuel.clone())]);
    let mut listed: Vec<Vec<V>> = Vec::new();
    while let Some(task) = tasks.pop() {
        match task {
            Task::Visit(t, fuel) => match spend(&fuel) {
                Some(rest) => match shapes.fields(&t)? {
                    Some(fields) => {
                        tasks.push(Task::Join(shapes.field(fields, BT_VALUE)?));
                        tasks.push(Task::Visit(shapes.field(fields, BT_EVEN)?, rest.clone()));
                        tasks.push(Task::Visit(shapes.field(fields, BT_ODD)?, rest));
                    }
                    None => listed.push(Vec::new()),
                },
                None => listed.push(Vec::new()),
            },
            Task::Join(here) => {
                let even = listed.pop().unwrap_or_else(|| trap());
                let odd = listed.pop().unwrap_or_else(|| trap());
                let mut joined = Vec::with_capacity(1 + odd.len() + even.len());
                joined.push(here);
                let (mut odd, mut even) = (odd.into_iter(), even.into_iter());
                loop {
                    match (odd.next(), even.next()) {
                        (Some(a), Some(b)) => joined.extend([a, b]),
                        (Some(a), None) => {
                            joined.push(a);
                            joined.extend(odd);
                            break;
                        }
                        (None, Some(b)) => {
                            joined.push(b);
                            joined.extend(even);
                            break;
                        }
                        (None, None) => break,
                    }
                }
                listed.push(joined);
            }
        }
    }
    Ok(list(&listed.pop().unwrap_or_else(|| trap())))
}

/// `bt_cons` (uor-x's jet of Js.Values btCons): the tree `t` with `value` at index 0 and every item one index up, one
/// unit of fuel a level: a node takes the new value, its old value goes in front of its old even subtree, which becomes
/// the odd one, and its old odd subtree becomes the even one; a leaf becomes a node of the value alone, and a level the
/// fuel does not reach stays as it is.
fn bt_cons(fuel: &V, value: &V, t: &V, shapes: &Shapes) -> Result<V, Wanted> {
    let (mut fuel, mut value, mut t) = (fuel.clone(), value.clone(), t.clone());
    // The values put at the nodes walked through, each with the subtree that becomes its even one.
    let mut path: Vec<(V, V)> = Vec::new();
    let mut built = loop {
        fuel = match spend(&fuel) {
            Some(rest) => rest,
            None => break t,
        };
        let fields = match shapes.fields(&t)? {
            Some(fields) => fields.clone(),
            None => break shapes.node(value, ctor(shapes.unit, []), ctor(shapes.unit, [])),
        };
        path.push((value, shapes.field(&fields, BT_ODD)?));
        value = shapes.field(&fields, BT_VALUE)?;
        t = shapes.field(&fields, BT_EVEN)?;
    };
    while let Some((here, even)) = path.pop() {
        built = shapes.node(here, built, even);
    }
    Ok(built)
}

/// `bt_append` (uor-x's jet of Js.Values btAppend): the items of `values` added to the tree `t` of `count` items, at
/// indices `count`, `count + 1`, ..., one btSet each (`bt_set`), each with one unit of fuel more than its index, as the
/// model sets them.
fn bt_append(t: &V, count: &V, values: &V, shapes: &Shapes) -> Result<V, Wanted> {
    let (mut t, mut index) = (t.clone(), count.clone());
    for value in items(values)? {
        let next = plus(&index, &V::Num(1));
        t = bt_set(&next, &t, &index, &value, shapes)?;
        index = next;
    }
    Ok(t)
}

/// `bt_prepend` (uor-x's jet of Js.Values btPrepend): the items of `values` in front of the tree `t`, in order, each
/// by one btCons (`bt_cons`) with `fuel`: the last first, as the model's recursion conses them on its way back.
fn bt_prepend(fuel: &V, t: &V, values: &V, shapes: &Shapes) -> Result<V, Wanted> {
    let mut t = t.clone();
    for value in items(values)?.iter().rev() {
        t = bt_cons(fuel, value, &t, shapes)?;
    }
    Ok(t)
}

/// `bt_of` (uor-x's jet of Js.Values btOf): the Braun tree of the list `values`, as btOf builds it: the first item at
/// the root, the rest alternately in the odd and the even subtree (alternate), one unit of fuel a level, a level the
/// fuel does not reach a leaf. The subtree at depth d holds the items from its start on, 2^d apart, and the starts at
/// depth d are 2^d - 1 ... 2^(d + 1) - 2, so the tree is built level by level from the deepest, each node's subtrees
/// starting 2^d and 2^(d + 1) past it.
fn bt_of(fuel: &V, values: &V, shapes: &Shapes) -> Result<V, Wanted> {
    let items = items(values)?;
    let reach = small(fuel).and_then(size).unwrap_or(usize::MAX);
    let starts = |depth: u32| 1usize.checked_shl(depth).map(|width| (width - 1, width));
    // the levels that hold an item and that the fuel reaches
    let mut levels = 0;
    while (levels as usize) < reach && matches!(starts(levels), Some((first, _)) if first < items.len()) {
        levels += 1;
    }
    let mut below: Vec<V> = Vec::new();
    for depth in (0..levels).rev() {
        let (first, width) = starts(depth).unwrap_or_else(|| trap());
        let child = |at: usize| if depth + 1 < levels && at < items.len() { below[at - (first + width)].clone() } else { ctor(shapes.unit, []) };
        let level: Vec<V> = (first..items.len().min(first + width))
            .map(|at| shapes.node(items[at].clone(), child(at + width), child(at + 2 * width)))
            .collect();
        below = level;
    }
    Ok(below.into_iter().next().unwrap_or_else(|| ctor(shapes.unit, [])))
}

/// Facets.Text's constants lexString reads, in the order the guest's `lex_string` takes them: quote, backslash,
/// percent, deleteControl, controlCount, asciiCount, c1Encoding, shortEscape, escapePrefix, hexGlyphs.
struct Lexical {
    quote: Rc<Vec<u8>>,
    backslash: Rc<Vec<u8>>,
    percent: u8,
    delete: u8,
    controls: usize,
    ascii: usize,
    c1: Rc<Vec<u8>>,
    short: Rc<Vec<u8>>,
    prefix: usize,
    hex: Rc<Vec<u8>>,
}

impl Lexical {
    fn of(constants: &[V]) -> Lexical {
        let count = |at| small(&given(constants, at)).and_then(size).unwrap_or_else(|| trap());
        let code = |at| *bytes(&given(constants, at)).first().unwrap_or_else(|| trap());
        Lexical {
            quote: bytes(&given(constants, 0)).clone(),
            backslash: bytes(&given(constants, 1)).clone(),
            percent: code(2),
            delete: code(3),
            controls: count(4),
            ascii: count(5),
            c1: bytes(&given(constants, 6)).clone(),
            short: bytes(&given(constants, 7)).clone(),
            prefix: count(8),
            hex: bytes(&given(constants, 9)).clone(),
        }
    }

    /// Facets.Text shortEscaped: the escape's prefix, then `point` in the escape's hex digits, padded with the first
    /// glyph to its width (and never cut).
    fn short_escaped(&self, point: usize, out: &mut Vec<u8>) {
        let (prefix, width, base) = (self.short.get(..self.prefix).unwrap_or_else(|| trap()), self.short.len().saturating_sub(self.prefix), self.hex.len());
        let mut written = Vec::new();
        let mut rest = point;
        loop {
            written.push(self.hex[rest % base]);
            rest /= base;
            if rest == 0 {
                break;
            }
        }
        out.extend_from_slice(prefix);
        out.extend(core::iter::repeat(self.hex[0]).take(width.saturating_sub(written.len())));
        out.extend(written.iter().rev());
    }
}

/// `lex_string` (uor-x's jet of Facets.Text lexString): `value` as a LexLean string literal, as escapeFrom writes it,
/// between quotes: a quote or a backslash after a backslash, a control byte, percent or delete as a short escape,
/// and so a C1 control (c1At: its UTF-8 encoding, whose last byte is within controlCount of c1Encoding's), whose
/// bytes it then passes; every other byte as it is.
fn lex_string(value: &[u8], lexical: &Lexical) -> V {
    let l = lexical;
    let (lead, floor) = match l.c1.split_last() {
        Some((floor, lead)) => (lead, *floor as usize),
        None => trap(),
    };
    let mut out = Vec::with_capacity(value.len() + 2 * l.quote.len());
    out.extend_from_slice(&l.quote);
    let mut at = 0;
    while let Some(&byte) = value.get(at) {
        let c1 = match value.get(at + lead.len()) {
            Some(&last) if value[at..].starts_with(lead) && floor <= last as usize && (last as usize) - floor < l.controls => Some(l.ascii + (last as usize - floor)),
            _ => None,
        };
        if l.quote.first() == Some(&byte) {
            out.extend_from_slice(&l.backslash);
            out.extend_from_slice(&l.quote);
        } else if l.backslash.first() == Some(&byte) {
            out.extend_from_slice(&l.backslash);
            out.extend_from_slice(&l.backslash);
        } else if (byte as usize) < l.controls || byte == l.percent || byte == l.delete {
            l.short_escaped(byte as usize, &mut out);
        } else if let Some(point) = c1 {
            l.short_escaped(point, &mut out);
            at += l.c1.len();
            continue;
        } else {
            out.push(byte);
        }
        at += 1;
    }
    out.extend_from_slice(&l.quote);
    V::Bytes(Rc::new(out))
}

/// `find_body` (uor-x's jet of core's Eval.findBody, app/host/program.mjs JETS): the first body of the list whose
/// `path` field, numbered `field` by the program, is `path`; none when no body has it.
fn find_body(bodies: &V, path: &V, field: u32) -> Result<V, Wanted> {
    let mut rest = bodies.clone();
    loop {
        let next = match look(&rest)? {
            V::Ctor(LIST_CONS, parts) => {
                let found = match look(&parts[0])? {
                    V::Rec(fields) => match fields.iter().find(|f| f.0 == field) {
                        Some(f) => equal(&f.1, path)?,
                        None => trap(),
                    },
                    _ => trap(),
                };
                if found {
                    return Ok(option(Some(parts[0].clone())));
                }
                parts[1].clone()
            }
            V::Ctor(LIST_NIL, _) => return Ok(option(None)),
            _ => trap(),
        };
        rest = next;
    }
}

/// `nat_at` (uor-x's jet of App.Decode.Packed natAt, app/host/program.mjs JETS): the unsigned LEB128 number at
/// `offset` of `source` and the offset after it, as natAt and natFrom read it. A byte below `base` (the model's
/// digitBase, a JETS extra) is the last digit; one at or above it is the digit `byte - base` with another after it,
/// each digit worth `base` times the one before. None when the bytes end before the last digit.
fn nat_at(source: &V, offset: &V, base: &V) -> V {
    let source = bytes(source);
    let base_n = num(base);
    let mut at = match small(offset).and_then(size) {
        Some(at) => at,
        None => return option(None),
    };
    let (mut value, mut scale) = (V::Num(0), V::Num(1));
    loop {
        let digit = match source.get(at) {
            Some(byte) => i128::from(*byte),
            None => return option(None),
        };
        at += 1;
        if digit < base_n {
            return option(Some(ctor(PROD_MK, [plus(&value, &times(&int(digit), &scale)), int(at as i128)])));
        }
        value = plus(&value, &times(&int(digit - base_n), &scale));
        scale = times(&scale, base);
    }
}

// ---- uor-x's jets of JavaScript's pure leaves (app/host/program.mjs JETS): Js.Number roundRatio, Js.Runtime
// keyMatches and critLeaf, and Js.Values utf8Units. Each follows its definition term by term on the guest's integers,
// so it gives the model's value for every input. The constants each definition reads (Js.Constants) are not this
// file's: the program passes them after the call's own arguments (JETS `extra`), in the order the jet names them, or,
// for utf8Units, the model gives them as an argument (its table, Js.Values utf8Table).

/// A constant the program passes, read where a jet takes it; a jet called with fewer traps.
fn given(constants: &[V], at: usize) -> V {
    match constants.get(at) {
        Some(c) => c.clone(),
        None => trap(),
    }
}

/// `prim subtract a b : Nat`: a natural difference, zero when `b` is the larger.
fn monus(a: &V, b: &V) -> V {
    let d = minus(a, b);
    if negative(&d) { V::Num(0) } else { d }
}

/// `prim quotient a b 0 : Nat` and `prim remainder a b 0 : Nat`: zero for a zero divisor, as the model states it.
fn over(a: &V, b: &V, remainder: bool) -> V {
    if is_zero(b) { V::Num(0) } else { divide(a, b, remainder) }
}

/// `a <=? b` and `a <? b` on naturals.
fn at_most(a: &V, b: &V) -> bool {
    order(a, b) != Ordering::Greater
}

fn below(a: &V, b: &V) -> bool {
    order(a, b) == Ordering::Less
}

/// The binary64 constants Js.Number roundRatio reads, in the order JETS `extra` passes them.
struct Binary64 {
    sign_bit: V,
    infinity_bits: V,
    integral_exponent: V,
    fraction_bits: V,
    integer_bits: V,
    two_pow52: V,
    two_pow53: V,
    max_biased_exponent: V,
}

impl Binary64 {
    fn of(constants: &[V]) -> Binary64 {
        Binary64 {
            sign_bit: given(constants, 0),
            infinity_bits: given(constants, 1),
            integral_exponent: given(constants, 2),
            fraction_bits: given(constants, 3),
            integer_bits: given(constants, 4),
            two_pow52: given(constants, 5),
            two_pow53: given(constants, 6),
            max_biased_exponent: given(constants, 7),
        }
    }
}

/// Js.Number pow2: two to `ex`, as powBy gives it with `ex + 1` units of fuel.
fn pow2(ex: &V) -> V {
    power(&V::Num(2), ex, &plus(ex, &V::Num(1)))
}

/// Js.Number roundHalfEven: `num / den` rounded to the nearest natural, a tie to the even one.
fn round_half_even(num: &V, den: &V) -> V {
    let qq = over(num, den, false);
    let twice = times(&over(num, den, true), &V::Num(2));
    let odd = same(&over(&qq, &V::Num(2), true), &V::Num(1));
    if below(den, &twice) || (same(&twice, den) && odd) { plus(&qq, &V::Num(1)) } else { qq }
}

/// Js.Number ratioLevel: `lp`, the bit length of `p`, when `p / q` reaches two to `lp - lq`, else one less.
fn ratio_level(p: &V, q: &V, lp: &V, lq: &V) -> V {
    let reached = if at_most(lq, lp) { at_most(&times(q, &pow2(&monus(lp, lq))), p) } else { at_most(q, &times(p, &pow2(&monus(lq, lp)))) };
    if reached { lp.clone() } else { monus(lp, &V::Num(1)) }
}

/// `round_ratio` (uor-x's jet of Js.Number roundRatio): the bits of the binary64 nearest `p / q`, negated when
/// `negative` is true; a tie goes to the even significand, a value too small for a subnormal to zero of its sign,
/// and `q` zero or a value past the largest finite one to the infinity of its sign.
fn round_ratio(negative: &V, p: &V, q: &V, f: &Binary64) -> V {
    let one = V::Num(1);
    let sgn = if truth(negative) { f.sign_bit.clone() } else { V::Num(0) };
    if is_zero(p) {
        return sgn;
    }
    let infinite = plus(&sgn, &f.infinity_bits);
    if is_zero(q) {
        return infinite;
    }
    let lq = bits(q, q);
    let level = ratio_level(p, q, &bits(p, p), &lq);
    let under = monus(&f.integral_exponent, &one);
    let top = plus(&lq, &f.fraction_bits);
    if at_most(&plus(&lq, &plus(&f.integer_bits, &one)), &level) {
        return infinite;
    }
    if below(&plus(&level, &plus(&f.integral_exponent, &one)), &lq) {
        return sgn;
    }
    let reach = plus(&level, &under);
    if at_most(&reach, &top) {
        return plus(&sgn, &round_half_even(&times(p, &pow2(&under)), q));
    }
    let k = monus(&reach, &top);
    let m0 = if at_most(&level, &top) {
        round_half_even(&times(p, &pow2(&monus(&top, &level))), q)
    } else {
        round_half_even(p, &times(q, &pow2(&monus(&level, &top))))
    };
    let carry = same(&m0, &f.two_pow53);
    let m = if carry { f.two_pow52.clone() } else { m0 };
    let be = plus(&plus(&k, &one), &V::Num(if carry { 1 } else { 0 }));
    if at_most(&f.max_biased_exponent, &be) {
        return infinite;
    }
    plus(&plus(&sgn, &times(&be, &f.two_pow52)), &monus(&m, &f.two_pow52))
}

/// `key_matches` (uor-x's jet of Js.Runtime keyMatches): whether the values `vs` are, one by one, `Value.int`s whose
/// magnitudes are the codes of `key`, and as many. `int` is the tag of `Value.int`, whose magnitude is its third field.
fn key_matches(vs: &V, key: &V, int: u32) -> Result<V, Wanted> {
    const MAGNITUDE: usize = 2;
    let (mut vs, mut key) = (vs.clone(), key.clone());
    loop {
        let (v, k) = match (look(&vs)?, look(&key)?) {
            (V::Ctor(LIST_NIL, _), V::Ctor(LIST_NIL, _)) => return Ok(V::Bool(true)),
            (V::Ctor(LIST_CONS, v), V::Ctor(LIST_CONS, k)) => (v.clone(), k.clone()),
            (V::Ctor(LIST_NIL | LIST_CONS, _), V::Ctor(LIST_NIL | LIST_CONS, _)) => return Ok(V::Bool(false)),
            _ => trap(),
        };
        match look(&v[0])? {
            V::Ctor(tag, fields) if *tag == int && same(&fields[MAGNITUDE], &k[0]) => {}
            _ => return Ok(V::Bool(false)),
        }
        vs = v[1].clone();
        key = k[1].clone();
    }
}

/// A key's unit at `place` as the crit-bit trie reads it: its code plus one, zero past the key's end.
fn crit_unit(key: &V, place: &V) -> Result<V, Wanted> {
    let code = match small(place).and_then(|at| usize::try_from(at).ok()) {
        Some(at) => item(key, at)?,
        None => None,
    };
    Ok(match code {
        Some(code) => plus(&code, &V::Num(1)),
        None => V::Num(0),
    })
}

/// An inner node of the crit-bit trie, as Js.Runtime reads it: a `Value.tuple` whose fields begin
/// `Value.int place _ threshold`, then the zero and the one child; the fields after them (the mask) follow.
struct Inner {
    head: V,
    place: V,
    threshold: V,
    zero: V,
    one: V,
    rest: V,
}

impl Inner {
    /// The inner node `t` is, or none; `tuple` and `int` are the tags of `Value.tuple` and `Value.int`.
    fn of(t: &V, tuple: u32, int: u32) -> Result<Option<Inner>, Wanted> {
        const PLACE: usize = 0;
        let fields = match look(t)? {
            V::Ctor(tag, parts) if *tag == tuple => &parts[0],
            _ => return Ok(None),
        };
        Ok(match look(fields)? {
            V::Ctor(LIST_CONS, head) => match (look(&head[0])?, look(&head[1])?) {
                (V::Ctor(tag, bit), V::Ctor(LIST_CONS, zero)) if *tag == int => match look(&zero[1])? {
                    V::Ctor(LIST_CONS, one) => Some(Inner {
                        head: head[0].clone(),
                        place: bit[PLACE].clone(),
                        threshold: bit[INT_MAGNITUDE].clone(),
                        zero: zero[0].clone(),
                        one: one[0].clone(),
                        rest: one[1].clone(),
                    }),
                    _ => None,
                },
                _ => None,
            },
            _ => None,
        })
    }

    /// The node again with children `zero` and `one`, its head and the fields after them as they were.
    fn with(&self, zero: V, one: V, tuple: u32) -> V {
        ctor(tuple, [before(&[self.head.clone(), zero, one], self.rest.clone())])
    }

    /// Whether `key` takes the one side here: its unit at the node's place is at least the threshold.
    fn one_side(&self, key: &V) -> Result<bool, Wanted> {
        Ok(at_most(&self.threshold, &crit_unit(key, &self.place)?))
    }
}

/// `crit_leaf` (uor-x's jet of Js.Runtime critLeaf): the node of the crit-bit trie `t` that `key`'s units lead to, at
/// most `fuel` inner nodes down (Inner): it leads to the one child when the key's unit at the node's place is at
/// least its threshold. Any other value, or the node where the fuel runs out, is where the walk ends. `tuple` and
/// `int` are the tags of `Value.tuple` and `Value.int`.
fn crit_leaf(fuel: &V, t: &V, key: &V, tuple: u32, int: u32) -> Result<V, Wanted> {
    let (mut fuel, mut t) = (fuel.clone(), t.clone());
    loop {
        fuel = match spend(&fuel) {
            Some(rest) => rest,
            None => return Ok(t),
        };
        t = match Inner::of(&t, tuple, int)? {
            Some(inner) if inner.one_side(key)? => inner.one,
            Some(inner) => inner.zero,
            None => return Ok(t),
        };
    }
}

/// The constructor tags and the field a crit-bit insertion reads and builds, which the program passes after the
/// call's own arguments (app/host/program.mjs JETS `extra`): `Value.tuple`, `Value.int` and `Value.adt`, and the
/// number of `Signed`'s field `magnitude`.
struct CritShapes {
    tuple: u32,
    int: u32,
    adt: u32,
    magnitude: u32,
}

impl CritShapes {
    fn of(given: &[V]) -> CritShapes {
        match given {
            [tuple, int, adt, magnitude, ..] => CritShapes { tuple: tag(tuple), int: tag(int), adt: tag(adt), magnitude: tag(magnitude) },
            _ => trap(),
        }
    }

    /// Js.Runtime natOf: a `Value.adt`'s discriminant's magnitude, zero for any other value or none.
    fn nat_of(&self, v: Option<V>) -> Result<V, Wanted> {
        match v.as_ref().map(look).transpose()? {
            Some(V::Ctor(tag, parts)) if *tag == self.adt => field(&parts[1], self.magnitude),
            _ => Ok(V::Num(0)),
        }
    }
}

/// `crit_insert` (uor-x's jet of Js.Runtime critInsert): the crit-bit trie `t` with `leaf`, the new key `key`'s, hung
/// off at the bit of `place` with mask `mask` and `threshold`. The walk goes down the inner nodes (Inner) whose bit
/// comes first: a lower place, or the same place and a mask not below `mask`, to the side `key` takes. Where it stops
/// (any other value, or a node of a later bit) the new node (critSplit) takes in what was there: `Value.int place
/// false threshold`, then that and the leaf on the sides the key's unit at `place` gives, then `mask_value`. Where
/// the fuel runs out the subtree stays as it is. Each node on the way is built again with the new child, its head
/// and the fields after its children as they were. A node's mask is its fourth field read as natOf reads it.
fn crit_insert(fuel: &V, t: &V, key: &V, place: &V, mask: &V, threshold: &V, mask_value: &V, leaf: &V, shapes: &CritShapes) -> Result<V, Wanted> {
    const MASK: usize = 3;
    let (mut fuel, mut t) = (fuel.clone(), t.clone());
    // The nodes walked through, each with whether the walk took its one child.
    let mut path: Vec<(Inner, bool)> = Vec::new();
    let mut built = loop {
        fuel = match spend(&fuel) {
            Some(rest) => rest,
            None => break t,
        };
        let inner = match Inner::of(&t, shapes.tuple, shapes.int)? {
            Some(inner) => inner,
            None => break crit_split(t, key, place, threshold, mask_value, leaf, shapes)?,
        };
        let node_mask = match look(&t)? {
            V::Ctor(_, parts) => shapes.nat_of(item(&parts[0], MASK)?)?,
            _ => trap(),
        };
        if below(place, &inner.place) || (same(place, &inner.place) && below(&node_mask, mask)) {
            break crit_split(t, key, place, threshold, mask_value, leaf, shapes)?;
        }
        let one = inner.one_side(key)?;
        t = if one { inner.one.clone() } else { inner.zero.clone() };
        path.push((inner, one));
    };
    while let Some((inner, one)) = path.pop() {
        built = if one { inner.with(inner.zero.clone(), built, shapes.tuple) } else { inner.with(built, inner.one.clone(), shapes.tuple) };
    }
    Ok(built)
}

/// A property store's fields (Js.Runtime mkProps), each where `prop_entry` reads it: the next insertion number, the
/// entries' Braun tree and the index's crit-bit trie.
const PROPS_NEXT: usize = 0;
const PROPS_ENTRIES: usize = 2;
const PROPS_INDEX: usize = 3;
/// A leaf of the trie (Js.Runtime critLeafOf): `Value.adt "leaf"` whose discriminant is the insertion number and
/// whose fields are the key's units.
const LEAF_NUMBER: usize = 1;
const LEAF_UNITS: usize = 2;

/// `prop_entry` (uor-x's jet of Js.Runtime propEntry): the entry a property store `ps` keeps for `key`, an option. The
/// trie is walked to the leaf the key leads to (critLeaf, one unit of fuel a level from the store's next number plus
/// one), the leaf's units compared with the key (keyMatches) and the entry of its insertion number read from the
/// entries' tree (btGet). A store's missing field reads as unit, as nthOr reads it. `shapes` are the tags of
/// `Value.tuple` and the unit (`Shapes`), then `Value.int` and `Value.adt` (`CritShapes`' order) and the number of
/// the field `magnitude`.
fn prop_entry(ps: &V, key: &V, given: &[V]) -> Result<V, Wanted> {
    let (shapes, crit) = match given {
        [tuple, unit, int, adt, magnitude, ..] => (
            Shapes { tuple: tag(tuple), unit: tag(unit) },
            CritShapes { tuple: tag(tuple), int: tag(int), adt: tag(adt), magnitude: tag(magnitude) },
        ),
        _ => trap(),
    };
    let fields = match shapes.fields(ps)? {
        Some(fields) => fields.clone(),
        None => list(&[]),
    };
    let next = crit.nat_of(item(&fields, PROPS_NEXT)?)?;
    let leaf = crit_leaf(&plus(&next, &V::Num(1)), &shapes.field(&fields, PROPS_INDEX)?, key, crit.tuple, crit.int)?;
    match look(&leaf)? {
        V::Ctor(tag, parts) if *tag == crit.adt && truth(&key_matches(&parts[LEAF_UNITS], key, crit.int)?) => {
            let number = field(&parts[LEAF_NUMBER], crit.magnitude)?;
            bt_get(&plus(&number, &V::Num(1)), &shapes.field(&fields, PROPS_ENTRIES)?, &number, &shapes)
        }
        _ => Ok(option(None)),
    }
}

/// Where a property store keeps its count of live keys (Js.Runtime mkProps), after `PROPS_NEXT`.
const PROPS_LIVE: usize = 1;

/// `props_put` (uor-x's jet of Js.Runtime propsPut): the property store `ps` with the entry `e` stored under `key`. The
/// trie is walked to the leaf the key leads to (critLeaf, as `prop_entry` walks it); a leaf of the key (keyMatches)
/// has its entry replaced (btSet at its insertion number), and otherwise the key takes the next number (propsAdd):
/// its entry is set there, the live count goes up one, and its leaf (critLeafOf: `Value.adt` named Js.Runtime
/// leafName, the number its discriminant and the key's units as values its fields) is hung off the trie (critAdd, as
/// `crit_insert` hangs it) at the first bit where the key leaves the leaf's key (critOf), or, where the walk ends at
/// no leaf, is the whole trie. The store is built again as mkProps builds it: its next number and live count each
/// `Value.adt` named Js.Values natName (nat_value), then the entries and the index; a missing field reads as natOf
/// and nthOr read it. `given` is `prop_entry`'s (the tags of `Value.tuple`, the unit, `Value.int` and `Value.adt`,
/// and the number of the field `magnitude`), then the number of the field `negative`, the tag of `Value.boolean` and
/// Js.Constants nanBits (critOf's bitsOf), Js.Values natName, Js.Runtime leafName and Js.Constants unitBits.
fn props_put(ps: &V, key: &V, e: &V, given: &[V]) -> Result<V, Wanted> {
    let (shapes, crit, negative, boolean, nan_bits, nat_name, leaf_name, unit_bits) = match given {
        [tuple, unit, int, adt, magnitude, negative, boolean, nan_bits, nat_name, leaf_name, unit_bits, ..] => (
            Shapes { tuple: tag(tuple), unit: tag(unit) },
            CritShapes { tuple: tag(tuple), int: tag(int), adt: tag(adt), magnitude: tag(magnitude) },
            tag(negative),
            tag(boolean),
            nan_bits,
            nat_name,
            leaf_name,
            unit_bits,
        ),
        _ => trap(),
    };
    let signed = |n: V| V::Rec(Fields::of(Rc::from([(negative, V::Bool(false)), (crit.magnitude, n)])));
    let nat = |n: V| ctor(crit.adt, [nat_name.clone(), signed(n), list(&[])]);
    let fields = match shapes.fields(ps)? {
        Some(fields) => fields.clone(),
        None => list(&[]),
    };
    let next = crit.nat_of(item(&fields, PROPS_NEXT)?)?;
    let live = crit.nat_of(item(&fields, PROPS_LIVE)?)?;
    let (entries, index) = (shapes.field(&fields, PROPS_ENTRIES)?, shapes.field(&fields, PROPS_INDEX)?);
    let props = |next: V, live: V, entries: V, index: V| ctor(shapes.tuple, [list(&[nat(next), nat(live), entries, index])]);
    let fuel = plus(&next, &V::Num(1));
    let leaf = || -> Result<V, Wanted> { Ok(ctor(crit.adt, [leaf_name.clone(), signed(next.clone()), unit_values(key, crit.int, unit_bits)?])) };
    let index = match look(&crit_leaf(&fuel, &index, key, crit.tuple, crit.int)?)? {
        V::Ctor(tag, parts) if *tag == crit.adt => {
            if truth(&key_matches(&parts[LEAF_UNITS], key, crit.int)?) {
                let number = field(&parts[LEAF_NUMBER], crit.magnitude)?;
                let entries = bt_set(&plus(&number, &V::Num(1)), &entries, &number, e, &shapes)?;
                return Ok(props(next.clone(), live, entries, index));
            }
            let bits_of = |v: &V| -> Result<V, Wanted> {
                Ok(match look(v)? {
                    V::Ctor(tag, parts) if *tag == crit.int => parts[INT_MAGNITUDE].clone(),
                    V::Ctor(tag, parts) if *tag == boolean => V::Num(if truth(&parts[0]) { 1 } else { 0 }),
                    _ => nan_bits.clone(),
                })
            };
            let (place, mask, threshold) = crit_bit(&parts[LEAF_UNITS], key, &V::Num(0), bits_of)?;
            crit_insert(&fuel, &index, key, &place, &mask, &threshold, &nat(mask.clone()), &leaf()?, &crit)?
        }
        _ => leaf()?,
    };
    let entries = bt_set(&fuel, &entries, &next, e, &shapes)?;
    Ok(props(fuel, plus(&live, &V::Num(1)), entries, index))
}

/// Js.Runtime critSplit: the inner node of the bit of `place` and `threshold` that holds `t` and `leaf`, the leaf on
/// the side of `key`'s own bit there, then `mask_value`.
fn crit_split(t: V, key: &V, place: &V, threshold: &V, mask_value: &V, leaf: &V, shapes: &CritShapes) -> Result<V, Wanted> {
    let head = ctor(shapes.int, [place.clone(), V::Bool(false), threshold.clone()]);
    let (zero, one) = if at_most(threshold, &crit_unit(key, place)?) { (t, leaf.clone()) } else { (leaf.clone(), t) };
    Ok(ctor(shapes.tuple, [list(&[head, zero, one, mask_value.clone()])]))
}

/// The constructor tags, constant and field numbers Js.Runtime critOf reads and builds, which the program passes after
/// the call's own arguments (app/host/program.mjs JETS `extra`): `Value.int` and `Value.boolean`, Js.Constants
/// nanBits, and the numbers of `Crit`'s fields `place`, `mask` and `threshold`.
struct CritOfShapes {
    int: u32,
    boolean: u32,
    nan_bits: V,
    place: u32,
    mask: u32,
    threshold: u32,
}

impl CritOfShapes {
    fn of(given: &[V]) -> CritOfShapes {
        match given {
            [int, boolean, nan_bits, place, mask, threshold, ..] => CritOfShapes {
                int: tag(int),
                boolean: tag(boolean),
                nan_bits: nan_bits.clone(),
                place: tag(place),
                mask: tag(mask),
                threshold: tag(threshold),
            },
            _ => trap(),
        }
    }

    /// Js.Runtime bitsOf: a `Value.int`'s magnitude, a `Value.boolean`'s one or zero, nanBits for any other value.
    fn bits_of(&self, v: &V) -> Result<V, Wanted> {
        Ok(match look(v)? {
            V::Ctor(tag, parts) if *tag == self.int => parts[INT_MAGNITUDE].clone(),
            V::Ctor(tag, parts) if *tag == self.boolean => V::Num(if truth(&parts[0]) { 1 } else { 0 }),
            _ => self.nan_bits.clone(),
        })
    }
}

/// `crit_of` (uor-x's jet of Js.Runtime critOf): where the key a leaf holds (`vs`, its units as values, from place
/// `i` on) first leaves `key`, as the `Crit` record { place, mask, threshold } of its fields in that order. A unit is
/// read plus one (bitsOf, critUnit), zero past an end; at the first place the two differ (or the leaf's end) the mask
/// is half the span critSpan finds, the doubling that brings both units to one value, and the threshold is the
/// larger unit's multiple of the span plus the mask (critAt).
fn crit_of(vs: &V, key: &V, i: &V, shapes: &CritOfShapes) -> Result<V, Wanted> {
    let (place, mask, threshold) = crit_bit(vs, key, i, |v| shapes.bits_of(v))?;
    Ok(V::Rec(Fields::of(Rc::from([(shapes.place, place), (shapes.mask, mask), (shapes.threshold, threshold)]))))
}

/// Js.Runtime critOf's bit, as its place, mask and threshold: `bits_of` reads a leaf's value as bitsOf does.
fn crit_bit(vs: &V, key: &V, i: &V, bits_of: impl Fn(&V) -> Result<V, Wanted>) -> Result<(V, V, V), Wanted> {
    let (mut vs, mut i) = (vs.clone(), i.clone());
    let (a, span) = loop {
        let b = crit_unit(key, &i)?;
        let next = match look(&vs)? {
            V::Ctor(LIST_NIL, _) => break (b.clone(), crit_span(&b, &V::Num(0), &b)),
            V::Ctor(LIST_CONS, parts) => {
                let a = plus(&bits_of(&parts[0])?, &V::Num(1));
                if !same(&a, &b) {
                    break (a.clone(), crit_span(&plus(&a, &b), &a, &b));
                }
                parts[1].clone()
            }
            _ => trap(),
        };
        vs = next;
        i = plus(&i, &V::Num(1));
    };
    let two = V::Num(2);
    let mask = over(&span, &two, false);
    let threshold = plus(&times(&over(&a, &span, false), &span), &mask);
    Ok((i, mask, threshold))
}

/// Js.Runtime critSpan from a span of one: the span doubled, and `a` and `b` halved, until they are equal or the
/// fuel runs out.
fn crit_span(fuel: &V, a: &V, b: &V) -> V {
    let two = V::Num(2);
    let (mut fuel, mut a, mut b, mut span) = (fuel.clone(), a.clone(), b.clone(), V::Num(1));
    loop {
        fuel = match spend(&fuel) {
            Some(rest) => rest,
            None => return span,
        };
        if same(&a, &b) {
            return span;
        }
        a = over(&a, &two, false);
        b = over(&b, &two, false);
        span = times(&span, &two);
    }
}

/// `unit_values` (uor-x's jet of Js.Values unitValues): each code unit of `units` as `Value.int unitBits false unit`,
/// in order; `int` is the tag of `Value.int` and `unit_bits` Js.Constants unitBits.
fn unit_values(units: &V, int: u32, unit_bits: &V) -> Result<V, Wanted> {
    let mut values = Vec::new();
    let mut cell = units.clone();
    loop {
        let next = match look(&cell)? {
            V::Ctor(LIST_CONS, parts) => {
                values.push(ctor(int, [unit_bits.clone(), V::Bool(false), parts[0].clone()]));
                parts[1].clone()
            }
            V::Ctor(LIST_NIL, _) => return Ok(list(&values)),
            _ => trap(),
        };
        cell = next;
    }
}

// ---- uor-x's jets of core's text and bit leaves (app/host/program.mjs JETS): Census glue and decimal, which write
// every answer's values as text, and Bits bitsAnd, bitsOr and bitsXor, which JavaScript's bitwise operators call. Each
// follows its definition term by term; the constants they read are passed after the call's own arguments.

/// A string's UTF-8 bytes.
fn text(v: &V) -> &Rc<Vec<u8>> {
    match v {
        V::Str(t) => t,
        _ => trap(),
    }
}

/// `glue` (uor-x's jet of core's Census glue): the strings of `parts` one after another. glue joins their UTF-8
/// encodings pairwise (joinRounds) and decodes the whole, which, every part being a string, always decodes.
fn glue(parts: &V) -> Result<V, Wanted> {
    let mut out = Vec::new();
    let mut cell = parts;
    loop {
        match look(cell)? {
            V::Ctor(LIST_CONS, cons) => {
                out.extend_from_slice(text(&cons[0]));
                cell = &cons[1];
            }
            V::Ctor(LIST_NIL, _) => return Ok(V::Str(Rc::new(out))),
            _ => trap(),
        }
    }
}

/// `decimal` (uor-x's jet of core's Census decimal): the digits of `n` in `base` (Bits decimalBase), most significant
/// first, each its glyph of `glyphs` (Bits decimalGlyphs; glyphAt gives none past the list), as decimalDigits finds
/// them with `n + 1` units of fuel and glue joins them.
fn decimal(n: &V, base: &V, glyphs: &V) -> Result<V, Wanted> {
    let glyphs = items(glyphs)?;
    let glyph = |d: &V| -> Rc<Vec<u8>> {
        match small(d).and_then(|d| usize::try_from(d).ok()).and_then(|d| glyphs.get(d)) {
            Some(g) => text(g).clone(),
            None => Rc::new(Vec::new()),
        }
    };
    // the digits found, least significant first
    let mut digits = Vec::new();
    let (mut fuel, mut n) = (plus(n, &V::Num(1)), n.clone());
    while let Some(rest) = spend(&fuel) {
        fuel = rest;
        if below(&n, base) {
            digits.push(glyph(&n));
            break;
        }
        digits.push(glyph(&over(&n, base, true)));
        n = over(&n, base, false);
    }
    let mut out = Vec::new();
    for digit in digits.iter().rev() {
        out.extend_from_slice(digit);
    }
    Ok(V::Str(Rc::new(out)))
}

/// Bits bitsAnd, bitsOr and bitsXor: each of `width` places of `a` and `b` in `radix` (Bits binaryRadix) is one when
/// its digits are both one, either one, or unequal. A place past both numbers' digits is zero in each, which none of
/// the three makes one, so the walk stops there.
#[derive(Clone, Copy)]
enum BitOp {
    And,
    Or,
    Xor,
}

fn bitwise(op: BitOp, width: &V, a: &V, b: &V, radix: &V) -> V {
    let one = V::Num(1);
    let (mut rest, mut a, mut b) = (width.clone(), a.clone(), b.clone());
    let (mut out, mut place) = (V::Num(0), V::Num(1));
    while let Some(fewer) = spend(&rest) {
        if is_zero(&a) && is_zero(&b) {
            break;
        }
        rest = fewer;
        let (x, y) = (over(&a, radix, true), over(&b, radix, true));
        let set = match op {
            BitOp::And => same(&x, &one) && same(&y, &one),
            BitOp::Or => same(&x, &one) || same(&y, &one),
            BitOp::Xor => !same(&x, &y),
        };
        if set {
            out = plus(&out, &place);
        }
        place = times(&place, radix);
        a = over(&a, radix, false);
        b = over(&b, radix, false);
    }
    out
}

/// The UTF-8 constants Js.Values utf8Units reads, in the order its table (Js.Values utf8Table) lists them.
struct Utf8 {
    ascii_limit: V,
    two_lead: V,
    three_lead: V,
    four_lead: V,
    two_bytes: V,
    three_bytes: V,
    four_bytes: V,
    supplementary: V,
    high_surrogate: V,
    low_surrogate: V,
    surrogate_span: V,
}

impl Utf8 {
    /// The constants a table lists, its first items; none when it is shorter, where utf8Units gives no units.
    fn table(table: &V) -> Result<Option<Utf8>, Wanted> {
        Ok(match items(table)?.as_slice() {
            [ascii_limit, two_lead, three_lead, four_lead, two_bytes, three_bytes, four_bytes, supplementary, high_surrogate, low_surrogate, surrogate_span, ..] => Some(Utf8 {
                ascii_limit: ascii_limit.clone(),
                two_lead: two_lead.clone(),
                three_lead: three_lead.clone(),
                four_lead: four_lead.clone(),
                two_bytes: two_bytes.clone(),
                three_bytes: three_bytes.clone(),
                four_bytes: four_bytes.clone(),
                supplementary: supplementary.clone(),
                high_surrogate: high_surrogate.clone(),
                low_surrogate: low_surrogate.clone(),
                surrogate_span: surrogate_span.clone(),
            }),
            _ => None,
        })
    }

    /// Js.Values utf8Byte: the byte at `i`, or the ASCII limit, a continuation's floor, past the end.
    fn byte(&self, bytes: &[u8], i: &V) -> V {
        match small(i).and_then(|i| usize::try_from(i).ok()).and_then(|i| bytes.get(i)) {
            Some(b) => V::Num(i64::from(*b)),
            None => self.ascii_limit.clone(),
        }
    }

    /// A continuation byte's payload, `c - asciiLimit` stopping at zero, times `scale`.
    fn payload(&self, c: &V, scale: &V) -> V {
        times(&monus(c, &self.ascii_limit), scale)
    }
}

/// `utf8_units` (uor-x's jet of Js.Values utf8Units): the UTF-16 code units of at most `fuel` characters of `bytes`
/// from byte `i`, a supplementary one as its two surrogates. A lead byte reads three bytes after it, a missing one as
/// the ASCII limit, and each payload is a natural difference, so malformed bytes give the model's units.
fn utf8_units(fuel: &V, bytes: &[u8], i: &V, u: &Utf8) -> V {
    let mut units = Vec::new();
    let (mut fuel, mut i) = (fuel.clone(), i.clone());
    loop {
        fuel = match spend(&fuel) {
            Some(rest) => rest,
            None => break,
        };
        if !matches!(small(&i), Some(at) if at >= 0 && (at as u128) < bytes.len() as u128) {
            break;
        }
        let c0 = u.byte(bytes, &i);
        let at = |offset: i128| plus(&i, &int(offset));
        if below(&c0, &u.ascii_limit) {
            units.push(c0);
            i = at(1);
            continue;
        }
        let (c1, c2, c3) = (u.byte(bytes, &at(1)), u.byte(bytes, &at(2)), u.byte(bytes, &at(3)));
        if below(&c0, &u.three_lead) {
            units.push(plus(&times(&monus(&c0, &u.two_lead), &u.two_bytes), &monus(&c1, &u.ascii_limit)));
            i = at(2);
        } else if below(&c0, &u.four_lead) {
            let lead = times(&monus(&c0, &u.three_lead), &u.three_bytes);
            units.push(plus(&plus(&lead, &u.payload(&c1, &u.two_bytes)), &monus(&c2, &u.ascii_limit)));
            i = at(3);
        } else {
            let lead = times(&monus(&c0, &u.four_lead), &u.four_bytes);
            let cp = plus(&plus(&plus(&lead, &u.payload(&c1, &u.three_bytes)), &u.payload(&c2, &u.two_bytes)), &monus(&c3, &u.ascii_limit));
            let off = monus(&cp, &u.supplementary);
            units.push(plus(&u.high_surrogate, &over(&off, &u.surrogate_span, false)));
            units.push(plus(&u.low_surrogate, &over(&off, &u.surrogate_span, true)));
            i = at(4);
        }
    }
    list(&units)
}

// ---- uor-x's jets of more of JavaScript's pure leaves (app/host/program.mjs JETS): Js.Number shortestGo, the
// shortest decimal digits that read back as a binary64, Js.Number decimalCodes, a natural's decimal digits, and
// Js.Values unitsIn, a string's code units over a range of its Braun tree. Each follows its definition term by term on the guest's integers, so it gives the model's value for
// every input; the constants and constructor tags they read are passed after the call's own arguments.

/// The constants Js.Number shortestGo reads, in the order JETS `extra` passes them: Js.Constants decimalOffset and
/// decimalBase, then roundRatio's (`Binary64`).
struct Decimal {
    offset: V,
    base: V,
    binary64: Binary64,
}

impl Decimal {
    fn of(constants: &[V]) -> Decimal {
        let binary64 = Binary64::of(constants.get(2..).unwrap_or_else(|| trap()));
        Decimal { offset: given(constants, 0), base: given(constants, 1), binary64 }
    }

    /// Js.Number pow10: the base to `ex`, as powBy gives it with `ex + 1` units of fuel.
    fn pow10(&self, ex: &V) -> V {
        power(&self.base, ex, &plus(ex, &V::Num(1)))
    }

    /// Js.Number decimalRoundTrips: whether the digits `s`, the last at decimal offset `j_off`, read back as `bits`.
    fn round_trips(&self, bits: &V, s: &V, j_off: &V) -> bool {
        let read = if at_most(&self.offset, j_off) {
            round_ratio(&V::Bool(false), &times(s, &self.pow10(&monus(j_off, &self.offset))), &V::Num(1), &self.binary64)
        } else {
            round_ratio(&V::Bool(false), s, &self.pow10(&monus(&self.offset, j_off)), &self.binary64)
        };
        same(&read, bits)
    }

    /// Js.Number normalizeDigits: `k` digits `s` that rounded up to `k + 1` lose their last, a zero.
    fn normalize(&self, k: &V, s: &V, j_off: &V) -> V {
        if at_most(&self.pow10(k), s) {
            ctor(PROD_MK, [over(s, &self.base, false), plus(j_off, &V::Num(1))])
        } else {
            ctor(PROD_MK, [s.clone(), j_off.clone()])
        }
    }
}

/// `shortest_go` (uor-x's jet of Js.Number shortestGo): the fewest digits, from `k` on and at most `fuel` tries, of
/// `num / den` rounded to nearest (or the other way, when it is not exact) that read back as `bits`, with the decimal
/// offset of the last; `(0, decimalOffset)` when the fuel runs out first.
fn shortest_go(fuel: &V, k: &V, bits: &V, num: &V, den: &V, n_off: &V, d: &Decimal) -> V {
    let (mut fuel, mut k) = (fuel.clone(), k.clone());
    loop {
        fuel = match spend(&fuel) {
            Some(rest) => rest,
            None => return ctor(PROD_MK, [V::Num(0), d.offset.clone()]),
        };
        let j_off = monus(n_off, &k);
        let whole = at_most(&d.offset, &j_off);
        let sn = if whole { num.clone() } else { times(num, &d.pow10(&monus(&d.offset, &j_off))) };
        let sd = if whole { times(den, &d.pow10(&monus(&j_off, &d.offset))) } else { den.clone() };
        let fl = over(&sn, &sd, false);
        let near = round_half_even(&sn, &sd);
        if d.round_trips(bits, &near, &j_off) {
            return d.normalize(&k, &near, &j_off);
        }
        let other = if same(&near, &fl) { plus(&fl, &V::Num(1)) } else { fl };
        if !is_zero(&over(&sn, &sd, true)) && d.round_trips(bits, &other, &j_off) {
            return d.normalize(&k, &other, &j_off);
        }
        k = plus(&k, &V::Num(1));
    }
}

/// `decimal_codes` (uor-x's jet of Js.Number decimalCodes, with decimalGo): the code units of `n`'s digits in `base`
/// (Js.Constants decimalBase), most significant first, each `zero` (Js.Constants codeZero) plus its digit, as
/// decimalGo finds them, least significant first, with `n + 1` units of fuel. Every number written as a string (an
/// index key, an integer concatenated) is written so.
fn decimal_codes(n: &V, zero: &V, base: &V) -> V {
    let mut codes = Vec::new();
    let (mut fuel, mut n) = (plus(n, &V::Num(1)), n.clone());
    while let Some(rest) = spend(&fuel) {
        fuel = rest;
        codes.push(plus(zero, &over(&n, base, true)));
        if below(&n, base) {
            break;
        }
        n = over(&n, base, false);
    }
    codes.reverse();
    list(&codes)
}

/// Where `Value.int` keeps its magnitude, a code unit's value.
const INT_MAGNITUDE: usize = 2;

/// The first index of a Braun tree no walk reaches: two to the number of its levels, less one (a node at level `l`,
/// from one, has an index below two to `l`, less one). It walks every node once, with a worklist, not the Rust stack.
fn unreached(t: &V, shapes: &Shapes) -> Result<V, Wanted> {
    let mut levels: usize = 0;
    let mut work = Vec::from([(t.clone(), 1usize)]);
    while let Some((node, level)) = work.pop() {
        if let Some(fields) = shapes.fields(&node)? {
            levels = levels.max(level);
            for at in [BT_ODD, BT_EVEN] {
                if let Some(subtree) = item(fields, at)? {
                    work.push((subtree, level + 1));
                }
            }
        }
    }
    let levels = int(levels as i128);
    Ok(minus(&power(&V::Num(2), &levels, &plus(&levels, &V::Num(1))), &V::Num(1)))
}

/// The items at indices `lo` .. `lo + count - 1` of the tree `t` that `keep` keeps, in order, each as `keep` gives it.
/// Each index is walked as btGet walks it (with one more unit of fuel than the index); once one is missing the walk
/// stops at the first index none reaches, which every later index is past, so a count past the tree costs no more
/// than it.
fn tree_items(count: &V, t: &V, lo: &V, shapes: &Shapes, keep: impl Fn(&V) -> Result<Option<V>, Wanted>) -> Result<Vec<V>, Wanted> {
    let mut kept = Vec::new();
    let (mut rest, mut i) = (count.clone(), lo.clone());
    let mut reach: Option<V> = None;
    loop {
        rest = match spend(&rest) {
            Some(rest) => rest,
            None => break,
        };
        if matches!(&reach, Some(end) if !below(&i, end)) {
            break;
        }
        match bt_get(&plus(&i, &V::Num(1)), t, &i, shapes)? {
            V::Ctor(OPTION_SOME, found) => kept.extend(keep(&found[0])?),
            _ => {
                if reach.is_none() {
                    reach = Some(unreached(t, shapes)?);
                }
            }
        }
        i = plus(&i, &V::Num(1));
    }
    Ok(kept)
}

/// `units_in` (uor-x's jet of Js.Values unitsIn): the magnitudes of the `Value.int`s at indices `lo` ..
/// `lo + count - 1` of the tree `t`, in order, in front of `acc`; an index unitAt finds no `Value.int` at gives none
/// (`tree_items`).
fn units_in(count: &V, t: &V, lo: &V, acc: &V, shapes: &Shapes, int_tag: u32) -> Result<V, Wanted> {
    let units = tree_items(count, t, lo, shapes, |found| {
        Ok(match look(found)? {
            V::Ctor(tag, fields) if *tag == int_tag => Some(fields[INT_MAGNITUDE].clone()),
            _ => None,
        })
    })?;
    Ok(before(&units, acc.clone()))
}

/// `values_in` (uor-x's jet of Js.Values valuesIn): the values at indices `lo` .. `lo + count - 1` of the tree `t`, in
/// order, in front of `acc`; an index btGet finds nothing at gives none (`tree_items`).
fn values_in(count: &V, t: &V, lo: &V, acc: &V, shapes: &Shapes) -> Result<V, Wanted> {
    Ok(before(&tree_items(count, t, lo, shapes, |found| Ok(Some(found.clone())))?, acc.clone()))
}

fn is_zero(v: &V) -> bool {
    matches!(v, V::Num(0))
}

fn negative(v: &V) -> bool {
    match v {
        V::Num(n) => *n < 0,
        V::Big(b) => b.neg,
        _ => trap(),
    }
}

/// An integer that fits 128 signed bits; none past them, which is past any count or position.
fn small(v: &V) -> Option<i128> {
    match v {
        V::Num(n) => Some(i128::from(*n)),
        V::Big(b) => b.small(),
        _ => trap(),
    }
}

/// A count or position as an address-sized number, or none when it is negative or past every address: no list or
/// byte string is that long.
fn size(n: i128) -> Option<usize> {
    usize::try_from(n).ok()
}

// ---- The program's code: its functions, auxiliary words, nodes and pool, in tables a link patch adds to.

/// A node's kinds (format.json `program.numbers.kind`).
use format::program::kind::{
    ADD, AND, BEQ, BLE, BLT, BOOL, BYTES, CALL, CONSTRUCTOR, FIRST, IF, LET, MATCH, NOT, NUM, OR, PRIMITIVE, PROJECT, RECORD,
    SECOND, STRING, UNIT, VAR,
};

/// A VAR node's y (format.json `program.numbers.read`): `read::LAST` when it is the last read of its slot on every
/// path from it (app/host/program.mjs markLastReads).
use format::program::read;

/// A link patch's layout (format.json `program.link`): its header's words and each function entry's.
use format::program::link;
/// A link patch's magic: its first word.
const LINK_MAGIC: u32 = u32::from_le_bytes(link::MAGIC);

/// A node: its kind and three operands (format.json `program.words.node`), laid out as the program's node words are,
/// so the program's node table is read in place as nodes (`Table`): WebAssembly's memory is little-endian, as the
/// program's words are.
#[derive(Clone, Copy)]
#[repr(C)]
struct Node {
    kind: u32,
    x: u32,
    y: u32,
    z: u32,
}

// A `Node` is a node's words, in format.json's order; a change to that order stops the build here.
const _: () = assert!(
    node::KIND == 0 && node::X == 1 && node::Y == 2 && node::Z == 3 && node::WORDS * WORD == core::mem::size_of::<Node>()
);

/// A function: how many parameters it takes, how many slots a call of it holds, its body node, and whether its code
/// is linked (format.json `program.words.function`). A call of a function whose code is not linked yet stops the
/// machine (`run`) until a link patch gives the code (`holo_link`).
#[derive(Clone, Copy)]
struct Function {
    parameters: u32,
    slots: u32,
    body: u32,
    linked: bool,
}

/// A table of the program's code: read in place where the linker put the program (`items`), until a link patch adds
/// to it; it is then copied once into `grown`, which holds it and every later addition, and `items` reads that. A
/// program whose code is all linked never copies its tables, so a request costs what it did before code on demand.
struct Table<T: 'static> {
    items: &'static [T],
    grown: Vec<T>,
}

impl<T: Copy> Table<T> {
    const EMPTY: Table<T> = Table { items: &[], grown: Vec::new() };

    /// The table read in place from `items`, the program's own.
    fn of(items: &'static [T]) -> Table<T> {
        Table { items, grown: Vec::new() }
    }

    /// Add `more` at the table's end.
    fn extend(&mut self, more: impl Iterator<Item = T>) {
        if self.grown.is_empty() {
            self.grown.extend_from_slice(self.items);
        }
        self.grown.extend(more);
        // SAFETY: `grown` is the table's from now on and changes only here, where `items` is set again; no reader
        // holds a reference into it across a call that adds to it (they copy what they read).
        self.items = unsafe { core::slice::from_raw_parts(self.grown.as_ptr(), self.grown.len()) };
    }
}

/// The program's code, read from these tables from its first use on: the program's own (`load`), and what each link
/// patch adds at their ends (`holo_link`). A function or a node is named by its position in its table, an auxiliary
/// word (a list of parts, a record's fields, a match's branches and their binders' slots) by its position in `aux`,
/// and a constant's bytes by their offset in `pool`: a patch's code, whose names the host made absolute for the
/// tables' ends, reads as the program's own does. The function table is copied, each `linked` checked as it is.
struct Code {
    functions: Vec<Function>,
    aux: Table<u32>,
    nodes: Table<Node>,
    pool: Table<u8>,
}

static mut CODE: Code = Code { functions: Vec::new(), aux: Table::EMPTY, nodes: Table::EMPTY, pool: Table::EMPTY };
/// Whether `CODE` holds the program yet: it is read when an export first needs it (`program`).
static mut LOADED: bool = false;

fn code() -> &'static Code {
    // SAFETY: a guest is single-threaded, and the tables change only in `load` and `holo_link`, which hold no
    // reference to them across a call that reads them.
    unsafe { &*core::ptr::addr_of!(CODE) }
}

fn code_mut() -> &'static mut Code {
    // SAFETY: as for `code`.
    unsafe { &mut *core::ptr::addr_of_mut!(CODE) }
}

fn node(index: u32) -> Node {
    code().nodes.items[index as usize]
}

/// The auxiliary word at `at`.
fn aux(at: u32) -> u32 {
    code().aux.items[at as usize]
}

fn pool(offset: u32, length: u32) -> Vec<u8> {
    let start = offset as usize;
    match code().pool.items.get(start..within(start.checked_add(length as usize))) {
        Some(bytes) => bytes.to_vec(),
        None => trap(),
    }
}

/// A position or size that must not overflow: one that does is a program or patch the guest refuses.
fn within(n: Option<usize>) -> usize {
    match n {
        Some(n) => n,
        None => trap(),
    }
}

/// The words of a program or a link patch, u32 little-endian as the host writes them, read with no word past them.
struct Words<'a>(&'a [u8]);

impl<'a> Words<'a> {
    /// The word at `index`.
    fn at(&self, index: usize) -> u32 {
        let start = within(index.checked_mul(WORD));
        match self.0.get(start..within(start.checked_add(WORD))).map(<[u8; WORD]>::try_from) {
            Some(Ok(word)) => u32::from_le_bytes(word),
            _ => trap(),
        }
    }

    /// The `count` words from `at` on, read from their bytes, which are taken at once.
    fn words(&self, at: usize, count: usize) -> impl Iterator<Item = u32> + 'a {
        self.table(at, count, 1).chunks_exact(WORD).map(|w| little(w, 0))
    }

    /// The `count` nodes from word `at` on, `node::WORDS` each, read from their bytes, which are taken at once.
    fn nodes(&self, at: usize, count: usize) -> impl Iterator<Item = Node> + 'a {
        self.table(at, count, node::WORDS).chunks_exact(WORD * node::WORDS).map(|n| Node {
            kind: little(n, node::KIND),
            x: little(n, node::X),
            y: little(n, node::Y),
            z: little(n, node::Z),
        })
    }

    /// The bytes of `count` entries of `words` words each, from word `at` on.
    fn table(&self, at: usize, count: usize, words: usize) -> &'a [u8] {
        let length = within(count.checked_mul(words).and_then(|w| w.checked_mul(WORD)));
        self.bytes(within(at.checked_mul(WORD)), length)
    }

    /// The `length` bytes from byte `at` on.
    fn bytes(&self, at: usize, length: usize) -> &'a [u8] {
        match self.0.get(at..within(at.checked_add(length))) {
            Some(bytes) => bytes,
            None => trap(),
        }
    }
}

/// The word at `at` among the words of `entry`, an entry's bytes whose length is a whole number of words.
fn little(entry: &[u8], at: usize) -> u32 {
    let start = WORD * at;
    match <[u8; WORD]>::try_from(&entry[start..start + WORD]) {
        Ok(word) => u32::from_le_bytes(word),
        Err(_) => trap(),
    }
}

/// A word that is a truth: 1 true, 0 false (a function's `linked`).
fn flag(word: u32) -> bool {
    match word {
        0 => false,
        1 => true,
        _ => trap(),
    }
}

/// The program's bytes, as the linker placed them at `base()`: `word(header::TOTAL)` of them.
fn program_bytes() -> &'static [u8] {
    // SAFETY: the linker placed the program's `word(header::TOTAL)` bytes at `base()`, and nothing writes them.
    unsafe { core::slice::from_raw_parts(base() as *const u8, word(header::TOTAL) as usize) }
}

/// `bytes`, a whole number of `T`s at an address aligned for them, read in place as them: the program's auxiliary
/// words or nodes, which are u32 words as `T` is (`Node`'s layout is its words').
fn in_place<T>(bytes: &'static [u8]) -> &'static [T] {
    let size = core::mem::size_of::<T>();
    if bytes.len() % size != 0 || bytes.as_ptr() as usize % core::mem::align_of::<T>() != 0 {
        trap();
    }
    // SAFETY: the bytes are a whole number of `T`s, aligned for them, and stay where they are, unwritten; `T` is
    // u32 words, any bits of which are a `T`.
    unsafe { core::slice::from_raw_parts(bytes.as_ptr() as *const T, bytes.len() / size) }
}

/// Read the program's code where the linker put it into `CODE`: the header says where each table starts, and each
/// ends where the next starts (the functions at the auxiliary words, they at the nodes, the nodes at the pool, the
/// pool at the program's end), as app/host/program.mjs lays them out.
fn load() {
    let program = Words(program_bytes());
    let at = |part: usize| word(part) as usize;
    let functions = at(header::FUNCTIONS);
    if at(header::POOL_AT) % WORD != 0 || within(functions.checked_mul(function::WORDS)) != within(at(header::AUX_AT).checked_sub(at(header::FUNCTIONS_AT))) {
        trap();
    }
    let code = code_mut();
    code.functions.extend((0..functions).map(|f| {
        let entry = at(header::FUNCTIONS_AT) + function::WORDS * f;
        Function {
            parameters: program.at(entry + function::PARAMETERS),
            slots: program.at(entry + function::SLOTS),
            body: program.at(entry + function::BODY),
            linked: flag(program.at(entry + function::LINKED)),
        }
    }));
    let span = |from: usize, to: usize| program.bytes(within(from.checked_mul(WORD)), within(to.checked_sub(from).and_then(|w| w.checked_mul(WORD))));
    code.aux = Table::of(in_place(span(at(header::AUX_AT), at(header::NODES_AT))));
    code.nodes = Table::of(in_place(span(at(header::NODES_AT), at(header::POOL_AT) / WORD)));
    code.pool = Table::of(program.bytes(at(header::POOL_AT), within(at(header::TOTAL).checked_sub(at(header::POOL_AT)))));
    kept().results.resize(functions, None);
    grown();
}

/// Size what is kept for each node to the node table, which has just grown: each constant's value (`Kept`) and, in
/// a profiling build, each node's count.
fn grown() {
    let count = code().nodes.items.len();
    kept().constants.resize(count, None);
    #[cfg(feature = "profile")]
    profile::grow(count);
}

/// Apply the link patch `patch` (format.json `program.link`): its header, its function entries, then the auxiliary
/// words, nodes and pool bytes it appends at the ends of those tables, in that order, filling it exactly. Each
/// function entry gives a function its code, which is then linked; one already linked, one the program does not
/// have, a bad magic or a patch of another length is a trap.
fn apply(patch: &[u8]) {
    let words = Words(patch);
    let count = |part: usize| words.at(part) as usize;
    if words.at(link::header::MAGIC) != LINK_MAGIC {
        trap();
    }
    let functions_at = link::header::WORDS;
    let aux_at = within(count(link::header::FUNCTIONS).checked_mul(link::function::WORDS).and_then(|n| n.checked_add(functions_at)));
    let nodes_at = within(aux_at.checked_add(count(link::header::AUX)));
    let pool_at = within(count(link::header::NODES).checked_mul(node::WORDS).and_then(|n| n.checked_add(nodes_at)).and_then(|n| n.checked_mul(WORD)));
    if within(pool_at.checked_add(count(link::header::POOL))) != patch.len() {
        trap();
    }
    let code = code_mut();
    code.aux.extend(words.words(aux_at, count(link::header::AUX)));
    code.nodes.extend(words.nodes(nodes_at, count(link::header::NODES)));
    code.pool.extend(words.bytes(pool_at, count(link::header::POOL)).iter().copied());
    for f in 0..count(link::header::FUNCTIONS) {
        let entry = functions_at + link::function::WORDS * f;
        let function = match code.functions.get_mut(words.at(entry + link::function::INDEX) as usize) {
            Some(function) if !function.linked => function,
            _ => trap(),
        };
        *function = Function {
            parameters: words.at(entry + link::function::PARAMETERS),
            slots: words.at(entry + link::function::SLOTS),
            body: words.at(entry + link::function::BODY),
            linked: true,
        };
    }
    grown();
}

/// What a request has already worked out, kept for the rest of it: the value of each constant node (NUM, BYTES,
/// STRING), built the first time it is reached, and the value of each definition with no parameters, evaluated the
/// first time it is called. The language is pure and total, so either is what every later evaluation would give.
/// Both are sized to their tables when the code is loaded, and `constants` grows with the node table (`grown`).
struct Kept {
    constants: Vec<Option<V>>,
    results: Vec<Option<V>>,
}

static mut KEPT: Kept = Kept { constants: Vec::new(), results: Vec::new() };

fn kept() -> &'static mut Kept {
    // SAFETY: a guest is single-threaded, and no caller holds the reference across another call.
    unsafe { &mut *core::ptr::addr_of_mut!(KEPT) }
}

/// The value of a constant node, built once.
fn constant(index: u32, n: &Node) -> V {
    let slot = &mut kept().constants[index as usize];
    if let Some(v) = slot {
        return v.clone();
    }
    let v = match n.kind {
        NUM => norm(Big::from_bytes(&pool(n.x, n.y), n.z != 0)),
        BYTES => V::Bytes(Rc::new(pool(n.x, n.y))),
        _ => V::Str(Rc::new(pool(n.x, n.y))),
    };
    *slot = Some(v.clone());
    v
}

/// Take the values on `values` from `from` on, in order, onto the end of `into`: moved as they are, with no drop.
fn move_onto(values: &mut Vec<V>, from: usize, into: &mut Vec<V>) {
    let count = match values.len().checked_sub(from) {
        Some(count) => count,
        None => trap(),
    };
    into.reserve(count);
    // SAFETY: `values` holds `count` values from `from` on and `into` has room for them past its length; once copied
    // they belong to `into` alone, as both lengths say, so each is dropped once.
    unsafe {
        core::ptr::copy_nonoverlapping(values.as_ptr().add(from), into.as_mut_ptr().add(into.len()), count);
        values.set_len(from);
        into.set_len(into.len() + count);
    }
}

/// Enter function `f` on the arguments that lie on `values` from `from` on, which it takes off: its slots, the
/// arguments first and the rest unit, go on `slots` from a new `base`, and its caller's base is kept on `stack` to
/// return to. A call its caller makes last, with nothing of the caller's left to finish (no frame above the caller's
/// own `Return`), is a tail call: the callee's slots take the caller's place, which are dropped. Returns the body;
/// none, with nothing changed, when `f`'s code is not linked yet.
fn enter(f: u32, values: &mut Vec<V>, from: usize, slots: &mut Vec<V>, base: &mut usize, stack: &mut Vec<Frame>) -> Option<u32> {
    let function = code().functions[f as usize];
    if !function.linked {
        return None;
    }
    let count = function.slots as usize;
    if values.len() - from > count {
        trap();
    }
    match stack.last() {
        None | Some(Frame::Return { .. }) => slots.truncate(*base),
        Some(_) => {
            stack.push(Frame::Return { base: *base as u32 });
            *base = slots.len();
        }
    }
    move_onto(values, from, slots);
    slots.resize_with(*base + count, || V::Unit);
    Some(function.body)
}

/// Where the parts a strict node evaluates, left to right, before it is finished lie, `count` of them: listed in the
/// auxiliary words, or the node's own operands.
struct Parts {
    count: u32,
    from: PartsFrom,
}

enum PartsFrom {
    /// Auxiliary words from `start`, `stride` apart, each a node: a constructor's, call's or primitive's list of
    /// parts, or a record's fields' values.
    Listed { start: u32, stride: u32 },
    /// The node's own operands, the first `count` of these: x then y, or PROJECT's y alone.
    Operands([u32; 2]),
}

impl Parts {
    /// The parts of the strict node `n`.
    fn of(n: &Node) -> Parts {
        let (count, from) = match n.kind {
            CONSTRUCTOR | CALL | PRIMITIVE => (n.z, PartsFrom::Listed { start: n.y, stride: 1 }),
            RECORD => (n.y, PartsFrom::Listed { start: n.x + field::VALUE as u32, stride: field::WORDS as u32 }),
            PROJECT => (1, PartsFrom::Operands([n.y, n.y])),
            NOT | FIRST | SECOND => (1, PartsFrom::Operands([n.x, n.x])),
            ADD | BEQ | BLE | BLT => (2, PartsFrom::Operands([n.x, n.y])),
            _ => trap(),
        };
        Parts { count, from }
    }

    /// The node of part `at`.
    fn at(&self, at: u32) -> u32 {
        match self.from {
            PartsFrom::Listed { start, stride } => aux(start + at * stride),
            PartsFrom::Operands(nodes) => nodes[at as usize],
        }
    }
}

// ---- Result types, as the program names them (format.json `program.numbers.result`, prism-code's RESULT): Nat,
// Int, then the fixed widths.

use format::program::result;

/// The bits of a fixed-width type and whether it is signed, from the Rust type of the same width; `None` for Nat
/// and Int.
fn fixed(kind: u32) -> Option<(u32, bool)> {
    match kind {
        result::UINT8 => Some((u8::BITS, false)),
        result::UINT16 => Some((u16::BITS, false)),
        result::UINT32 => Some((u32::BITS, false)),
        result::UINT64 => Some((u64::BITS, false)),
        result::INT8 => Some((i8::BITS, true)),
        result::INT16 => Some((i16::BITS, true)),
        result::INT32 => Some((i32::BITS, true)),
        result::INT64 => Some((i64::BITS, true)),
        _ => None,
    }
}

/// `Fixed.fromInt`: the value modulo the width, in the type's range.
fn wrap(kind: u32, value: i128) -> i128 {
    let (bits, signed) = match fixed(kind) {
        Some(shape) => shape,
        None => trap(),
    };
    let modulus = 1i128 << bits;
    let low = value.rem_euclid(modulus);
    if signed && low >= modulus / 2 { low - modulus } else { low }
}

/// `checkedFromInt`: the value when the type holds it.
fn checked(kind: u32, value: Option<i128>) -> V {
    let (bits, signed) = match fixed(kind) {
        Some(shape) => shape,
        None => trap(),
    };
    let (least, greatest) = if signed { (-(1i128 << (bits - 1)), (1i128 << (bits - 1)) - 1) } else { (0, (1i128 << bits) - 1) };
    match value {
        Some(n) if n >= least && n <= greatest => ctor(OPTION_SOME, [int(n)]),
        _ => ctor(OPTION_NONE, []),
    }
}

/// Arithmetic at a result type: Nat and Int are exact, a fixed width wraps.
fn at(kind: u32, value: i128) -> V {
    int(if fixed(kind).is_some() { wrap(kind, value) } else { value })
}

fn items(v: &V) -> Result<Vec<V>, Wanted> {
    let mut out = Vec::new();
    let mut cell = v;
    loop {
        match look(cell)? {
            V::Ctor(LIST_CONS, parts) => {
                out.push(parts[0].clone());
                cell = &parts[1];
            }
            V::Ctor(LIST_NIL, _) => return Ok(out),
            _ => trap(),
        }
    }
}

/// The cells of a list from position `start` on, read in place: a list is walked only as far as it is read. The cell
/// it gives is looked into.
fn from(v: &V, start: usize) -> Result<Option<&V>, Wanted> {
    let mut cell = look(v)?;
    for _ in 0..start {
        match cell {
            V::Ctor(LIST_CONS, parts) => cell = look(&parts[1])?,
            V::Ctor(LIST_NIL, _) => return Ok(None),
            _ => trap(),
        }
    }
    Ok(Some(cell))
}

/// The first `count` items of the list `v`, or none when it is shorter.
fn take(v: &V, count: usize) -> Result<Option<Vec<V>>, Wanted> {
    let mut out = Vec::new();
    let mut cell = v;
    while out.len() < count {
        match look(cell)? {
            V::Ctor(LIST_CONS, parts) => {
                out.push(parts[0].clone());
                cell = &parts[1];
            }
            V::Ctor(LIST_NIL, _) => return Ok(None),
            _ => trap(),
        }
    }
    Ok(Some(out))
}

fn count(v: &V) -> Result<usize, Wanted> {
    let mut n = 0;
    let mut cell = v;
    loop {
        match look(cell)? {
            V::Ctor(LIST_CONS, parts) => {
                n += 1;
                cell = &parts[1];
            }
            V::Ctor(LIST_NIL, _) => return Ok(n),
            _ => trap(),
        }
    }
}

/// `values` before the list `tail`, which is shared, not copied.
fn before(values: &[V], tail: V) -> V {
    let mut out = tail;
    for value in values.iter().rev() {
        out = ctor(LIST_CONS, [value.clone(), out]);
    }
    out
}

fn list(values: &[V]) -> V {
    before(values, ctor(LIST_NIL, []))
}

fn option(value: Option<V>) -> V {
    match value {
        Some(v) => ctor(OPTION_SOME, [v]),
        None => ctor(OPTION_NONE, []),
    }
}

/// RFC 3629: a byte that continues a UTF-8 sequence is 10xxxxxx.
const UTF8_TAIL_MASK: u8 = 0b1100_0000;
const UTF8_TAIL: u8 = 0b1000_0000;

// ---- Primitives, numbered by format.json `program.numbers.operation`: prism-code's GUEST_PRIMITIVES, then uor-x's
// own on from them.

use format::program::operation;

fn primitive(op: u32, kind: u32, v: &[V]) -> Result<V, Wanted> {
    Ok(match op {
        // subtract: Nat stops at zero, Int does not, a fixed width wraps.
        operation::SUBTRACT => {
            if fixed(kind).is_some() {
                at(kind, exact(num(&v[0]).checked_sub(num(&v[1]))))
            } else {
                let d = minus(&v[0], &v[1]);
                if kind == result::NAT && negative(&d) { V::Num(0) } else { d }
            }
        }
        // A fixed width wraps, so a product past 127 bits is still exact once reduced; Nat and Int are exact.
        operation::MULTIPLY => {
            if fixed(kind).is_some() {
                int(wrap(kind, num(&v[0]).wrapping_mul(num(&v[1]))))
            } else {
                times(&v[0], &v[1])
            }
        }
        // quotient and remainder: a zero divisor answers the stated zero case; both round toward zero.
        operation::QUOTIENT => if is_zero(&v[1]) { v[2].clone() } else { divide(&v[0], &v[1], false) },
        operation::REMAINDER => if is_zero(&v[1]) { v[2].clone() } else { divide(&v[0], &v[1], true) },
        operation::TO_NAT | operation::TO_INT => v[0].clone(),
        operation::EQUAL => V::Bool(equal(&v[0], &v[1])?),
        operation::APPEND => match &v[0] {
            V::Bytes(left) => {
                let mut out = (**left).clone();
                out.extend_from_slice(bytes(&v[1]));
                V::Bytes(Rc::new(out))
            }
            _ => before(&items(&v[0])?, v[1].clone()),
        },
        operation::LENGTH => int(match &v[0] {
            V::Bytes(b) => b.len() as i128,
            // String.length counts characters: every byte that does not continue one.
            V::Str(text) => text.iter().filter(|byte| (**byte & UTF8_TAIL_MASK) != UTF8_TAIL).count() as i128,
            _ => count(&v[0])? as i128,
        }),
        operation::INDEX => {
            let i = small(&v[1]).unwrap_or(-1);
            match &v[0] {
                V::Bytes(b) => option(if i >= 0 && i < b.len() as i128 { Some(V::Num(i64::from(b[i as usize]))) } else { None }),
                _ => option(match usize::try_from(i).ok() {
                    Some(i) => match from(&v[0], i)? {
                        Some(V::Ctor(LIST_CONS, parts)) => Some(parts[0].clone()),
                        _ => None,
                    },
                    None => None,
                }),
            }
        }
        operation::SLICE => {
            let (start, count) = match (small(&v[1]), small(&v[2])) {
                (Some(s), Some(c)) => (s, c),
                _ => return Ok(option(None)),
            };
            let end = match start.checked_add(count) {
                Some(end) => end,
                None => return Ok(option(None)),
            };
            match &v[0] {
                V::Bytes(b) => option(match (size(start), size(count), size(end)) {
                    (Some(s), Some(_), Some(e)) if e <= b.len() => Some(V::Bytes(Rc::new(b[s..e].to_vec()))),
                    _ => None,
                }),
                _ => option(match (size(start), size(count)) {
                    (Some(s), Some(c)) => match from(&v[0], s)? {
                        Some(rest) => take(rest, c)?.map(|part| list(&part)),
                        None => None,
                    },
                    _ => None,
                }),
            }
        }
        operation::COMPARE_BYTES => ctor(
            match bytes(&v[0]).as_slice().cmp(bytes(&v[1]).as_slice()) {
                core::cmp::Ordering::Less => ORDERING_LT,
                core::cmp::Ordering::Equal => ORDERING_EQ,
                core::cmp::Ordering::Greater => ORDERING_GT,
            },
            [],
        ),
        operation::NEGATE => if fixed(kind).is_some() { at(kind, exact(num(&v[0]).checked_neg())) } else { negated(&v[0]) },
        // Checked arithmetic: none outside the type.
        operation::CHECKED_ADD => checked(kind, num(&v[0]).checked_add(num(&v[1]))),
        operation::CHECKED_SUBTRACT => checked(kind, num(&v[0]).checked_sub(num(&v[1]))),
        operation::CHECKED_MULTIPLY => checked(kind, num(&v[0]).checked_mul(num(&v[1]))),
        operation::CHECKED_NEGATE => checked(kind, num(&v[0]).checked_neg()),
        operation::CHECKED_QUOTIENT => checked(kind, if num(&v[1]) == 0 { None } else { num(&v[0]).checked_div(num(&v[1])) }),
        operation::CHECKED_CONVERT => checked(kind, small(&v[0])),
        operation::BIT_AND => int(wrap(kind, num(&v[0]) & num(&v[1]))),
        operation::BIT_OR => int(wrap(kind, num(&v[0]) | num(&v[1]))),
        operation::BIT_XOR => int(wrap(kind, num(&v[0]) ^ num(&v[1]))),
        operation::BIT_NOT => int(wrap(kind, !num(&v[0]))),
        // A shift of the width or more is refused.
        operation::SHIFT_LEFT | operation::SHIFT_RIGHT => {
            let (bits, _) = match fixed(kind) {
                Some(shape) => shape,
                None => trap(),
            };
            let amount = num(&v[1]);
            option(if amount >= 0 && amount < bits as i128 {
                Some(int(wrap(kind, if op == operation::SHIFT_LEFT { num(&v[0]) << amount as u32 } else { num(&v[0]) >> amount as u32 })))
            } else {
                None
            })
        }
        operation::UTF8_ENCODE => match &v[0] {
            V::Str(text) => V::Bytes(text.clone()),
            _ => trap(),
        },
        operation::UTF8_DECODE => {
            let b = bytes(&v[0]);
            option(if core::str::from_utf8(b).is_ok() { Some(V::Str(b.clone())) } else { None })
        }
        // FIPS 180-4 SHA-256 and SHA-512, the digest's bytes in the order the standard prints them.
        operation::SHA256 => V::Bytes(Rc::new(sha256(bytes(&v[0])).to_vec())),
        operation::SHA512 => V::Bytes(Rc::new(sha512(bytes(&v[0])).to_vec())),
        operation::POWER => power(&v[0], &v[1], &v[2]),
        operation::BITS => bits(&v[0], &v[1]),
        operation::CELLS_GET => cells_get(&v[0], &v[1])?,
        operation::CELLS_SET => cells_set(&v[0], &v[1], &v[2], tag(&v[3]))?,
        operation::CELLS_PUT => cells_put(&v[0], &v[1], &v[2])?,
        operation::ASSIGN_LOCAL => local::assign(v)?,
        operation::JUMP_LOCAL => local::jump(v)?,
        operation::LIST_PUT => list_put(&v[0], &v[1], &v[2])?,
        operation::PROP_ENTRY => prop_entry(&v[0], &v[1], &v[2..])?,
        operation::BT_LIST => bt_list(&v[0], &v[1], &Shapes::of(&v[2..]))?,
        operation::BT_CONS => bt_cons(&v[0], &v[1], &v[2], &Shapes::of(&v[3..]))?,
        operation::BT_APPEND => bt_append(&v[0], &v[1], &v[2], &Shapes::of(&v[3..]))?,
        operation::BT_PREPEND => bt_prepend(&v[0], &v[1], &v[2], &Shapes::of(&v[3..]))?,
        operation::VALUES_IN => values_in(&v[0], &v[1], &v[2], &v[3], &Shapes::of(&v[4..]))?,
        operation::PROP_GOT => prop_got(&v[0], &v[1], &v[2], &v[3..])?,
        operation::PROPS_PUT => props_put(&v[0], &v[1], &v[2], &v[3..])?,
        operation::TEXT_UNITS => text_units(&v[0], &v[1])?,
        operation::STRING_OF => string_of(&v[0], &v[1..])?,
        operation::CODES_EQ => codes_eq(&v[0], &v[1])?,
        operation::WALK_CHAIN => walk_chain(&v[0], &v[1], &v[2], &v[3], &v[4], &v[5..])?,
        operation::WALK_ENTRY => walk_entry(&v[0], &v[1], &v[2], &v[3], &v[4..])?,
        operation::WALK_ENTRY_AT => walk_entry_at(&v[0], &v[1], &v[2], &v[3], &v[4], &v[5..])?,
        operation::CALLEE_OF => callee_of(&v[0], &v[1], &v[2..])?,
        operation::NUMBER_INDEX => number_index(&v[0], &v[1..]),
        operation::PICK => pick(&v[0], &v[1], &v[2], tag(&given(v, 3)))?,
        operation::BT_GET => bt_get(&v[0], &v[1], &v[2], &Shapes::of(&v[3..]))?,
        operation::BT_SET => bt_set(&v[0], &v[1], &v[2], &v[3], &Shapes::of(&v[4..]))?,
        operation::BT_OF => bt_of(&v[0], &v[1], &Shapes::of(&v[2..]))?,
        operation::LEX_STRING => lex_string(bytes(&v[0]), &Lexical::of(&v[1..])),
        operation::FIND_BODY => find_body(&v[0], &v[1], tag(&v[2]))?,
        operation::FLOAT_ADD => float::arithmetic(float::Arithmetic::Add, v),
        operation::FLOAT_SUB => float::arithmetic(float::Arithmetic::Sub, v),
        operation::FLOAT_MUL => float::arithmetic(float::Arithmetic::Mul, v),
        operation::FLOAT_DIV => float::arithmetic(float::Arithmetic::Div, v),
        operation::FLOAT_ROUND => float::round(v),
        operation::POW2 => float::pow2(&v[0]),
        operation::FLOAT_SIGN => float::sign(&v[0], &v[1]),
        operation::FLOAT_EMAX => float::emax(&v[0]),
        operation::FLOAT_INF => float::inf(&v[0], &v[1]),
        operation::FLOAT_MAG => float::mag(&v[0], &v[1], &v[2]),
        operation::FLOAT_FIELD => float::field(&v[0], &v[1], &v[2]),
        operation::ROUND_RATIO => round_ratio(&v[0], &v[1], &v[2], &Binary64::of(&v[3..])),
        operation::UTF8_UNITS => match Utf8::table(&v[3])? {
            Some(u) => utf8_units(&v[0], bytes(&v[1]), &v[2], &u),
            None => list(&[]),
        },
        operation::KEY_MATCHES => key_matches(&v[0], &v[1], tag(&given(v, 2)))?,
        operation::SHORTEST_GO => shortest_go(&v[0], &v[1], &v[2], &v[3], &v[4], &v[5], &Decimal::of(&v[6..])),
        operation::CRIT_LEAF => crit_leaf(&v[0], &v[1], &v[2], tag(&given(v, 3)), tag(&given(v, 4)))?,
        operation::CRIT_INSERT => crit_insert(&v[0], &v[1], &v[2], &v[3], &v[4], &v[5], &v[6], &v[7], &CritShapes::of(&v[8..]))?,
        operation::UNITS_IN => units_in(&v[0], &v[1], &v[2], &v[3], &Shapes::of(&v[4..]), tag(&given(v, 6)))?,
        operation::CRIT_OF => crit_of(&v[0], &v[1], &v[2], &CritOfShapes::of(&v[3..]))?,
        operation::UNIT_VALUES => unit_values(&v[0], tag(&given(v, 1)), &given(v, 2))?,
        operation::NAT_AT => nat_at(&v[0], &v[1], &given(v, 2)),
        operation::GLUE => glue(&v[0])?,
        operation::DECIMAL => decimal(&v[0], &given(v, 1), &given(v, 2))?,
        operation::DECIMAL_CODES => decimal_codes(&v[0], &given(v, 1), &given(v, 2)),
        operation::BITS_AND => bitwise(BitOp::And, &v[0], &v[1], &v[2], &given(v, 3)),
        operation::BITS_OR => bitwise(BitOp::Or, &v[0], &v[1], &v[2], &given(v, 3)),
        operation::BITS_XOR => bitwise(BitOp::Xor, &v[0], &v[1], &v[2], &given(v, 3)),
        operation::FLOAT_LT => float::compare(float::Comparison::Lt, &v[0], &v[1], &v[2], &v[3]),
        operation::FLOAT_LE => float::compare(float::Comparison::Le, &v[0], &v[1], &v[2], &v[3]),
        operation::FLOAT_EQ => float::compare(float::Comparison::Eq, &v[0], &v[1], &v[2], &v[3]),
        operation::FLOAT_IS_NAN => V::Bool(float::is_nan(&v[0], &v[1], &v[2])),
        operation::FLOAT_NEGATIVE => V::Bool(float::negative(&v[0], &v[1], &v[2])),
        operation::FLOAT_KEY => float::key(&v[0], &v[1], &v[2]),
        _ => trap(),
    })
}

// ---- FIPS 180-4 (August 2015): SHA-256 (6.2) and SHA-512 (6.4), the message padded as 5.1.1 and 5.1.2 say.

const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const K512: [u64; 80] = [
    0x428a2f98d728ae22, 0x7137449123ef65cd, 0xb5c0fbcfec4d3b2f, 0xe9b5dba58189dbbc, 0x3956c25bf348b538,
    0x59f111f1b605d019, 0x923f82a4af194f9b, 0xab1c5ed5da6d8118, 0xd807aa98a3030242, 0x12835b0145706fbe,
    0x243185be4ee4b28c, 0x550c7dc3d5ffb4e2, 0x72be5d74f27b896f, 0x80deb1fe3b1696b1, 0x9bdc06a725c71235,
    0xc19bf174cf692694, 0xe49b69c19ef14ad2, 0xefbe4786384f25e3, 0x0fc19dc68b8cd5b5, 0x240ca1cc77ac9c65,
    0x2de92c6f592b0275, 0x4a7484aa6ea6e483, 0x5cb0a9dcbd41fbd4, 0x76f988da831153b5, 0x983e5152ee66dfab,
    0xa831c66d2db43210, 0xb00327c898fb213f, 0xbf597fc7beef0ee4, 0xc6e00bf33da88fc2, 0xd5a79147930aa725,
    0x06ca6351e003826f, 0x142929670a0e6e70, 0x27b70a8546d22ffc, 0x2e1b21385c26c926, 0x4d2c6dfc5ac42aed,
    0x53380d139d95b3df, 0x650a73548baf63de, 0x766a0abb3c77b2a8, 0x81c2c92e47edaee6, 0x92722c851482353b,
    0xa2bfe8a14cf10364, 0xa81a664bbc423001, 0xc24b8b70d0f89791, 0xc76c51a30654be30, 0xd192e819d6ef5218,
    0xd69906245565a910, 0xf40e35855771202a, 0x106aa07032bbd1b8, 0x19a4c116b8d2d0c8, 0x1e376c085141ab53,
    0x2748774cdf8eeb99, 0x34b0bcb5e19b48a8, 0x391c0cb3c5c95a63, 0x4ed8aa4ae3418acb, 0x5b9cca4f7763e373,
    0x682e6ff3d6b2b8a3, 0x748f82ee5defb2fc, 0x78a5636f43172f60, 0x84c87814a1f0ab72, 0x8cc702081a6439ec,
    0x90befffa23631e28, 0xa4506cebde82bde9, 0xbef9a3f7b2c67915, 0xc67178f2e372532b, 0xca273eceea26619c,
    0xd186b8c721c0c207, 0xeada7dd6cde0eb1e, 0xf57d4f7fee6ed178, 0x06f067aa72176fba, 0x0a637dc5a2c898a6,
    0x113f9804bef90dae, 0x1b710b35131c471b, 0x28db77f523047d84, 0x32caab7b40c72493, 0x3c9ebe0a15c9bebc,
    0x431d67c49c100d4c, 0x4cc5d4becb3e42b6, 0x597f299cfc657e2a, 0x5fcb6fab3ad6faec, 0x6c44198c4a475817,
];

/// SHA-256's block (512 bits) and the length field that ends its padding (64 bits), in bytes (5.1.1, 6.2).
const SHA256_BLOCK: usize = 64;
const SHA256_LENGTH_FIELD: usize = 8;
/// SHA-512's block (1024 bits) and the length field that ends its padding (128 bits), in bytes (5.1.2, 6.4).
const SHA512_BLOCK: usize = 128;
const SHA512_LENGTH_FIELD: usize = 16;
/// The bit that begins the padding, at the top of its byte.
const PAD_BIT: u8 = 1 << (u8::BITS - 1);

/// The message padded to whole blocks of `block` bytes: one 1 bit, zeros, then the length in bits, big-endian, in
/// the last `tail` bytes.
fn padded(message: &[u8], block: usize, tail: usize) -> Vec<u8> {
    let mut out = message.to_vec();
    out.push(PAD_BIT);
    while out.len() % block != block - tail {
        out.push(0);
    }
    // The length in bits, as wide as an address's bytes times eight can be: the field's high bytes stay zero.
    let bits = (message.len() as u128) * u8::BITS as u128;
    let width = core::mem::size_of::<u128>();
    for i in (0..tail).rev() {
        out.push(if i < width { (bits >> (u8::BITS as usize * i)) as u8 } else { 0 });
    }
    out
}

/// FIPS 180-4 5.3.3: SHA-256's initial hash value, eight words, which are also its digest's words.
const H256: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

/// How many bytes a SHA-256 digest takes: its words, each as wide as a `u32`.
pub const SHA256_BYTES: usize = H256.len() * core::mem::size_of::<u32>();

fn sha256(message: &[u8]) -> [u8; SHA256_BYTES] {
    let mut h = H256;
    let m = padded(message, SHA256_BLOCK, SHA256_LENGTH_FIELD);
    let mut w = [0u32; K256.len()];
    for chunk in m.chunks(SHA256_BLOCK) {
        for t in 0..SHA256_BLOCK / core::mem::size_of::<u32>() {
            w[t] = u32::from_be_bytes([chunk[4 * t], chunk[4 * t + 1], chunk[4 * t + 2], chunk[4 * t + 3]]);
        }
        for t in 16..K256.len() {
            let s0 = w[t - 15].rotate_right(7) ^ w[t - 15].rotate_right(18) ^ (w[t - 15] >> 3);
            let s1 = w[t - 2].rotate_right(17) ^ w[t - 2].rotate_right(19) ^ (w[t - 2] >> 10);
            w[t] = s1.wrapping_add(w[t - 7]).wrapping_add(s0).wrapping_add(w[t - 16]);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for t in 0..K256.len() {
            let t1 = hh
                .wrapping_add(e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25))
                .wrapping_add((e & f) ^ (!e & g))
                .wrapping_add(K256[t])
                .wrapping_add(w[t]);
            let t2 = (a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22)).wrapping_add((a & b) ^ (a & c) ^ (b & c));
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (x, y) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *x = x.wrapping_add(y);
        }
    }
    let mut out = [0u8; SHA256_BYTES];
    for (word, x) in out.chunks_exact_mut(core::mem::size_of::<u32>()).zip(h.iter()) {
        word.copy_from_slice(&x.to_be_bytes());
    }
    out
}

/// FIPS 180-4 5.3.5: SHA-512's initial hash value, eight words, which are also its digest's words.
const H512: [u64; 8] = [
    0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
    0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179,
];

/// How many bytes a SHA-512 digest takes: its words, each as wide as a `u64`.
const SHA512_BYTES: usize = H512.len() * core::mem::size_of::<u64>();

fn sha512(message: &[u8]) -> [u8; SHA512_BYTES] {
    let mut h = H512;
    let m = padded(message, SHA512_BLOCK, SHA512_LENGTH_FIELD);
    let mut w = [0u64; K512.len()];
    for chunk in m.chunks(SHA512_BLOCK) {
        for t in 0..SHA512_BLOCK / core::mem::size_of::<u64>() {
            let mut b = [0u8; 8];
            b.copy_from_slice(&chunk[8 * t..8 * t + 8]);
            w[t] = u64::from_be_bytes(b);
        }
        for t in 16..K512.len() {
            let s0 = w[t - 15].rotate_right(1) ^ w[t - 15].rotate_right(8) ^ (w[t - 15] >> 7);
            let s1 = w[t - 2].rotate_right(19) ^ w[t - 2].rotate_right(61) ^ (w[t - 2] >> 6);
            w[t] = s1.wrapping_add(w[t - 7]).wrapping_add(s0).wrapping_add(w[t - 16]);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for t in 0..K512.len() {
            let t1 = hh
                .wrapping_add(e.rotate_right(14) ^ e.rotate_right(18) ^ e.rotate_right(41))
                .wrapping_add((e & f) ^ (!e & g))
                .wrapping_add(K512[t])
                .wrapping_add(w[t]);
            let t2 = (a.rotate_right(28) ^ a.rotate_right(34) ^ a.rotate_right(39)).wrapping_add((a & b) ^ (a & c) ^ (b & c));
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (x, y) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *x = x.wrapping_add(y);
        }
    }
    let mut out = [0u8; SHA512_BYTES];
    for (word, x) in out.chunks_exact_mut(core::mem::size_of::<u64>()).zip(h.iter()) {
        word.copy_from_slice(&x.to_be_bytes());
    }
    out
}

/// The field numbered `name` of the record `v`.
fn field(v: &V, name: u32) -> Result<V, Wanted> {
    match v {
        V::Rec(fields) => match fields.iter().find(|f| f.0 == name) {
            Some(f) => Ok(f.1.clone()),
            None => trap(),
        },
        V::Lazy(lazy) => field(supplied(lazy)?, name),
        _ => trap(),
    }
}

/// The value of a strict node whose parts are `values` from `from` on, which it takes off; or, with nothing taken
/// off, the value held elsewhere it looks into first.
fn finish(n: &Node, values: &mut Vec<V>, from: usize) -> Result<V, Wanted> {
    match n.kind {
        CONSTRUCTOR => return Ok(V::Ctor(n.x, Items::of(values.drain(from..).collect()))),
        RECORD => return Ok(V::Rec(Fields::of(values.drain(from..).enumerate().map(|(i, value)| (aux(n.x + (field::WORDS * i + field::NAME) as u32), value)).collect()))),
        _ => {}
    }
    let value = operate(n, &values[from..])?;
    values.truncate(from);
    Ok(value)
}

/// The part `part` of a primitive node's x (format.json `program.primitive`): its x is cut into `primitive::PARTS`
/// equal shares of its bits, the first the least significant.
fn share(x: u32, part: u32) -> u32 {
    let bits = u32::BITS / primitive::PARTS;
    (x >> (bits * part)) & (u32::MAX >> (u32::BITS - bits))
}

/// The value of a strict node that neither builds a constructor nor a record, from its parts.
fn operate(n: &Node, v: &[V]) -> Result<V, Wanted> {
    Ok(match n.kind {
        PROJECT => field(&v[0], n.x)?,
        FIRST | SECOND => match look(&v[0])? {
            V::Ctor(PROD_MK, items) => items[(n.kind - FIRST) as usize].clone(),
            _ => trap(),
        },
        NOT => V::Bool(!truth(&v[0])),
        ADD => plus(&v[0], &v[1]),
        BEQ => V::Bool(equal(&v[0], &v[1])?),
        BLE => V::Bool(order(&v[0], &v[1]) != Ordering::Greater),
        BLT => V::Bool(order(&v[0], &v[1]) == Ordering::Less),
        PRIMITIVE => primitive(share(n.x, primitive::OPERATION), share(n.x, primitive::RESULT), v)?,
        _ => trap(),
    })
}

/// The branch of a match that takes `value`: its body, with its binders set in `here`, the slots of the call it is
/// in. A constructor's items move into their binders when nothing else holds them. A lazy value is matched as the
/// value supplied for it; one not supplied yet is given back, with nothing set, with what the match waits for.
fn branch(n: &Node, value: V, here: &mut [V]) -> Result<u32, (Wanted, V)> {
    for i in 0..n.z {
        let at = n.y + branch::WORDS as u32 * i;
        let part = |p: usize| aux(at + p as u32);
        let (tag, body, binders, slots) = (part(branch::TAG), part(branch::BODY), part(branch::BINDERS), part(branch::SLOTS));
        let taken = match &value {
            V::Num(k) => (tag == NAT_ZERO && *k == 0) || (tag == NAT_SUCC && *k > 0),
            V::Big(k) => tag == NAT_SUCC && !k.neg,
            V::Bool(b) => tag == if *b { BOOL_TRUE } else { BOOL_FALSE },
            V::Ctor(t, _) => *t == tag,
            V::Lazy(lazy) => {
                return match supplied(lazy) {
                    Ok(supplied) => branch(n, supplied.clone(), here),
                    Err(wanted) => Err((wanted, value)),
                }
            }
            _ => false,
        };
        if !taken {
            continue;
        }
        let mut into = |b: usize, item: V| here[aux(slots + b as u32) as usize] = item;
        match value {
            _ if binders == 0 => {}
            // Nat.succ binds the predecessor, which `minus` puts back in its narrowest form.
            V::Num(k) if binders == 1 => into(0, V::Num(k - 1)),
            V::Big(_) if binders == 1 => into(0, minus(&value, &V::Num(1))),
            V::Ctor(_, mut items) if binders as usize <= items.len() => match Rc::get_mut(&mut items) {
                Some(owned) => (0..binders as usize).for_each(|b| into(b, owned.take(b))),
                None => items.iter().take(binders as usize).enumerate().for_each(|(b, item)| into(b, item.clone())),
            },
            _ => trap(),
        }
        return Ok(body);
    }
    trap()
}

/// What is left to do once a node has its value. A frame reads and writes the slots of the call it belongs to, which
/// begin at the machine's current base: every frame above a call's `Return` is that call's.
enum Frame {
    /// A strict node part-way through its parts, whose values so far lie on the value stack from `from` on.
    Parts { index: u32, from: u32 },
    /// A node that decides what runs after its first part.
    After { index: u32 },
    /// A definition with no parameters, whose value is kept (`Kept`) when its body returns it.
    Keep { function: u32 },
    /// A call's return to its caller, whose slots begin at `base`; the callee's, above them, are dropped.
    Return { base: u32 },
}

/// The value of node `index` when it is a leaf, which needs no frame: a variable of `here`, the slots of the call it
/// is in, a field of one (read in place, with no copy of the record), or a constant. A field of a value held
/// elsewhere and not supplied yet is not a leaf: the machine evaluates it as a node, and stops there.
fn leaf(index: u32, here: &mut [V]) -> Option<V> {
    let n = node(index);
    let value = match n.kind {
        VAR => read(&n, here),
        NUM | BYTES | STRING => constant(index, &n),
        BOOL => V::Bool(n.x != 0),
        UNIT => V::Unit,
        PROJECT => field_of_variable(&n, here)?.ok()?,
        _ => return None,
    };
    #[cfg(feature = "profile")]
    profile::count(index);
    Some(value)
}

/// The value of the VAR node `n`, a slot of `here`: moved out, leaving unit, when it is the slot's last read.
fn read(n: &Node, here: &mut [V]) -> V {
    let slot = &mut here[n.x as usize];
    if n.y == read::LAST { core::mem::replace(slot, V::Unit) } else { slot.clone() }
}

/// The value of the PROJECT node `n` when it reads a field of a variable of `here`, in place; none for a field of
/// any other part.
fn field_of_variable(n: &Node, here: &[V]) -> Option<Result<V, Wanted>> {
    let record = node(n.y);
    if record.kind != VAR {
        return None;
    }
    #[cfg(feature = "profile")]
    profile::count(n.y);
    Some(field(&here[record.x as usize], n.x))
}

/// What runs after a deciding node's first part: the node to evaluate next, or the node's value; or, for a match on
/// a value held elsewhere and not supplied yet, that value, given back, and what the match waits for.
enum Next {
    Eval(u32),
    Done(V),
    Wait(Wanted, V),
}

/// The deciding node `n` (IF, LET, MATCH, AND, OR) once its first part is `value`, in `here`.
fn decide(n: &Node, value: V, here: &mut [V]) -> Next {
    match n.kind {
        AND if !truth(&value) => Next::Done(value),
        AND => Next::Eval(n.y),
        OR if truth(&value) => Next::Done(value),
        OR => Next::Eval(n.y),
        IF => Next::Eval(if truth(&value) { n.y } else { n.z }),
        LET => {
            here[n.x as usize] = value;
            Next::Eval(n.z)
        }
        _ => match branch(n, value, here) {
            Ok(body) => Next::Eval(body),
            Err((wanted, value)) => Next::Wait(wanted, value),
        },
    }
}

/// The parts `parts` from `done` on that are leaves, pushed on `values`: how many parts are then done. Inlined into
/// the machine's loop, where it runs for every strict node, as it was before a part could be an operand of its node.
#[inline(always)]
fn leaves(parts: &Parts, mut done: u32, here: &mut [V], values: &mut Vec<V>) -> u32 {
    while done < parts.count {
        match leaf(parts.at(done), here) {
            Some(v) => values.push(v),
            None => break,
        }
        done += 1;
    }
    done
}

/// A machine between runs: one about to enter its first call, or one stopped before a step it cannot take yet, with
/// nothing of that step done: a call of a function whose code is not linked yet, or a look into a value held
/// elsewhere that the host has not supplied yet. It holds `run`'s stacks and the step it takes next (`Resume`), which
/// is all it needs to go on.
struct Machine {
    /// What is left to do once each node in progress has its value (`Frame`).
    stack: Vec<Frame>,
    /// The slots of every call in progress, each call's from its base on.
    slots: Vec<V>,
    /// The values of the parts strict nodes have evaluated.
    values: Vec<V>,
    /// Where the slots of the call in progress begin.
    base: usize,
    /// The step it takes next.
    next: Resume,
}

/// The step a machine takes when it runs again.
enum Resume {
    /// Enter function `f` on the arguments on `values` from `from` on: the node it evaluates next is the callee's
    /// body, which it reads then.
    Enter(u32, usize),
    /// Finish the strict node `index`, whose parts lie on `values` from `from` on (`finish`).
    Finish(u32, u32),
    /// Give `value`, the value of the node just evaluated, to the frame on top of the stack (a match waiting on it,
    /// `Frame::After`), or end the run with it when there is none.
    Give(V),
}

impl Machine {
    /// A machine that calls `f` on `args` first.
    fn calling(f: u32, args: Vec<V>) -> Machine {
        Machine { stack: Vec::new(), slots: Vec::new(), values: args, base: 0, next: Resume::Enter(f, 0) }
    }
}

/// What a stopped machine waits for: the code of a function, or the value of a κ.
enum Missing {
    Code(u32),
    Value(Wanted),
}

/// What a run comes to: the value of the machine's first call, or the machine, stopped for what it is missing.
enum Ran {
    Done(V),
    Stopped(Machine, Missing),
}

/// A machine stopped for what is `missing`: out of line, so the loop's steps carry none of it.
#[cold]
#[inline(never)]
fn stopped(machine: Machine, missing: Missing) -> Ran {
    Ran::Stopped(machine, missing)
}

/// The machine: a loop over an explicit stack, as the reference evaluator's is, so a model's recursion depth is
/// bounded by memory and not by the host's call stack. The values of the parts a strict node has evaluated lie on
/// one value stack, so a node takes no allocation of its own for them, and a part that is a leaf (`leaf`) is
/// evaluated where it stands, with no frame. The slots of every call in progress lie on one slot stack, each call's
/// from its base on (`enter`), so a frame holds no scope of its own. The loop works on its own locals, taken out of
/// `machine` and put back in it only when it stops, so a step costs what it would with no machine to stop.
fn run(machine: Machine) -> Ran {
    let Machine { mut stack, mut slots, mut values, mut base, next } = machine;
    // Stop, to take the step `$next` when the machine is resumed, for what is `$missing`.
    macro_rules! stop {
        ($next:expr, $missing:expr) => {
            return stopped(Machine { stack, slots, values, base, next: $next }, $missing)
        };
    }
    // Enter function `$f` on the arguments on `values` from `$from` on, giving its body; or stop before it, with
    // nothing changed, when its code is not linked yet, to enter it when the machine is resumed.
    macro_rules! enter_or_stop {
        ($f:expr, $from:expr) => {{
            let (f, from) = ($f, $from);
            match enter(f, &mut values, from, &mut slots, &mut base, &mut stack) {
                Some(body) => body,
                None => stop!(Resume::Enter(f, from), Missing::Code(f)),
            }
        }};
    }
    // Finish the strict node `$at`, `$n`, whose parts lie on `values` from `$from` on, giving its value; or stop
    // before it, with nothing changed, when it looks into a value not supplied yet, to finish it when resumed.
    macro_rules! finish_or_stop {
        ($at:expr, $n:expr, $from:expr) => {{
            let (at, from) = ($at, $from);
            match finish($n, &mut values, from as usize) {
                Ok(value) => value,
                Err(wanted) => stop!(Resume::Finish(at, from), Missing::Value(wanted)),
            }
        }};
    }
    let (mut index, mut value, mut down) = match next {
        Resume::Enter(f, from) => (enter_or_stop!(f, from), V::Unit, true),
        Resume::Finish(at, from) => (at, finish_or_stop!(at, &node(at), from), false),
        Resume::Give(value) => (0, value, false),
    };
    loop {
        // A strict node whose parts are all on the value stack, from `from` on: its index, the node and `from`.
        let mut complete: Option<(u32, Node, u32)> = None;
        if down {
            down = false;
            #[cfg(feature = "profile")]
            profile::count(index);
            let n = node(index);
            match n.kind {
                VAR => value = read(&n, &mut slots[base..]),
                // A constant: a NUM node holds its magnitude's bytes, least significant first, and its sign.
                NUM | BYTES | STRING => value = constant(index, &n),
                BOOL => value = V::Bool(n.x != 0),
                UNIT => value = V::Unit,
                IF | LET | MATCH | AND | OR => {
                    let first = if n.kind == LET { n.y } else { n.x };
                    match leaf(first, &mut slots[base..]) {
                        Some(v) => match decide(&n, v, &mut slots[base..]) {
                            Next::Eval(next) => {
                                index = next;
                                down = true;
                            }
                            Next::Done(v) => value = v,
                            Next::Wait(wanted, v) => {
                                stack.push(Frame::After { index });
                                stop!(Resume::Give(v), Missing::Value(wanted));
                            }
                        },
                        None => {
                            stack.push(Frame::After { index });
                            index = first;
                            down = true;
                        }
                    }
                }
                // A field of a variable's record is read in place, with no frame and no copy of the record. A record
                // held elsewhere and not supplied yet is the node's one part, on the value stack, until it is.
                PROJECT if node(n.y).kind == VAR => match field_of_variable(&n, &slots[base..]) {
                    Some(Ok(v)) => value = v,
                    Some(Err(wanted)) => {
                        let from = values.len() as u32;
                        values.push(slots[base + node(n.y).x as usize].clone());
                        stop!(Resume::Finish(index, from), Missing::Value(wanted));
                    }
                    None => trap(),
                },
                _ => {
                    let parts = Parts::of(&n);
                    let from = values.len() as u32;
                    let done = leaves(&parts, 0, &mut slots[base..], &mut values);
                    if done < parts.count {
                        stack.push(Frame::Parts { index, from });
                        index = parts.at(done);
                        down = true;
                    } else if parts.count == 0 && n.kind == CALL {
                        match &kept().results[n.x as usize] {
                            Some(v) => value = v.clone(),
                            None => {
                                stack.push(Frame::Keep { function: n.x });
                                index = enter_or_stop!(n.x, from as usize);
                                down = true;
                            }
                        }
                    } else {
                        complete = Some((index, n, from));
                    }
                }
            }
        } else {
            let frame = match stack.pop() {
                Some(frame) => frame,
                None => return Ran::Done(value),
            };
            match frame {
                Frame::Parts { index: at, from } => {
                    let n = node(at);
                    values.push(core::mem::replace(&mut value, V::Unit));
                    let parts = Parts::of(&n);
                    let done = leaves(&parts, values.len() as u32 - from, &mut slots[base..], &mut values);
                    if done < parts.count {
                        index = parts.at(done);
                        stack.push(Frame::Parts { index: at, from });
                        down = true;
                    } else {
                        complete = Some((at, n, from));
                    }
                }
                Frame::Keep { function } => kept().results[function as usize] = Some(value.clone()),
                Frame::Return { base: caller } => {
                    slots.truncate(base);
                    base = caller as usize;
                }
                Frame::After { index: at } => {
                    let n = node(at);
                    match decide(&n, core::mem::replace(&mut value, V::Unit), &mut slots[base..]) {
                        Next::Eval(next) => {
                            index = next;
                            down = true;
                        }
                        Next::Done(v) => value = v,
                        Next::Wait(wanted, v) => {
                            stack.push(Frame::After { index: at });
                            stop!(Resume::Give(v), Missing::Value(wanted));
                        }
                    }
                }
            }
        }
        if let Some((at, n, from)) = complete {
            if n.kind == CALL {
                // A call runs the definition's body on its own slots.
                index = enter_or_stop!(n.x, from as usize);
                down = true;
            } else {
                value = finish_or_stop!(at, &n, from);
            }
        }
    }
}

/// Reserve `length` bytes for a request and return their offset.
#[no_mangle]
pub extern "C" fn holo_alloc(length: u32) -> u32 {
    bump(length as usize, 1) as u32
}

/// Check that the program is one this guest runs, and copy its code into the tables the first time.
fn program() {
    if word(header::MAGIC) != MAGIC {
        trap();
    }
    // SAFETY: a guest is single-threaded.
    unsafe {
        if !LOADED {
            LOADED = true;
            load();
        }
    }
}

/// The bytes the host wrote at `offset`, which `holo_alloc` or `holo_restore` gave it.
fn written(offset: u32, length: u32) -> Vec<u8> {
    // SAFETY: the host wrote `length` bytes at the offset this guest gave it.
    unsafe { core::slice::from_raw_parts(offset as usize as *const u8, length as usize) }.to_vec()
}

/// Start a machine on function `f` and `args`, which must be as many as its parameters, and run it.
fn start(f: u32, args: Vec<V>) -> Ran {
    if args.len() != code().functions[f as usize].parameters as usize {
        trap();
    }
    run(Machine::calling(f, args))
}

/// Bytes handed to the host: they stay where they are, and their place is `offset << 32 | length`, two wasm32
/// addresses in one u64 (the `hologram:guest/core-wasm` ABI).
fn hand(bytes: Vec<u8>) -> u64 {
    let at = place(&bytes);
    core::mem::forget(bytes);
    at
}

/// The place of `bytes` in this guest's memory, as `hand` gives it.
fn place(bytes: &[u8]) -> u64 {
    ((bytes.as_ptr() as u32 as u64) << u32::BITS) | bytes.len() as u32 as u64
}

// ---- Code and values on demand: a run stops at a call of a function whose code is not linked yet, or before it
// looks into a value held elsewhere that is not supplied yet, and the host links the code or supplies the value and
// resumes the run (`holo_wants`, `holo_link`, `holo_needs`, `holo_supply`, `holo_resume`).

/// What the export that started a run does with the value of the run's first call once it has it: `holo_run`
/// answers with it; `holo_step` holds it as the session's initial state and then runs the step on it and the
/// request it was given, or holds the step's next state and answers with its response; `holo_state` holds it as the
/// session's initial state and hands it to the host as bytes.
enum Then {
    Respond,
    Initial(Vec<u8>),
    Step,
    State,
}

/// The run that stopped, what it waits for, and what is to be done with its value, until `holo_resume` takes it.
static mut STOPPED: Option<(Machine, Missing, Then)> = None;

/// What `holo_run`, `holo_step`, `holo_state` and `holo_resume` return when the run stops: no place, as
/// `holo_wants` or `holo_needs` then says.
const STOPPED_RUN: u64 = 0;

/// What the stopped run waits for, if a run is stopped.
fn missing() -> Option<&'static Missing> {
    // SAFETY: a guest is single-threaded, and `STOPPED` changes only in `settle` and `holo_resume`.
    unsafe { (*core::ptr::addr_of!(STOPPED)).as_ref().map(|(_, missing, _)| missing) }
}

/// Go on with the run `ran` of an export: when it has its value, do with it what `then` says and return what the
/// export returns; when it stopped, keep it to resume and return `STOPPED_RUN`. A value that is held elsewhere and
/// not supplied yet is waited for as a stopped run's.
fn settle(ran: Ran, then: Then) -> u64 {
    let value = match ran {
        Ran::Done(V::Lazy(lazy)) => match supplied(&lazy) {
            Ok(value) => value.clone(),
            Err(wanted) => {
                let giving = Machine { stack: Vec::new(), slots: Vec::new(), values: Vec::new(), base: 0, next: Resume::Give(V::Lazy(lazy)) };
                return settle(Ran::Stopped(giving, Missing::Value(wanted)), then);
            }
        },
        Ran::Done(value) => value,
        Ran::Stopped(machine, missing) => {
            // SAFETY: a guest is single-threaded.
            unsafe { STOPPED = Some((machine, missing, then)) };
            return STOPPED_RUN;
        }
    };
    match then {
        Then::Respond => respond(value),
        Then::Initial(request) => {
            hold(value.clone());
            settle(stepped(value, request), Then::Step)
        }
        Then::Step => answer(value),
        Then::State => {
            hold(value.clone());
            written_state(&value)
        }
    }
}

/// Refuse to start a run while another is stopped: the host links or supplies what it waits for and resumes it first.
fn idle() {
    if missing().is_some() {
        trap();
    }
}

/// The function a stopped run waits for, as its index plus one; 0 when no run is stopped for code, and when the last
/// call of `holo_run`, `holo_step`, `holo_state` or `holo_resume` returned the run's result.
#[no_mangle]
pub extern "C" fn holo_wants() -> u32 {
    match missing() {
        Some(Missing::Code(f)) => f + 1,
        _ => 0,
    }
}

/// The κ of the value a stopped run waits for: `offset << 32 | length` of its raw digest (format.json
/// `skeleton.bytes` of them) in this guest's memory; 0 when no run is stopped for a value. At most one of
/// `holo_wants` and `holo_needs` is not 0.
#[no_mangle]
pub extern "C" fn holo_needs() -> u64 {
    match missing() {
        Some(Missing::Value(Wanted(lazy))) => place(&lazy.kappa),
        _ => 0,
    }
}

/// Supply the value a stopped run waits for (`holo_needs`): the fragment of `length` bytes the host wrote at `offset`
/// (which `holo_alloc` gave it), a state of this program (`state.rs`; one of another program is a trap) whose value,
/// a constructor, a record or a list, is the one the κ names. Every lazy value of that κ is that value from then on.
/// The host checks the fragment against its κ; `holo_resume` then goes on with the run. A trap when no run waits for
/// a value.
#[no_mangle]
pub extern "C" fn holo_supply(offset: u32, length: u32) {
    program();
    let lazy = match missing() {
        Some(Missing::Value(Wanted(lazy))) => lazy.clone(),
        _ => trap(),
    };
    let value = state::read(&written(offset, length), &program_digest());
    if !matches!(value, V::Ctor(..) | V::Rec(..)) || lazy.value.set(value).is_err() {
        trap();
    }
}

/// Apply the link patch of `length` bytes the host wrote at `offset` (which `holo_alloc` gave it): its functions'
/// code goes into the tables (`apply`), at any time, a run stopped or not.
#[no_mangle]
pub extern "C" fn holo_link(offset: u32, length: u32) {
    program();
    apply(&written(offset, length));
}

/// Resume the stopped run: returns what the call that started it (`holo_run`, `holo_step` or `holo_state`) would
/// have, or `STOPPED_RUN` again when it stops for more code or another value. A trap when no run is stopped.
#[no_mangle]
pub extern "C" fn holo_resume() -> u64 {
    // SAFETY: a guest is single-threaded.
    match unsafe { (*core::ptr::addr_of_mut!(STOPPED)).take() } {
        Some((machine, _, then)) => settle(run(machine), then),
        None => trap(),
    }
}

/// Run the request at `offset` (`hologram:guest/core-wasm@1`). Returns `offset << 32 | length` of the response, or
/// `STOPPED_RUN` when the run stops.
#[no_mangle]
pub extern "C" fn holo_run(offset: u32, length: u32) -> u64 {
    program();
    idle();
    settle(start(word(header::ENTRY), alloc::vec![V::Bytes(Rc::new(written(offset, length)))]), Then::Respond)
}

/// The entry's value, the response, handed to the host.
fn respond(value: V) -> u64 {
    match value {
        V::Bytes(ref bytes) => {
            #[cfg(feature = "profile")]
            let bytes = &Rc::new(profile::appended(bytes));
            hand((**bytes).clone())
        }
        _ => trap(),
    }
}

// ---- Sessions with a resident state that the host can name and restore (`hologram:guest/core-wasm@3`).

/// The session's state: a value, or the bytes `holo_restore` was given for it, read when a step first needs it.
enum Resident {
    Fresh,
    Restored(u32, u32),
    Held(V),
}

static mut RESIDENT: Resident = Resident::Fresh;

fn session_function(at: usize) -> u32 {
    match word(at) {
        0 => trap(),
        f => f - 1,
    }
}

/// The digest of the program a state belongs to: SHA-256 of the program's words and pool, as the linker placed them
/// (a program's link patches do not change it). Worked out once: every fragment a run is supplied is checked by it.
fn program_digest() -> [u8; SHA256_BYTES] {
    static mut DIGEST: Option<[u8; SHA256_BYTES]> = None;
    // SAFETY: a guest is single-threaded, and no reference to `DIGEST` outlives this call.
    let digest = unsafe { &mut *core::ptr::addr_of_mut!(DIGEST) };
    *digest.get_or_insert_with(|| state::program_digest(program_bytes()))
}

/// Hold `v` as the session's state.
fn hold(v: V) {
    // SAFETY: a guest is single-threaded.
    unsafe { RESIDENT = Resident::Held(v) };
}

/// The session's state when it has one: held, or restored from the bytes `holo_restore` was given; none while it is
/// fresh, before its initial state is worked out.
#[allow(static_mut_refs)]
fn settled() -> Option<V> {
    program();
    // SAFETY: a guest is single-threaded.
    let v = match unsafe { &RESIDENT } {
        Resident::Held(v) => return Some(v.clone()),
        Resident::Fresh => return None,
        Resident::Restored(offset, length) => state::read(&written(*offset, *length), &program_digest()),
    };
    hold(v.clone());
    Some(v)
}

/// A run of the session's step on the state `state` and the request `request`.
fn stepped(state: V, request: Vec<u8>) -> Ran {
    start(session_function(header::STEP), alloc::vec![state, V::Bytes(Rc::new(request))])
}

/// Run one step of the session on the request at `offset`: the step function takes the resident state (the initial
/// state, worked out first, when the session is fresh) and the request to the next state, which stays resident, and
/// one response. Returns `offset << 32 | length` of the responses frame: a big-endian u32 count, then each response as
/// a big-endian u32 length and its bytes; or `STOPPED_RUN` when the initial state or the step stops.
#[no_mangle]
pub extern "C" fn holo_step(offset: u32, length: u32) -> u64 {
    program();
    idle();
    let request = written(offset, length);
    match settled() {
        Some(state) => settle(stepped(state, request), Then::Step),
        None => settle(start(session_function(header::INITIAL), Vec::new()), Then::Initial(request)),
    }
}

/// The step's value, the next state and the response: the state is held, and the response handed to the host in a
/// responses frame of one.
fn answer(value: V) -> u64 {
    match value {
        V::Ctor(PROD_MK, ref parts) => {
            let answer = match &parts[1] {
                V::Bytes(b) => b.clone(),
                _ => trap(),
            };
            hold(parts[0].clone());
            #[cfg(feature = "profile")]
            let answer = Rc::new(profile::appended(&answer));
            let one = 1u32.to_be_bytes();
            let size = match u32::try_from(answer.len()) {
                Ok(n) => n.to_be_bytes(),
                Err(_) => trap(),
            };
            let mut frame = Vec::with_capacity(one.len() + size.len() + answer.len());
            frame.extend_from_slice(&one);
            frame.extend_from_slice(&size);
            frame.extend_from_slice(&answer);
            hand(frame)
        }
        _ => trap(),
    }
}

/// The resident state as bytes (`state.rs`). Returns `offset << 32 | length`; or `STOPPED_RUN` when a fresh
/// session's initial state, worked out first, stops for code, and `holo_resume` then returns the state's place.
#[no_mangle]
pub extern "C" fn holo_state() -> u64 {
    program();
    idle();
    match settled() {
        Some(state) => written_state(&state),
        None => settle(start(session_function(header::INITIAL), Vec::new()), Then::State),
    }
}

/// The state `state` as bytes (`state.rs`), handed to the host.
fn written_state(state: &V) -> u64 {
    hand(state::write(state, &program_digest()))
}

/// Reserve `length` bytes for a state the host restores; it is read when the session first needs it. Returns their
/// offset.
#[no_mangle]
pub extern "C" fn holo_restore(length: u32) -> u32 {
    let at = holo_alloc(length);
    // SAFETY: a guest is single-threaded.
    unsafe { RESIDENT = Resident::Restored(at, length) };
    at
}

/// A profiling build (`tools/guest.sh profile`, never pinned): it counts each node's evaluations and appends the
/// counts to the response, one little-endian u64 per node, then the answer's length as a u64. app/host/profile.mjs
/// splits them off and names them by function.
#[cfg(feature = "profile")]
mod profile {
    use alloc::vec::Vec;

    /// Each node's count, one for each node of the node table (`super::grown`).
    static mut STEPS: Vec<u64> = Vec::new();

    #[allow(static_mut_refs)]
    pub fn count(index: u32) {
        // SAFETY: a guest is single-threaded.
        unsafe { STEPS[index as usize] += 1 };
    }

    /// Count `count` nodes, the node table's size, which has just grown.
    #[allow(static_mut_refs)]
    pub fn grow(count: usize) {
        // SAFETY: a guest is single-threaded.
        unsafe { STEPS.resize(count, 0) };
    }

    #[allow(static_mut_refs)]
    pub fn appended(answer: &[u8]) -> Vec<u8> {
        let mut out = answer.to_vec();
        // SAFETY: a guest is single-threaded.
        for n in unsafe { STEPS.iter() } {
            out.extend_from_slice(&n.to_le_bytes());
        }
        out.extend_from_slice(&(answer.len() as u64).to_le_bytes());
        out
    }
}
