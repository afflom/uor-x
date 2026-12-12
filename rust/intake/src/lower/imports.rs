//! Imports to lane blocks (docs/completeness.md C10): a call of a foreign item lowered as the import register says
//! ([`crate::imports`]), a binary's start, and the functions that pointers to imports reach.
//!
//! * A lane import ([`Lane`]) is statements: Rust's allocator is `allocate`/`free` directly; libc's `malloc` family
//!   keeps each chunk's size in a header before the bytes it returns, as a C allocator does, so `realloc` and `free`
//!   find what they need from the pointer alone.
//! * A host import is `Term.effect` named by the symbol, with the call's arguments; the result register is the host's
//!   answer. Each region the import writes is then read in chunks: the lane waits on [`DATA`] with the region's index
//!   and the chunk's offset, and stores the answer's bytes (a whole chunk at once, the tail byte by byte).
//! * An import that does not return, or a refused one, is `Term.effect` the host never resumes.
//! * A binary starts as rustc's generated C `main` does: the request's arguments and environment are built in lane
//!   memory (`argv`, `environ`) from [`ARGUMENTS`]/[`ARGUMENT`] and [`ENVIRONMENT`]/[`VARIABLE`] answers, then
//!   `lang_start(main, argc, argv, sigpipe)` runs, and its result is the exit status.

use super::types::BYTE_BITS;
use super::{Package, word};
use crate::imports::{self as reg, ARGUMENT, ARGUMENTS, Count, DATA, ENVIRONMENT, Effect, Lane, Region, VARIABLE};
use crate::intake::{self as ix, TypeId};
use crate::rule::{Block, BlockId, Op2, Op3, Operand, Reg, Stmt, Term, Ty, Unwind, Value};

/// Blocks under construction for an import: the package, the next free register of the frame, the current block
/// and its statements so far.
pub struct Builder<'p, 'a> {
    pub p: &'p mut Package<'a>,
    pub next: Reg,
    pub current: BlockId,
    pub statements: Vec<Stmt>,
}

/// A null pointer: an address with no provenance (`ptr::null`).
const NULL: Operand = Operand::Constant(Value::Loose(0));

impl<'p, 'a> Builder<'p, 'a> {
    fn fresh(&mut self) -> Reg {
        self.next += 1;
        self.next - 1
    }

    fn emit(&mut self, s: Stmt) {
        self.statements.push(s);
    }

    /// End the current block with `term`.
    fn finish(&mut self, term: Term) {
        let statements = std::mem::take(&mut self.statements);
        self.p.set(self.current, Block { statements, terminator: term });
    }

    fn start(&mut self, b: BlockId) {
        self.current = b;
        self.statements.clear();
    }

    /// End the current block with `term(next)` and continue in `next`.
    fn then(&mut self, term: impl FnOnce(BlockId) -> Term) {
        let next = self.p.reserve();
        self.finish(term(next));
        self.start(next);
    }

    fn usize(&self) -> Ty {
        self.p.types.usize()
    }

    fn address(&self) -> Ty {
        self.p.types.address()
    }

    fn word_bytes(&self) -> u64 {
        self.p.intake.pointer_bytes
    }

    fn binary(&mut self, op: Op2, ty: Ty, a: Operand, b: Operand) -> Operand {
        let t = self.fresh();
        self.emit(Stmt::Binary(t, op, ty, a, b));
        Operand::Register(t)
    }

    /// `dst := v`, for a value of any kind (`select` with a constant true condition).
    fn set(&mut self, dst: Reg, v: Operand) {
        self.emit(Stmt::Ternary(dst, Op3::Select, Ty::Boolean, word(1u8), v, v));
    }

    fn advance(&mut self, ptr: Operand, by: Operand) -> Operand {
        let t = self.fresh();
        let usize = self.usize();
        self.emit(Stmt::Advance(t, ptr, usize, by));
        Operand::Register(t)
    }

    /// The pointer `back` bytes before `ptr`.
    fn retreat(&mut self, ptr: Operand, back: Operand) -> Operand {
        let usize = self.usize();
        let negated = self.binary(Op2::Sub, usize, word(0u8), back);
        let t = self.fresh();
        let isize = self.p.types.isize();
        self.emit(Stmt::Advance(t, ptr, isize, negated));
        Operand::Register(t)
    }

    fn load(&mut self, ty: Ty, ptr: Operand) -> Operand {
        let t = self.fresh();
        self.emit(Stmt::Load(t, ty, ptr));
        Operand::Register(t)
    }

    /// Whether `ptr` is null (its address is 0).
    fn is_null(&mut self, ptr: Operand) -> Operand {
        let a = self.fresh();
        self.emit(Stmt::Address(a, ptr));
        let usize = self.usize();
        self.binary(Op2::Eq, usize, Operand::Register(a), word(0u8))
    }

    /// Run `body` in a block only when `cond` holds, then continue.
    fn when(&mut self, cond: Operand, body: impl FnOnce(&mut Self)) {
        let yes = self.p.reserve();
        let after = self.p.reserve();
        self.finish(Term::Branch(cond, yes, after));
        self.start(yes);
        body(self);
        self.finish(Term::Goto(after));
        self.start(after);
    }

    /// `if cond { yes } else { no }`, each arm setting `dst`.
    fn choose(&mut self, cond: Operand, dst: Reg, yes: impl FnOnce(&mut Self) -> Operand, no: impl FnOnce(&mut Self) -> Operand) {
        let (a, b, after) = (self.p.reserve(), self.p.reserve(), self.p.reserve());
        self.finish(Term::Branch(cond, a, b));
        self.start(a);
        let v = yes(self);
        self.set(dst, v);
        self.finish(Term::Goto(after));
        self.start(b);
        let v = no(self);
        self.set(dst, v);
        self.finish(Term::Goto(after));
        self.start(after);
    }

    /// `for i in 0..count { body(i) }`, `i` a `usize` register.
    fn each(&mut self, count: Operand, body: impl FnOnce(&mut Self, Operand)) {
        let usize = self.usize();
        let i = self.fresh();
        self.set(i, word(0u8));
        let (head, step, after) = (self.p.reserve(), self.p.reserve(), self.p.reserve());
        self.finish(Term::Goto(head));
        self.start(head);
        let more = self.binary(Op2::Lt, usize, Operand::Register(i), count);
        self.finish(Term::Branch(more, step, after));
        self.start(step);
        body(self, Operand::Register(i));
        let next = self.binary(Op2::Add, usize, Operand::Register(i), word(1u8));
        self.set(i, next);
        self.finish(Term::Goto(head));
        self.start(after);
    }

    /// Wait on the host's `operation(args)`: the answer is the result.
    fn effect(&mut self, operation: &str, args: Vec<Operand>) -> Operand {
        let r = self.fresh();
        self.then(|next| Term::Effect { operation: operation.to_string(), args, result: r, next });
        Operand::Register(r)
    }

    /// Store `total` bytes at `ptr`, read from the host as region `region`'s [`DATA`] answers in chunks of `chunk`
    /// bytes: a whole chunk is one store of a `chunk`-byte integer, the tail one byte at a time.
    fn receive(&mut self, region: usize, ptr: Operand, total: Operand, chunk: u64) {
        let usize = self.usize();
        let byte = Ty::Integer { bits: BYTE_BITS, signed: false };
        let whole = Ty::Integer { bits: chunk * BYTE_BITS, signed: false };
        let offset = self.fresh();
        self.set(offset, word(0u8));
        let (head, body, after) = (self.p.reserve(), self.p.reserve(), self.p.reserve());
        self.finish(Term::Goto(head));
        self.start(head);
        let more = self.binary(Op2::Lt, usize, Operand::Register(offset), total);
        self.finish(Term::Branch(more, body, after));
        self.start(body);
        let bytes = self.effect(DATA, vec![word(region as u128), Operand::Register(offset), word(chunk)]);
        let left = self.binary(Op2::Sub, usize, total, Operand::Register(offset));
        let full = self.binary(Op2::Le, usize, word(chunk), left);
        let (all, tail) = (self.p.reserve(), self.p.reserve());
        self.finish(Term::Branch(full, all, tail));
        self.start(all);
        let at = self.advance(ptr, Operand::Register(offset));
        self.emit(Stmt::Store(whole, at, bytes));
        let next = self.binary(Op2::Add, usize, Operand::Register(offset), word(chunk));
        self.set(offset, next);
        self.finish(Term::Goto(head));
        self.start(tail);
        let rest = self.fresh();
        self.set(rest, bytes);
        let base = self.advance(ptr, Operand::Register(offset));
        self.each(left, |b, i| {
            let at = b.advance(base, i);
            b.emit(Stmt::Store(byte, at, Operand::Register(rest)));
            let shifted = b.binary(Op2::Shr, whole, Operand::Register(rest), word(BYTE_BITS));
            b.set(rest, shifted);
        });
        self.finish(Term::Goto(after));
        self.start(after);
    }

    // ---- C chunks: a header of two words before the bytes, the distance back to the allocation's start and the
    // ---- chunk's size (the alignment of the bytes is the header's length, so the bytes keep it).

    /// glibc's `MALLOC_ALIGNMENT` on the target: two words (`2 * SIZE_SZ`, malloc/malloc-internal.h).
    fn malloc_align(&self) -> u64 {
        2 * self.word_bytes()
    }

    /// A chunk of `size` bytes aligned to `align` (at least [`Builder::malloc_align`]); its pointer.
    fn chunk(&mut self, size: Operand, align: Operand) -> Operand {
        let usize = self.usize();
        let align = self.binary(Op2::Max, usize, align, word(self.malloc_align()));
        let total = self.binary(Op2::Add, usize, size, align);
        let base = self.fresh();
        self.emit(Stmt::Allocate(base, total, align));
        let bytes = self.advance(Operand::Register(base), align);
        let size_at = self.retreat(bytes, word(self.word_bytes()));
        self.emit(Stmt::Store(usize, size_at, size));
        let back_at = self.retreat(bytes, word(self.malloc_align()));
        self.emit(Stmt::Store(usize, back_at, align));
        bytes
    }

    /// The size a chunk was made with.
    fn chunk_size(&mut self, ptr: Operand) -> Operand {
        let at = self.retreat(ptr, word(self.word_bytes()));
        let usize = self.usize();
        self.load(usize, at)
    }

    /// Free a chunk (nothing for null).
    fn chunk_free(&mut self, ptr: Operand) {
        let null = self.is_null(ptr);
        let present = self.binary(Op2::Eq, Ty::Boolean, null, word(0u8));
        self.when(present, |b| {
            let at = b.retreat(ptr, word(b.malloc_align()));
            let usize = b.usize();
            let back = b.load(usize, at);
            let base = b.retreat(ptr, back);
            b.emit(Stmt::Free(base));
        });
    }
}

/// The import an intake's foreign instance is, by its position in [`ix::Intake::imports`].
pub fn import_of(intake: &ix::Intake, instance: ix::InstanceId) -> Option<usize> {
    intake.imports.iter().position(|im| matches!(im.item, ix::ImportItem::Function { instance: i, .. } if i == instance))
}

/// The register's effect for an import.
pub fn effect_of(import: &ix::Import) -> Effect {
    reg::effect(&import.symbol, &import.name, import.abi == "Rust")
}

/// An import's function signature: a foreign function's, or the function a weak static names.
fn signature(import: &ix::Import) -> (Vec<TypeId>, TypeId) {
    match &import.item {
        ix::ImportItem::Function { inputs, output, .. } => (inputs.clone(), *output),
        ix::ImportItem::Static { function: Some((inputs, output)), .. } => (inputs.clone(), *output),
        ix::ImportItem::Static { .. } => panic!("{} is a static, not a function", import.symbol),
    }
}

/// Lower a call of import `k` with `args` (by the calling convention), its value in `result`; the builder ends in the
/// block the call continues in.
pub fn call(b: &mut Builder, k: usize, args: &[Operand], result: Reg) {
    let intake = b.p.intake;
    let import = &intake.imports[k];
    let (inputs, output) = signature(import);
    // The calling convention passes a value that is not a primitive (a newtype such as `Alignment`) by its address;
    // the import takes it by its ABI's scalar, so it is loaded.
    let args: Vec<Operand> = args
        .iter()
        .enumerate()
        .map(|(i, &a)| match inputs.get(i).map(|&t| (b.p.types.scalar(t), b.p.types.abi_scalar(t))) {
            Some((None, Some(s))) => b.load(s, a),
            _ => a,
        })
        .collect();
    let arg = |i: usize| args.get(i).copied().unwrap_or(word(0u8));
    let usize = b.usize();
    match effect_of(import) {
        Effect::Lane(lane) => match lane {
            Lane::Allocate { zeroed } => {
                b.emit(Stmt::Allocate(result, arg(0), arg(1)));
                if zeroed {
                    b.emit(Stmt::Fill(Operand::Register(result), word(0u8), arg(0)));
                }
            }
            Lane::Deallocate => {
                b.emit(Stmt::Free(arg(0)));
                b.set(result, word(0u8));
            }
            Lane::Reallocate => {
                b.emit(Stmt::Allocate(result, arg(3), arg(2)));
                let kept = b.binary(Op2::Min, usize, arg(1), arg(3));
                b.emit(Stmt::Copy(Operand::Register(result), arg(0), kept));
                b.emit(Stmt::Free(arg(0)));
            }
            Lane::Malloc => {
                let align = word(b.malloc_align());
                let v = b.chunk(arg(0), align);
                b.set(result, v);
            }
            Lane::Calloc => {
                let total = b.binary(Op2::Mul, usize, arg(0), arg(1));
                let overflows = b.binary(Op2::MulOverflows, usize, arg(0), arg(1));
                b.choose(overflows, result, |_| NULL, |b| {
                    let align = word(b.malloc_align());
                    let v = b.chunk(total, align);
                    b.emit(Stmt::Fill(v, word(0u8), total));
                    v
                });
            }
            Lane::Realloc => {
                let null = b.is_null(arg(0));
                b.choose(
                    null,
                    result,
                    |b| {
                        let align = word(b.malloc_align());
                        b.chunk(arg(1), align)
                    },
                    |b| {
                        let align = word(b.malloc_align());
                        let fresh = b.chunk(arg(1), align);
                        let old = b.chunk_size(arg(0));
                        let usize = b.usize();
                        let kept = b.binary(Op2::Min, usize, old, arg(1));
                        b.emit(Stmt::Copy(fresh, arg(0), kept));
                        b.chunk_free(arg(0));
                        fresh
                    },
                );
            }
            Lane::Free => {
                b.chunk_free(arg(0));
                b.set(result, word(0u8));
            }
            Lane::PosixMemalign => {
                let v = b.chunk(arg(2), arg(1));
                let address = b.address();
                b.emit(Stmt::Store(address, arg(0), v));
                b.set(result, word(0u8));
            }
            Lane::Map => {
                b.emit(Stmt::Allocate(result, arg(1), word(reg::PAGE)));
                b.emit(Stmt::Fill(Operand::Register(result), word(0u8), arg(1)));
            }
            Lane::Unmap => {
                b.emit(Stmt::Free(arg(0)));
                b.set(result, word(0u8));
            }
            Lane::Errno => {
                let cell = b.p.errno.expect("the errno cell is laid out when an import reads it");
                b.set(result, Operand::Constant(cell));
            }
            Lane::MemCopy => {
                b.emit(Stmt::Copy(arg(0), arg(1), arg(2)));
                b.set(result, arg(0));
            }
            Lane::StringLength => {
                let byte = Ty::Integer { bits: BYTE_BITS, signed: false };
                b.set(result, word(0u8));
                let (head, step, after) = (b.p.reserve(), b.p.reserve(), b.p.reserve());
                b.finish(Term::Goto(head));
                b.start(head);
                let at = b.advance(arg(0), Operand::Register(result));
                let c = b.load(byte, at);
                let zero = b.binary(Op2::Eq, byte, c, word(0u8));
                b.finish(Term::Branch(zero, after, step));
                b.start(step);
                let next = b.binary(Op2::Add, usize, Operand::Register(result), word(1u8));
                b.set(result, next);
                b.finish(Term::Goto(head));
                b.start(after);
            }
            Lane::Raise => {
                b.then(|_| Term::Raise(arg(0)));
                b.finish(Term::Unreachable);
                let dead = b.p.reserve();
                b.start(dead);
            }
            Lane::Nothing => b.set(result, word(0u8)),
        },
        Effect::Host { writes } => {
            let answer = b.effect(&import.symbol, args.to_vec());
            b.set(result, answer);
            for (index, Region { pointer, count }) in writes.into_iter().enumerate() {
                // A region behind a variadic argument (`syscall`'s) or behind an address passed as an integer (a
                // wasm import's) is counted in bytes; such an address is resolved to the allocation it is in.
                let element = inputs.get(pointer).and_then(|&t| b.p.types.pointee(t));
                let size = element.map_or(1, |e| b.p.types.size(e));
                let (total, chunk) = match count {
                    Count::One => (word(size), size),
                    Count::Argument(n) => (b.binary(Op2::Mul, usize, arg(n), word(size)), b.word_bytes()),
                    Count::Returned => {
                        // A negative return (an error) writes nothing.
                        let ret = b.p.types.scalar(output).expect("a count is an integer");
                        let positive = b.binary(Op2::Gt, ret, Operand::Register(result), word(0u8));
                        let n = b.fresh();
                        b.choose(positive, n, |_| Operand::Register(result), |_| word(0u8));
                        (b.binary(Op2::Mul, usize, Operand::Register(n), word(size)), b.word_bytes())
                    }
                };
                let ptr = match (inputs.get(pointer), element) {
                    (Some(_), None) => {
                        let resolved = b.fresh();
                        b.emit(Stmt::FromAddress(resolved, arg(pointer)));
                        Operand::Register(resolved)
                    }
                    _ => arg(pointer),
                };
                let null = b.is_null(ptr);
                let present = b.binary(Op2::Eq, Ty::Boolean, null, word(0u8));
                b.when(present, |b| b.receive(index, ptr, total, chunk));
            }
        }
        Effect::End(_) | Effect::Refused => {
            // The host never resumes the lane: it waits on the import for good, and the host reads the outcome.
            b.effect(&import.symbol, args.to_vec());
            b.finish(Term::Unreachable);
            let dead = b.p.reserve();
            b.start(dead);
        }
    }
}

/// The entry block of an import reached as a function (a foreign instance, or a weak static's function): its
/// arguments are registers `1..=n` (register 0 is the unused return place), its value returned.
pub fn shim(p: &mut Package, k: usize, entry: BlockId, inputs: usize) {
    let args: Vec<Operand> = (1..=inputs as Reg).map(Operand::Register).collect();
    let result = inputs as Reg + 1;
    let mut b = Builder { p, next: result + 1, current: entry, statements: Vec::new() };
    call(&mut b, k, &args, result);
    b.finish(Term::Return(Operand::Register(result)));
}

/// A binary's start (see the module's documentation): the wrapper block that builds `argv` and `environ` and calls
/// `lang_start`.
pub fn start(p: &mut Package, start: &ix::Start) -> BlockId {
    let at = p.reserve();
    let mut b = Builder { p, next: 1, current: at, statements: Vec::new() };
    let argc = b.effect(ARGUMENTS, vec![]);
    let argv = strings(&mut b, argc, ARGUMENT);
    if let Some(environ) = b.p.environ {
        let count = b.effect(ENVIRONMENT, vec![]);
        let block = strings(&mut b, count, VARIABLE);
        let address = b.address();
        b.emit(Stmt::Store(address, Operand::Constant(environ), block));
    }
    let main = b.p.function_pointer(start.main);
    let sigpipe = word(start.sigpipe);
    let result = b.fresh();
    let callee = b.p.function_of[start.lang_start];
    let args = vec![word(0u8), Operand::Constant(main), argc, argv, sigpipe];
    b.then(|next| Term::Call { callee, args, result, next, unwind: Unwind::Continue });
    b.finish(Term::Return(Operand::Register(result)));
    at
}

/// A null-terminated array of `count` C strings, each `operation(i)`'s bytes and a zero.
fn strings(b: &mut Builder, count: Operand, operation: &str) -> Operand {
    let usize = b.usize();
    let address = b.address();
    let w = b.word_bytes();
    let slots = b.binary(Op2::Add, usize, count, word(1u8));
    let size = b.binary(Op2::Mul, usize, slots, word(w));
    let array = b.fresh();
    b.emit(Stmt::Allocate(array, size, word(w)));
    let array = Operand::Register(array);
    b.each(count, |b, i| {
        let length = b.effect(operation, vec![i]);
        let usize = b.usize();
        let with_nul = b.binary(Op2::Add, usize, length, word(1u8));
        let s = b.fresh();
        b.emit(Stmt::Allocate(s, with_nul, word(1u8)));
        let s = Operand::Register(s);
        b.receive(0, s, length, w);
        let end = b.advance(s, length);
        b.emit(Stmt::Store(Ty::Integer { bits: BYTE_BITS, signed: false }, end, word(0u8)));
        let offset = b.binary(Op2::Mul, usize, i, word(w));
        let slot = b.advance(array, offset);
        b.emit(Stmt::Store(address, slot, s));
    });
    let last = b.binary(Op2::Mul, usize, count, word(w));
    let slot = b.advance(array, last);
    b.emit(Stmt::Store(address, slot, NULL));
    array
}

/// What a host needs to answer a lowered package's imports, as JSON (`uorx-lower`'s `host`): each import (by symbol)
/// with its effect, ABI and signature; the types its arguments point at, with rustc's layouts (each field's name,
/// offset and type), so an answer writes a C structure by its fields' names; the `libc` constants the answers read;
/// the operations the lowering waits on for data, arguments and the environment; the lane machine's page; and each
/// foreign static's allocation.
pub fn describe(intake: &ix::Intake, lowered: &super::Lowered) -> serde_json::Value {
    use serde_json::json;
    let types = super::types::Types { intake };
    let mut wanted: Vec<TypeId> = Vec::new();
    let mut imports = serde_json::Map::new();
    for im in &intake.imports {
        let (inputs, output) = match &im.item {
            ix::ImportItem::Function { inputs, output, .. } => (inputs.clone(), Some(*output)),
            ix::ImportItem::Static { function: Some((inputs, output)), .. } => (inputs.clone(), Some(*output)),
            ix::ImportItem::Static { ty, .. } => (vec![*ty], None),
        };
        wanted.extend(inputs.iter().copied().chain(output));
        let effect = serde_json::to_value(effect_of(im)).expect("an effect serialises");
        imports.insert(
            im.symbol.clone(),
            json!({ "name": im.name, "path": im.path, "abi": im.abi, "effect": effect, "inputs": inputs, "output": output }),
        );
    }
    // The types an answer reads or writes: the arguments' and results', their pointees, and their fields.
    let mut described = std::collections::BTreeMap::new();
    let mut pending: Vec<(TypeId, bool)> = wanted.into_iter().map(|t| (t, true)).collect();
    while let Some((t, follow)) = pending.pop() {
        if described.contains_key(&t) {
            continue;
        }
        let ty = types.get(t);
        let layout = ty.layout.as_ref();
        let mut d = json!({ "name": ty.name, "size": layout.map(|l| l.size), "align": layout.map(|l| l.align) });
        match &ty.kind {
            ix::TypeKind::Int { signed, bits } => {
                d["int"] = json!({ "bits": bits, "signed": signed });
            }
            ix::TypeKind::Pointer { pointee } | ix::TypeKind::Slice { elem: pointee } => {
                d["pointee"] = json!(pointee);
                if follow {
                    pending.push((*pointee, false));
                }
            }
            ix::TypeKind::Array { elem, len } => {
                d["array"] = json!({ "elem": elem, "len": len });
                pending.push((*elem, false));
            }
            ix::TypeKind::Adt { variants, .. } if variants.len() == 1 => {
                let fields: Vec<serde_json::Value> = variants[0]
                    .fields
                    .iter()
                    .enumerate()
                    .map(|(i, f)| {
                        pending.push((*f, false));
                        json!({ "name": variants[0].field_names[i], "offset": types.field_offset(t, None, i), "type": f })
                    })
                    .collect();
                d["fields"] = json!(fields);
            }
            _ => {}
        }
        described.insert(t, d);
    }
    let types: serde_json::Map<String, serde_json::Value> =
        described.into_iter().map(|(t, d)| (t.to_string(), d)).collect();
    json!({
        "imports": imports,
        "types": types,
        "constants": intake
            .constants
            .iter()
            .map(|(k, v)| {
                let v = match v {
                    ix::LibcConstant::Number(n) => json!(n.to_string()),
                    ix::LibcConstant::Static(symbol) => json!({ "static": symbol }),
                };
                (k.clone(), v)
            })
            .collect::<serde_json::Map<_, _>>(),
        "operations": { "data": DATA, "arguments": ARGUMENTS, "argument": ARGUMENT, "environment": ENVIRONMENT, "variable": VARIABLE },
        "page": reg::PAGE.to_string(),
        "environ": lowered.environ.map(|v| match v {
            Value::Pointer { allocation, .. } => allocation.to_string(),
            _ => unreachable!("environ is an allocation"),
        }),
        "statics": lowered.foreign_statics.iter().map(|(k, v)| (k.clone(), json!(v.to_string()))).collect::<serde_json::Map<_, _>>(),
        "pointer_bytes": intake.pointer_bytes,
    })
}
