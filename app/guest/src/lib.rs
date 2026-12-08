//! uor-x's evaluator guest: one fixed Core-Wasm module (`hologram:guest/core-wasm@1`) that runs a κ-root's model.
//!
//! It is prism-code's evaluator guest (prism-code 0.11.14, `guest/evaluator`, which this file was copied from and
//! whose build reproduces prism-code's pinned κ) with one change: an integer is as wide as its value. prism-code's
//! guest holds 128 signed bits and traps past them; its reference evaluator (`model-eval.mjs`) holds any integer,
//! and so does this guest (`int.rs`). A program says so with its own magic, "UEV1", and spells a constant with as
//! many bytes as it needs (app/host/program.mjs writes it), so neither guest runs the other's programs.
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
mod state;

use alloc::rc::Rc;
use alloc::vec::Vec;
use core::alloc::{GlobalAlloc, Layout};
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

const MAGIC: u32 = 0x3256_4555; // "UEV2"
/// The program's words, as app/host/program.mjs writes them.
const WORD: usize = core::mem::size_of::<u32>();
/// A function's words: its parameters, its slots and its body node.
const FUNCTION_WORDS: usize = 3;
const F_SLOTS: usize = 1;
const F_BODY: usize = 2;
/// A node's words: its kind and three operands.
const NODE_WORDS: usize = 4;
/// A match branch's words: its tag, its body, its binder count and where its slots are listed.
const BRANCH_WORDS: usize = 4;
/// A record field's words: its field id and its value node.
const RECORD_PAIR_WORDS: usize = 2;
const H_FUNCTIONS: usize = 1;
const H_ENTRY: usize = 2;
const H_FUNCS: usize = 3;
const H_NODES: usize = 4;
const H_POOL: usize = 6;
const H_TOTAL: usize = 7;
/// A session's functions, each as its index plus one (zero when the program has none): the step, from a state and a
/// request to the next state and the answer, and the state a session starts in.
const H_STEP: usize = 8;
const H_INITIAL: usize = 9;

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
            next = base() + if word(0) == MAGIC { word(H_TOTAL) as usize } else { 0 };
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
}

const NONE: u32 = 0;
const SOME: u32 = 1;
const NIL: u32 = 2;
const CONS: u32 = 3;
const ZERO: u32 = 4;
const SUCC: u32 = 5;
const FALSE: u32 = 6;
const TRUE: u32 = 7;
const LT: u32 = 8;
const EQ: u32 = 9;
const GT: u32 = 10;
const PAIR: u32 = 11;

/// The constructor `tag` of `args`, a vector or an array, in one block.
fn ctor(tag: u32, args: impl Into<Rc<[V]>>) -> V {
    V::Ctor(tag, Items::of(args.into()))
}

/// Structural equality, with a worklist rather than recursion: a list a hundred thousand long is as deep.
fn equal(a: &V, b: &V) -> bool {
    match (a, b) {
        (V::Num(p), V::Num(q)) => return p == q,
        (V::Bool(p), V::Bool(q)) => return p == q,
        (V::Bytes(p), V::Bytes(q)) | (V::Str(p), V::Str(q)) => return p == q,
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
            _ => false,
        };
        if !same {
            return false;
        }
    }
    true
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
/// `exponent`, the value core's Float.floatPowBy and JavaScript's Number.powBy give, each squaring once per bit with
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
fn cells_get(cells: &V, index: &V) -> V {
    let mut here = cells.clone();
    let mut at = index.clone();
    loop {
        let fields = match &here {
            V::Ctor(_, fields) if fields.len() == CELL_FIELDS => fields.clone(),
            V::Ctor(_, fields) if fields.is_empty() => return option(None),
            _ => trap(),
        };
        let (side, next) = match branch_of(&at) {
            Branch::Here => return option(Some(fields[CELL_VALUE].clone())),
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
fn cells_set(cells: &V, index: &V, value: &V, node: u32) -> V {
    match cells {
        V::Ctor(tag, fields) if fields.len() == CELL_FIELDS => {
            match branch_of(index) {
                Branch::Here => ctor(*tag, [value.clone(), fields[CELL_LEFT].clone(), fields[CELL_RIGHT].clone()]),
                Branch::Odd(next) => ctor(*tag, [fields[CELL_VALUE].clone(), cells_set(&fields[CELL_LEFT], &next, value, node), fields[CELL_RIGHT].clone()]),
                Branch::Even(next) => ctor(*tag, [fields[CELL_VALUE].clone(), fields[CELL_LEFT].clone(), cells_set(&fields[CELL_RIGHT], &next, value, node)]),
            }
        }
        V::Ctor(_, fields) if fields.is_empty() => {
            if is_zero(index) { ctor(node, [value.clone(), cells.clone(), cells.clone()]) } else { cells.clone() }
        }
        _ => trap(),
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
    fn fields<'a>(&self, t: &'a V) -> Option<&'a V> {
        match t {
            V::Ctor(tag, parts) if *tag == self.tuple => parts.first(),
            _ => None,
        }
    }

    /// Js.Values field: the item at `at` of a node's fields, `Value.unit` when they are shorter.
    fn field(&self, fields: &V, at: usize) -> V {
        item(fields, at).unwrap_or_else(|| ctor(self.unit, []))
    }

    /// Js.Values btNode.
    fn node(&self, value: V, odd: V, even: V) -> V {
        ctor(self.tuple, [list(&[value, odd, even])])
    }
}

/// The item at `at` of a list, as `prim index` gives it.
fn item(list: &V, at: usize) -> Option<V> {
    match from(list, at) {
        Some(V::Ctor(CONS, parts)) => Some(parts[0].clone()),
        _ => None,
    }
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
fn bt_get(fuel: &V, t: &V, index: &V, shapes: &Shapes) -> V {
    let (mut fuel, mut t, mut index) = (fuel.clone(), t.clone(), index.clone());
    loop {
        fuel = match spend(&fuel) {
            Some(rest) => rest,
            None => return option(None),
        };
        let fields = match shapes.fields(&t) {
            Some(fields) => fields.clone(),
            None => return option(None),
        };
        // A missing subtree is `Value.unit`, a leaf, where the walk ends in none whatever fuel is left.
        let (at, next) = match branch_of(&index) {
            Branch::Here => return option(item(&fields, BT_VALUE)),
            Branch::Odd(next) => (BT_ODD, next),
            Branch::Even(next) => (BT_EVEN, next),
        };
        t = match item(&fields, at) {
            Some(subtree) => subtree,
            None => return option(None),
        };
        index = next;
    }
}

/// `bt_set` (uor-x's jet of Js.Values btSet): the tree `t` with `value` at `index`. A leaf at index 0 becomes a node
/// holding `value`; a leaf elsewhere, or the tree where the fuel runs out, is kept as it is, and every node on the way
/// to it is built again, as the model builds it.
fn bt_set(fuel: &V, t: &V, index: &V, value: &V, shapes: &Shapes) -> V {
    let (mut fuel, mut t, mut index) = (fuel.clone(), t.clone(), index.clone());
    // The nodes walked through, each its value, the subtree not taken, and whether the odd one was taken.
    let mut path: Vec<(V, V, bool)> = Vec::new();
    let mut built = loop {
        fuel = match spend(&fuel) {
            Some(rest) => rest,
            None => break t,
        };
        let fields = match shapes.fields(&t) {
            Some(fields) => fields.clone(),
            None if is_zero(&index) => break shapes.node(value.clone(), ctor(shapes.unit, []), ctor(shapes.unit, [])),
            None => break t,
        };
        let (here, odd, even) = (shapes.field(&fields, BT_VALUE), shapes.field(&fields, BT_ODD), shapes.field(&fields, BT_EVEN));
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
    built
}

/// `find_body` (uor-x's jet of core's Eval.findBody, app/host/program.mjs JETS): the first body of the list whose
/// `path` field, numbered `field` by the program, is `path`; none when no body has it.
fn find_body(bodies: &V, path: &V, field: u32) -> V {
    let mut rest = bodies.clone();
    loop {
        let next = match &rest {
            V::Ctor(CONS, parts) => {
                let found = match &parts[0] {
                    V::Rec(fields) => match fields.iter().find(|f| f.0 == field) {
                        Some(f) => equal(&f.1, path),
                        None => trap(),
                    },
                    _ => trap(),
                };
                if found {
                    return option(Some(parts[0].clone()));
                }
                parts[1].clone()
            }
            V::Ctor(NIL, _) => return option(None),
            _ => trap(),
        };
        rest = next;
    }
}

// ---- uor-x's jets of JavaScript's pure leaves (app/host/program.mjs JETS): Js.Number roundRatio, Js.Runtime
// keyMatches and Js.Values utf8Units. Each follows its definition term by term on the guest's integers,
// so it gives the model's value for every input. The constants each definition reads (Js.Constants) are not this
// file's: the program passes them after the call's own arguments (JETS `extra`), in the order the jet names them.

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
    let odd = equal(&over(&qq, &V::Num(2), true), &V::Num(1));
    if below(den, &twice) || (equal(&twice, den) && odd) { plus(&qq, &V::Num(1)) } else { qq }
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
    let carry = equal(&m0, &f.two_pow53);
    let m = if carry { f.two_pow52.clone() } else { m0 };
    let be = plus(&plus(&k, &one), &V::Num(if carry { 1 } else { 0 }));
    if at_most(&f.max_biased_exponent, &be) {
        return infinite;
    }
    plus(&plus(&sgn, &times(&be, &f.two_pow52)), &monus(&m, &f.two_pow52))
}

/// `key_matches` (uor-x's jet of Js.Runtime keyMatches): whether the values `vs` are, one by one, `Value.int`s whose
/// magnitudes are the codes of `key`, and as many. `int` is the tag of `Value.int`, whose magnitude is its third field.
fn key_matches(vs: &V, key: &V, int: u32) -> V {
    const MAGNITUDE: usize = 2;
    let (mut vs, mut key) = (vs.clone(), key.clone());
    loop {
        let (v, k) = match (&vs, &key) {
            (V::Ctor(NIL, _), V::Ctor(NIL, _)) => return V::Bool(true),
            (V::Ctor(CONS, v), V::Ctor(CONS, k)) => (v.clone(), k.clone()),
            (V::Ctor(NIL | CONS, _), V::Ctor(NIL | CONS, _)) => return V::Bool(false),
            _ => trap(),
        };
        match &v[0] {
            V::Ctor(tag, fields) if *tag == int && equal(&fields[MAGNITUDE], &k[0]) => {}
            _ => return V::Bool(false),
        }
        vs = v[1].clone();
        key = k[1].clone();
    }
}

/// The UTF-8 constants Js.Values utf8Units reads, in the order JETS `extra` passes them.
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
    fn of(constants: &[V]) -> Utf8 {
        Utf8 {
            ascii_limit: given(constants, 0),
            two_lead: given(constants, 1),
            three_lead: given(constants, 2),
            four_lead: given(constants, 3),
            two_bytes: given(constants, 4),
            three_bytes: given(constants, 5),
            four_bytes: given(constants, 6),
            supplementary: given(constants, 7),
            high_surrogate: given(constants, 8),
            low_surrogate: given(constants, 9),
            surrogate_span: given(constants, 10),
        }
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

// ---- The program's nodes: four words each, the kind and three operands.

const VAR: u32 = 0;
const NUM: u32 = 1;
const BYTES: u32 = 2;
const STR: u32 = 3;
const BOOL: u32 = 4;
const UNIT: u32 = 5;
const CTOR: u32 = 6;
const RECORD: u32 = 7;
const PROJECT: u32 = 8;
const CALL: u32 = 9;
const IF: u32 = 10;
const LET: u32 = 11;
const MATCH: u32 = 12;
const AND: u32 = 13;
const OR: u32 = 14;
const NOT: u32 = 15;
const ADD: u32 = 16;
const BEQ: u32 = 17;
const BLE: u32 = 18;
const BLT: u32 = 19;
const PRIM: u32 = 20;
const FIRST: u32 = 21;
const SECOND: u32 = 22;

/// A VAR node's y when it is the last read of its slot on every path from it (app/host/program.mjs markLastReads).
const LAST_READ: u32 = 1;

struct Node {
    kind: u32,
    x: u32,
    y: u32,
    z: u32,
}

/// Where a node's operands are among its words, after its kind.
const N_X: u32 = 1;
const N_Y: u32 = 2;
const N_Z: u32 = 3;

fn node(index: u32) -> Node {
    let at = word(H_NODES) as usize + NODE_WORDS * index as usize;
    Node { kind: word(at), x: word(at + N_X as usize), y: word(at + N_Y as usize), z: word(at + N_Z as usize) }
}

fn pool(offset: u32, length: u32) -> Vec<u8> {
    let start = base() + word(H_POOL) as usize + offset as usize;
    // SAFETY: the linker wrote `length` bytes of the pool at this offset.
    unsafe { core::slice::from_raw_parts(start as *const u8, length as usize) }.to_vec()
}

/// What a request has already worked out, kept for the rest of it: the value of each constant node (NUM, BYTES,
/// STR), built the first time it is reached, and the value of each definition with no parameters, evaluated the first
/// time it is called. The language is pure and total, so either is what every later evaluation would give.
struct Kept {
    constants: Vec<Option<V>>,
    results: Vec<Option<V>>,
}

static mut KEPT: Kept = Kept { constants: Vec::new(), results: Vec::new() };

#[allow(static_mut_refs)]
fn kept() -> &'static mut Kept {
    // SAFETY: a guest is single-threaded, and no caller holds the reference across another call.
    let k = unsafe { &mut KEPT };
    if k.constants.is_empty() {
        k.constants.resize(node_count(), None);
        k.results.resize(word(H_FUNCTIONS) as usize, None);
    }
    k
}

/// The number of nodes: they lie between the node table's first word and the pool's first byte, four words each.
fn node_count() -> usize {
    (word(H_POOL) as usize / WORD - word(H_NODES) as usize) / NODE_WORDS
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
/// own `Return`), is a tail call: the callee's slots take the caller's place, which are dropped. Returns the body.
fn enter(f: u32, values: &mut Vec<V>, from: usize, slots: &mut Vec<V>, base: &mut usize, stack: &mut Vec<Frame>) -> u32 {
    let at = word(H_FUNCS) as usize + FUNCTION_WORDS * f as usize;
    let count = word(at + F_SLOTS) as usize;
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
    word(at + F_BODY)
}

/// Where the parts a strict node evaluates, left to right, before it is finished lie: `count` program words from
/// `start`, `stride` apart, each a node. A node that holds its parts in its own operands names them from its own
/// words: x then y, or PROJECT's y.
struct Parts {
    start: u32,
    count: u32,
    stride: u32,
}

impl Parts {
    /// The parts of the strict node `n`, numbered `index`.
    fn of(n: &Node, index: u32) -> Parts {
        let own = (word(H_NODES) as usize + NODE_WORDS * index as usize) as u32;
        let (start, count, stride) = match n.kind {
            CTOR | CALL | PRIM => (n.y, n.z, 1),
            RECORD => (n.x + 1, n.y, RECORD_PAIR_WORDS as u32),
            PROJECT => (own + N_Y, 1, 1),
            NOT | FIRST | SECOND => (own + N_X, 1, 1),
            ADD | BEQ | BLE | BLT => (own + N_X, 2, 1),
            _ => trap(),
        };
        Parts { start, count, stride }
    }

    /// The node of part `at`.
    fn at(&self, at: u32) -> u32 {
        word((self.start + at * self.stride) as usize)
    }
}

// ---- Result types, as the program names them (prism-code's RESULT): Nat, Int, then the fixed widths.

const R_NAT: u32 = 0;
const R_UINT8: u32 = 2;
const R_UINT16: u32 = 3;
const R_UINT32: u32 = 4;
const R_UINT64: u32 = 5;
const R_INT8: u32 = 6;
const R_INT16: u32 = 7;
const R_INT32: u32 = 8;
const R_INT64: u32 = 9;

/// The bits of a fixed-width type and whether it is signed, from the Rust type of the same width; `None` for Nat
/// and Int.
fn fixed(kind: u32) -> Option<(u32, bool)> {
    match kind {
        R_UINT8 => Some((u8::BITS, false)),
        R_UINT16 => Some((u16::BITS, false)),
        R_UINT32 => Some((u32::BITS, false)),
        R_UINT64 => Some((u64::BITS, false)),
        R_INT8 => Some((i8::BITS, true)),
        R_INT16 => Some((i16::BITS, true)),
        R_INT32 => Some((i32::BITS, true)),
        R_INT64 => Some((i64::BITS, true)),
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
        Some(n) if n >= least && n <= greatest => ctor(SOME, [int(n)]),
        _ => ctor(NONE, []),
    }
}

/// Arithmetic at a result type: Nat and Int are exact, a fixed width wraps.
fn at(kind: u32, value: i128) -> V {
    int(if fixed(kind).is_some() { wrap(kind, value) } else { value })
}

fn items(v: &V) -> Vec<V> {
    let mut out = Vec::new();
    let mut cell = v.clone();
    loop {
        let next = match &cell {
            V::Ctor(CONS, parts) => {
                out.push(parts[0].clone());
                parts[1].clone()
            }
            V::Ctor(NIL, _) => return out,
            _ => trap(),
        };
        cell = next;
    }
}

/// The cells of a list from position `start` on, read in place: a list is walked only as far as it is read.
fn from(v: &V, start: usize) -> Option<&V> {
    let mut cell = v;
    for _ in 0..start {
        match cell {
            V::Ctor(CONS, parts) => cell = &parts[1],
            V::Ctor(NIL, _) => return None,
            _ => trap(),
        }
    }
    Some(cell)
}

/// The first `count` items of the list `v`, or none when it is shorter.
fn take(v: &V, count: usize) -> Option<Vec<V>> {
    let mut out = Vec::new();
    let mut cell = v;
    while out.len() < count {
        match cell {
            V::Ctor(CONS, parts) => {
                out.push(parts[0].clone());
                cell = &parts[1];
            }
            V::Ctor(NIL, _) => return None,
            _ => trap(),
        }
    }
    Some(out)
}

fn count(v: &V) -> usize {
    let mut n = 0;
    let mut cell = v;
    loop {
        match cell {
            V::Ctor(CONS, parts) => {
                n += 1;
                cell = &parts[1];
            }
            V::Ctor(NIL, _) => return n,
            _ => trap(),
        }
    }
}

/// `values` before the list `tail`, which is shared, not copied.
fn before(values: &[V], tail: V) -> V {
    let mut out = tail;
    for value in values.iter().rev() {
        out = ctor(CONS, [value.clone(), out]);
    }
    out
}

fn list(values: &[V]) -> V {
    before(values, ctor(NIL, []))
}

fn option(value: Option<V>) -> V {
    match value {
        Some(v) => ctor(SOME, [v]),
        None => ctor(NONE, []),
    }
}

/// RFC 3629: a byte that continues a UTF-8 sequence is 10xxxxxx.
const UTF8_TAIL_MASK: u8 = 0b1100_0000;
const UTF8_TAIL: u8 = 0b1000_0000;

// ---- Primitives, numbered as app/host/program.mjs numbers them: prism-code's GUEST_PRIMITIVES, then uor-x's own
// (OWN_PRIMITIVES) on from them.

const P_SUBTRACT: u32 = 0;
const P_MULTIPLY: u32 = 1;
const P_QUOTIENT: u32 = 2;
const P_REMAINDER: u32 = 3;
const P_TO_NAT: u32 = 4;
const P_TO_INT: u32 = 5;
const P_EQUAL: u32 = 6;
const P_APPEND: u32 = 7;
const P_LENGTH: u32 = 8;
const P_INDEX: u32 = 9;
const P_SLICE: u32 = 10;
const P_COMPARE_BYTES: u32 = 11;
const P_NEGATE: u32 = 12;
const P_CHECKED_ADD: u32 = 13;
const P_CHECKED_SUBTRACT: u32 = 14;
const P_CHECKED_MULTIPLY: u32 = 15;
const P_CHECKED_NEGATE: u32 = 16;
const P_CHECKED_QUOTIENT: u32 = 17;
const P_CHECKED_CONVERT: u32 = 18;
const P_BIT_AND: u32 = 19;
const P_BIT_OR: u32 = 20;
const P_BIT_XOR: u32 = 21;
const P_BIT_NOT: u32 = 22;
const P_SHIFT_LEFT: u32 = 23;
const P_SHIFT_RIGHT: u32 = 24;
const P_UTF8_ENCODE: u32 = 25;
const P_UTF8_DECODE: u32 = 26;
const P_SHA256: u32 = 27;
const P_SHA512: u32 = 28;
const P_POWER: u32 = 29;
const P_BITS: u32 = 30;
const P_CELLS_GET: u32 = 31;
const P_CELLS_SET: u32 = 32;
const P_BT_GET: u32 = 33;
const P_BT_SET: u32 = 34;
const P_FIND_BODY: u32 = 35;
const P_FLOAT_ADD: u32 = 36;
const P_FLOAT_SUB: u32 = 37;
const P_FLOAT_MUL: u32 = 38;
const P_FLOAT_DIV: u32 = 39;
const P_FLOAT_ROUND: u32 = 40;
const P_POW2: u32 = 41;
const P_FLOAT_SIGN: u32 = 42;
const P_FLOAT_EMAX: u32 = 43;
const P_FLOAT_INF: u32 = 44;
const P_FLOAT_MAG: u32 = 45;
const P_FLOAT_FIELD: u32 = 46;
const P_ROUND_RATIO: u32 = 47;
const P_UTF8_UNITS: u32 = 48;
const P_KEY_MATCHES: u32 = 49;

fn primitive(op: u32, kind: u32, v: &[V]) -> V {
    match op {
        // subtract: Nat stops at zero, Int does not, a fixed width wraps.
        P_SUBTRACT => {
            if fixed(kind).is_some() {
                at(kind, exact(num(&v[0]).checked_sub(num(&v[1]))))
            } else {
                let d = minus(&v[0], &v[1]);
                if kind == R_NAT && negative(&d) { V::Num(0) } else { d }
            }
        }
        // A fixed width wraps, so a product past 127 bits is still exact once reduced; Nat and Int are exact.
        P_MULTIPLY => {
            if fixed(kind).is_some() {
                int(wrap(kind, num(&v[0]).wrapping_mul(num(&v[1]))))
            } else {
                times(&v[0], &v[1])
            }
        }
        // quotient and remainder: a zero divisor answers the stated zero case; both round toward zero.
        P_QUOTIENT => if is_zero(&v[1]) { v[2].clone() } else { divide(&v[0], &v[1], false) },
        P_REMAINDER => if is_zero(&v[1]) { v[2].clone() } else { divide(&v[0], &v[1], true) },
        P_TO_NAT | P_TO_INT => v[0].clone(),
        P_EQUAL => V::Bool(equal(&v[0], &v[1])),
        P_APPEND => match &v[0] {
            V::Bytes(left) => {
                let mut out = (**left).clone();
                out.extend_from_slice(bytes(&v[1]));
                V::Bytes(Rc::new(out))
            }
            _ => before(&items(&v[0]), v[1].clone()),
        },
        P_LENGTH => int(match &v[0] {
            V::Bytes(b) => b.len() as i128,
            // String.length counts characters: every byte that does not continue one.
            V::Str(text) => text.iter().filter(|byte| (**byte & UTF8_TAIL_MASK) != UTF8_TAIL).count() as i128,
            _ => count(&v[0]) as i128,
        }),
        P_INDEX => {
            let i = small(&v[1]).unwrap_or(-1);
            match &v[0] {
                V::Bytes(b) => option(if i >= 0 && i < b.len() as i128 { Some(V::Num(i64::from(b[i as usize]))) } else { None }),
                _ => option(match usize::try_from(i).ok().and_then(|i| from(&v[0], i)) {
                    Some(V::Ctor(CONS, parts)) => Some(parts[0].clone()),
                    _ => None,
                }),
            }
        }
        P_SLICE => {
            let (start, count) = match (small(&v[1]), small(&v[2])) {
                (Some(s), Some(c)) => (s, c),
                _ => return option(None),
            };
            let end = match start.checked_add(count) {
                Some(end) => end,
                None => return option(None),
            };
            match &v[0] {
                V::Bytes(b) => option(match (size(start), size(count), size(end)) {
                    (Some(s), Some(_), Some(e)) if e <= b.len() => Some(V::Bytes(Rc::new(b[s..e].to_vec()))),
                    _ => None,
                }),
                _ => option(match (size(start), size(count)) {
                    (Some(s), Some(c)) => from(&v[0], s).and_then(|rest| take(rest, c)).map(|part| list(&part)),
                    _ => None,
                }),
            }
        }
        P_COMPARE_BYTES => ctor(
            match bytes(&v[0]).as_slice().cmp(bytes(&v[1]).as_slice()) {
                core::cmp::Ordering::Less => LT,
                core::cmp::Ordering::Equal => EQ,
                core::cmp::Ordering::Greater => GT,
            },
            [],
        ),
        P_NEGATE => if fixed(kind).is_some() { at(kind, exact(num(&v[0]).checked_neg())) } else { negated(&v[0]) },
        // Checked arithmetic: none outside the type.
        P_CHECKED_ADD => checked(kind, num(&v[0]).checked_add(num(&v[1]))),
        P_CHECKED_SUBTRACT => checked(kind, num(&v[0]).checked_sub(num(&v[1]))),
        P_CHECKED_MULTIPLY => checked(kind, num(&v[0]).checked_mul(num(&v[1]))),
        P_CHECKED_NEGATE => checked(kind, num(&v[0]).checked_neg()),
        P_CHECKED_QUOTIENT => checked(kind, if num(&v[1]) == 0 { None } else { num(&v[0]).checked_div(num(&v[1])) }),
        P_CHECKED_CONVERT => checked(kind, small(&v[0])),
        P_BIT_AND => int(wrap(kind, num(&v[0]) & num(&v[1]))),
        P_BIT_OR => int(wrap(kind, num(&v[0]) | num(&v[1]))),
        P_BIT_XOR => int(wrap(kind, num(&v[0]) ^ num(&v[1]))),
        P_BIT_NOT => int(wrap(kind, !num(&v[0]))),
        // A shift of the width or more is refused.
        P_SHIFT_LEFT | P_SHIFT_RIGHT => {
            let (bits, _) = match fixed(kind) {
                Some(shape) => shape,
                None => trap(),
            };
            let amount = num(&v[1]);
            option(if amount >= 0 && amount < bits as i128 {
                Some(int(wrap(kind, if op == P_SHIFT_LEFT { num(&v[0]) << amount as u32 } else { num(&v[0]) >> amount as u32 })))
            } else {
                None
            })
        }
        P_UTF8_ENCODE => match &v[0] {
            V::Str(text) => V::Bytes(text.clone()),
            _ => trap(),
        },
        P_UTF8_DECODE => {
            let b = bytes(&v[0]);
            option(if core::str::from_utf8(b).is_ok() { Some(V::Str(b.clone())) } else { None })
        }
        // FIPS 180-4 SHA-256 and SHA-512, the digest's bytes in the order the standard prints them.
        P_SHA256 => V::Bytes(Rc::new(sha256(bytes(&v[0])).to_vec())),
        P_SHA512 => V::Bytes(Rc::new(sha512(bytes(&v[0])).to_vec())),
        P_POWER => power(&v[0], &v[1], &v[2]),
        P_BITS => bits(&v[0], &v[1]),
        P_CELLS_GET => cells_get(&v[0], &v[1]),
        P_CELLS_SET => cells_set(&v[0], &v[1], &v[2], tag(&v[3])),
        P_BT_GET => bt_get(&v[0], &v[1], &v[2], &Shapes::of(&v[3..])),
        P_BT_SET => bt_set(&v[0], &v[1], &v[2], &v[3], &Shapes::of(&v[4..])),
        P_FIND_BODY => find_body(&v[0], &v[1], tag(&v[2])),
        P_FLOAT_ADD => float::arithmetic(float::Arithmetic::Add, v),
        P_FLOAT_SUB => float::arithmetic(float::Arithmetic::Sub, v),
        P_FLOAT_MUL => float::arithmetic(float::Arithmetic::Mul, v),
        P_FLOAT_DIV => float::arithmetic(float::Arithmetic::Div, v),
        P_FLOAT_ROUND => float::round(v),
        P_POW2 => float::pow2(&v[0]),
        P_FLOAT_SIGN => float::sign(&v[0], &v[1]),
        P_FLOAT_EMAX => float::emax(&v[0]),
        P_FLOAT_INF => float::inf(&v[0], &v[1]),
        P_FLOAT_MAG => float::mag(&v[0], &v[1], &v[2]),
        P_FLOAT_FIELD => float::field(&v[0], &v[1], &v[2]),
        P_ROUND_RATIO => round_ratio(&v[0], &v[1], &v[2], &Binary64::of(&v[3..])),
        P_UTF8_UNITS => utf8_units(&v[0], bytes(&v[1]), &v[2], &Utf8::of(&v[3..])),
        P_KEY_MATCHES => key_matches(&v[0], &v[1], tag(&given(v, 2))),
        _ => trap(),
    }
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
fn field(v: &V, name: u32) -> V {
    match v {
        V::Rec(fields) => match fields.iter().find(|f| f.0 == name) {
            Some(f) => f.1.clone(),
            None => trap(),
        },
        _ => trap(),
    }
}

/// The value of a strict node whose parts are `values` from `from` on, which it takes off.
fn finish(n: &Node, values: &mut Vec<V>, from: usize) -> V {
    match n.kind {
        CTOR => return V::Ctor(n.x, Items::of(values.drain(from..).collect())),
        RECORD => return V::Rec(Fields::of(values.drain(from..).enumerate().map(|(i, value)| (word(n.x as usize + RECORD_PAIR_WORDS * i), value)).collect())),
        _ => {}
    }
    let value = operate(n, &values[from..]);
    values.truncate(from);
    value
}

/// The value of a strict node that neither builds a constructor nor a record, from its parts.
fn operate(n: &Node, v: &[V]) -> V {
    match n.kind {
        PROJECT => field(&v[0], n.x),
        FIRST | SECOND => match &v[0] {
            V::Ctor(PAIR, items) => items[(n.kind - FIRST) as usize].clone(),
            _ => trap(),
        },
        NOT => V::Bool(!truth(&v[0])),
        ADD => plus(&v[0], &v[1]),
        BEQ => V::Bool(equal(&v[0], &v[1])),
        BLE => V::Bool(order(&v[0], &v[1]) != Ordering::Greater),
        BLT => V::Bool(order(&v[0], &v[1]) == Ordering::Less),
        PRIM => primitive(n.x & u16::MAX as u32, n.x >> u16::BITS, v),
        _ => trap(),
    }
}

/// The branch of a match that takes `value`: its body, with its binders set in `here`, the slots of the call it is
/// in. A constructor's items move into their binders when nothing else holds them.
fn branch(n: &Node, value: V, here: &mut [V]) -> u32 {
    for i in 0..n.z {
        let at = n.y as usize + BRANCH_WORDS * i as usize;
        let (tag, body, binders, slots) = (word(at), word(at + 1), word(at + 2), word(at + 3));
        let taken = match &value {
            V::Num(k) => (tag == ZERO && *k == 0) || (tag == SUCC && *k > 0),
            V::Big(k) => tag == SUCC && !k.neg,
            V::Bool(b) => tag == if *b { TRUE } else { FALSE },
            V::Ctor(t, _) => *t == tag,
            _ => false,
        };
        if !taken {
            continue;
        }
        let mut into = |b: usize, item: V| here[word(slots as usize + b) as usize] = item;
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
        return body;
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
/// is in, a field of one (read in place, with no copy of the record), or a constant.
fn leaf(index: u32, here: &mut [V]) -> Option<V> {
    let n = node(index);
    let value = match n.kind {
        VAR => read(&n, here),
        NUM | BYTES | STR => constant(index, &n),
        BOOL => V::Bool(n.x != 0),
        UNIT => V::Unit,
        PROJECT => field_of_variable(&n, here)?,
        _ => return None,
    };
    #[cfg(feature = "profile")]
    profile::count(index);
    Some(value)
}

/// The value of the VAR node `n`, a slot of `here`: moved out, leaving unit, when it is the slot's last read.
fn read(n: &Node, here: &mut [V]) -> V {
    let slot = &mut here[n.x as usize];
    if n.y == LAST_READ { core::mem::replace(slot, V::Unit) } else { slot.clone() }
}

/// The value of the PROJECT node `n` when it reads a field of a variable of `here`, in place; none for a field of
/// any other part.
fn field_of_variable(n: &Node, here: &[V]) -> Option<V> {
    let record = node(n.y);
    if record.kind != VAR {
        return None;
    }
    #[cfg(feature = "profile")]
    profile::count(n.y);
    Some(field(&here[record.x as usize], n.x))
}

/// What runs after a deciding node's first part: the node to evaluate next, or the node's value.
enum Next {
    Eval(u32),
    Done(V),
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
        _ => Next::Eval(branch(n, value, here)),
    }
}

/// The parts `parts` from `done` on that are leaves, pushed on `values`: how many parts are then done.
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

/// The machine: a loop over an explicit stack, as the reference evaluator's is, so a model's recursion depth is
/// bounded by memory and not by the host's call stack. The values of the parts a strict node has evaluated lie on
/// one value stack, so a node takes no allocation of its own for them, and a part that is a leaf (`leaf`) is
/// evaluated where it stands, with no frame. The slots of every call in progress lie on one slot stack, each call's
/// from its base on (`enter`), so a frame holds no scope of its own.
fn run(f: u32, mut args: Vec<V>) -> V {
    let mut stack: Vec<Frame> = Vec::new();
    let mut slots: Vec<V> = Vec::new();
    let mut base = 0;
    let mut index = enter(f, &mut args, 0, &mut slots, &mut base, &mut stack);
    let mut values: Vec<V> = Vec::new();
    let mut value = V::Unit;
    let mut down = true;
    loop {
        // A strict node whose parts are all on the value stack, from `from` on.
        let mut complete: Option<(Node, u32)> = None;
        if down {
            down = false;
            #[cfg(feature = "profile")]
            profile::count(index);
            let n = node(index);
            match n.kind {
                VAR => value = read(&n, &mut slots[base..]),
                // A constant: a NUM node holds its magnitude's bytes, least significant first, and its sign.
                NUM | BYTES | STR => value = constant(index, &n),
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
                        },
                        None => {
                            stack.push(Frame::After { index });
                            index = first;
                            down = true;
                        }
                    }
                }
                // A field of a variable's record is read in place, with no frame and no copy of the record.
                PROJECT if node(n.y).kind == VAR => value = field_of_variable(&n, &slots[base..]).unwrap_or_else(|| trap()),
                _ => {
                    let parts = Parts::of(&n, index);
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
                                index = enter(n.x, &mut values, from as usize, &mut slots, &mut base, &mut stack);
                                down = true;
                            }
                        }
                    } else {
                        complete = Some((n, from));
                    }
                }
            }
        } else {
            let frame = match stack.pop() {
                Some(frame) => frame,
                None => return value,
            };
            match frame {
                Frame::Parts { index: at, from } => {
                    let n = node(at);
                    values.push(core::mem::replace(&mut value, V::Unit));
                    let parts = Parts::of(&n, at);
                    let done = leaves(&parts, values.len() as u32 - from, &mut slots[base..], &mut values);
                    if done < parts.count {
                        index = parts.at(done);
                        stack.push(Frame::Parts { index: at, from });
                        down = true;
                    } else {
                        complete = Some((n, from));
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
                    }
                }
            }
        }
        if let Some((n, from)) = complete {
            if n.kind == CALL {
                // A call runs the definition's body on its own slots.
                index = enter(n.x, &mut values, from as usize, &mut slots, &mut base, &mut stack);
                down = true;
            } else {
                value = finish(&n, &mut values, from as usize);
            }
        }
    }
}

/// Reserve `length` bytes for a request and return their offset.
#[no_mangle]
pub extern "C" fn holo_alloc(length: u32) -> u32 {
    bump(length as usize, 1) as u32
}

fn program() {
    if word(0) != MAGIC {
        trap();
    }
}

/// The bytes the host wrote at `offset`, which `holo_alloc` or `holo_restore` gave it.
fn written(offset: u32, length: u32) -> Vec<u8> {
    // SAFETY: the host wrote `length` bytes at the offset this guest gave it.
    unsafe { core::slice::from_raw_parts(offset as usize as *const u8, length as usize) }.to_vec()
}

/// Run function `f` on `args` and give its value.
fn call(f: u32, args: Vec<V>) -> V {
    if args.len() != word(word(H_FUNCS) as usize + FUNCTION_WORDS * f as usize) as usize {
        trap();
    }
    run(f, args)
}

/// Bytes handed to the host: they stay where they are, and their place is `offset << 32 | length`, two wasm32
/// addresses in one u64 (the `hologram:guest/core-wasm` ABI).
fn hand(bytes: Vec<u8>) -> u64 {
    let at = bytes.as_ptr() as u32;
    let len = bytes.len() as u32;
    core::mem::forget(bytes);
    ((at as u64) << u32::BITS) | len as u64
}

/// Run the request at `offset` (`hologram:guest/core-wasm@1`). Returns `offset << 32 | length` of the response.
#[no_mangle]
pub extern "C" fn holo_run(offset: u32, length: u32) -> u64 {
    program();
    match call(word(H_ENTRY), alloc::vec![V::Bytes(Rc::new(written(offset, length)))]) {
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

fn session_function(header: usize) -> u32 {
    match word(header) {
        0 => trap(),
        f => f - 1,
    }
}

/// The digest of the program a state belongs to: SHA-256 of the program's words and pool.
fn program_digest() -> [u8; SHA256_BYTES] {
    // SAFETY: the linker placed the program's `word(H_TOTAL)` bytes at `base()`.
    let bytes = unsafe { core::slice::from_raw_parts(base() as *const u8, word(H_TOTAL) as usize) };
    state::program_digest(bytes)
}

#[allow(static_mut_refs)]
fn resident() -> V {
    program();
    // SAFETY: a guest is single-threaded.
    let held = unsafe { &mut RESIDENT };
    let v = match held {
        Resident::Held(v) => return v.clone(),
        Resident::Fresh => call(session_function(H_INITIAL), Vec::new()),
        Resident::Restored(offset, length) => state::read(&written(*offset, *length), &program_digest()),
    };
    *held = Resident::Held(v.clone());
    v
}

/// Run one step of the session on the request at `offset`: the step function takes the resident state and the
/// request to the next state, which stays resident, and one response. Returns `offset << 32 | length` of the
/// responses frame: a big-endian u32 count, then each response as a big-endian u32 length and its bytes.
#[no_mangle]
#[allow(static_mut_refs)]
pub extern "C" fn holo_step(offset: u32, length: u32) -> u64 {
    let request = written(offset, length);
    let state = resident();
    match call(session_function(H_STEP), alloc::vec![state, V::Bytes(Rc::new(request))]) {
        V::Ctor(PAIR, ref parts) => {
            let answer = match &parts[1] {
                V::Bytes(b) => b.clone(),
                _ => trap(),
            };
            // SAFETY: a guest is single-threaded.
            unsafe { RESIDENT = Resident::Held(parts[0].clone()) };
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

/// The resident state as bytes (`state.rs`). Returns `offset << 32 | length`.
#[no_mangle]
pub extern "C" fn holo_state() -> u64 {
    hand(state::write(&resident(), &program_digest()))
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
    use super::{word, H_NODES, H_POOL, NODE_WORDS, WORD};
    use alloc::vec::Vec;

    static mut STEPS: Vec<u64> = Vec::new();

    #[allow(static_mut_refs)]
    pub fn count(index: u32) {
        // SAFETY: a guest is single-threaded.
        let steps = unsafe { &mut STEPS };
        if steps.is_empty() {
            // The nodes lie between the node table's first word and the pool's first byte, four words each.
            steps.resize((word(H_POOL) as usize / WORD - word(H_NODES) as usize) / NODE_WORDS, 0);
        }
        steps[index as usize] += 1;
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
