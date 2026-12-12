//! The intrinsics without a fallback body, lowered to lane statements: what rustc's codegen emits for each
//! (`rustc_codegen_ssa::mir::intrinsic::codegen_intrinsic_call` and `rustc_codegen_llvm::intrinsic`), in the element
//! semantics of lanes/src/Ops.lex.tex and the memory statements of lanes/src/Lane.lex.tex.
//!
//! A lane is one thread of one request, so an atomic operation is the plain read-modify-write in the lane's own
//! order: every ordering (`AtomicOrdering`, a const generic of the intrinsic) gives the same result, and a fence orders
//! nothing more. The `simd_*` intrinsics are in [`super::simd`].

use super::body::{Addr, Call, Lowering, Source};
use super::{Reach, Signature, word};
use crate::intake::{self as ix, InstanceId, TypeId};
use crate::rule::{Op1, Op2, Op3, Operand, Reg, Stmt, Term, Ty, Unwind};

/// What lowering an intrinsic call left to do.
pub(super) enum Done {
    /// Its value, for the destination.
    Value(Operand),
    /// Nothing: no value (unit), or the value is already in the destination.
    Nothing,
    /// The current block is ended (the call diverges); nothing follows it.
    Ended,
    /// Not lowered, and why.
    Blocked(String),
}

/// Why a transcendental float intrinsic is open in a format `libm` has no function for (`f16`, `f128`; the `f32` and
/// `f64` ones call libm's, as the target does): the lane language has no operation for it (lanes/src/Ops.lex.tex)
/// and Rust leaves its precision unspecified (`core::intrinsics`: "the precision of this function is
/// non-deterministic"), so the operation the lane language needs must fix one result per operand.
pub(super) const TRANSCENDENTAL: &str = "libm (compiler_builtins' libm_math, which the f32 and f64 forms call) has no \
     function for this format, and the lane language has no operation for it: it needs an Op1 (sin, cos, exp, exp2, \
     ln, log10, log2) or Op2 (pow) on every float format whose result is the correctly rounded (round to nearest, \
     ties to even) value of the real function, NaN canonical, so the bits are a function of the operands at every \
     width";

/// Why a C-variadic intrinsic is open.
pub(super) const VARIADIC: &str = "a C-variadic function's arguments are laid out by the target's C ABI (`VaList`'s \
     register save area and overflow area), which the lane calling convention (one register per argument) has no \
     counterpart for";

impl<'p, 'a> Lowering<'p, 'a> {
    /// The call `call` of intrinsic instance `id` (which has no fallback body), lowered.
    pub(super) fn intrinsic(&mut self, id: InstanceId, call: &Call, location: Option<&ix::CallerLocation>) {
        let ix::InstanceKind::Intrinsic { name, path, libm } = &self.p.intake.instances[id].kind else {
            unreachable!("an intrinsic instance")
        };
        let done = if name.starts_with(super::simd::PREFIX) {
            self.simd(name, call)
        } else {
            self.scalar_intrinsic(name, call, location)
        };
        match done {
            // No lane operation, but the libm function the target calls for it: called, as codegen does.
            Done::Blocked(_) if let Some(libm) = libm => {
                self.reach(path, Reach::Lowered(LOWER_CALL));
                let callee = ix::Callee::Instance(*libm);
                self.call(&Call { callee: &callee, ..*call }, None, None);
            }
            Done::Blocked(why) => {
                self.reach(path, Reach::Blocked(why));
                self.finish(Term::Unreachable);
            }
            Done::Ended => self.reach(path, Reach::Lowered(LOWER_INTRINSIC)),
            Done::Value(v) => {
                self.reach(path, Reach::Lowered(LOWER_INTRINSIC));
                self.set_scalar(call.destination, v);
                let term = self.target(call.target);
                self.finish(term);
            }
            Done::Nothing => {
                self.reach(path, Reach::Lowered(LOWER_INTRINSIC));
                let term = self.target(call.target);
                self.finish(term);
            }
        }
    }

    fn scalar_intrinsic(&mut self, name: &str, call: &Call, location: Option<&ix::CallerLocation>) -> Done {
        let args = call.args;
        match name {
            // ---- atomics, in the lane's own order ----
            "atomic_load" => {
                let (p, t) = self.pointer_and_pointee(&args[0]);
                Done::Value(self.load(t, p))
            }
            "atomic_store" => {
                let (p, t) = self.pointer_and_pointee(&args[0]);
                let (v, _) = self.scalar(&args[1]);
                self.store(t, p, v);
                Done::Nothing
            }
            "atomic_xchg" => {
                let (p, t) = self.pointer_and_pointee(&args[0]);
                let (v, _) = self.scalar(&args[1]);
                let old = self.load(t, p);
                self.store(t, p, v);
                Done::Value(old)
            }
            "atomic_cxchg" | "atomic_cxchgweak" => {
                // `(current, current == expected)`, storing `new` when equal; a weak exchange never fails spuriously
                // in a lane.
                let (p, t) = self.pointer_and_pointee(&args[0]);
                let (expected, _) = self.scalar(&args[1]);
                let (new, _) = self.scalar(&args[2]);
                let current = self.load(t, p);
                let equal = self.same_bits(t, current, expected);
                let stored = self.fresh();
                self.emit(Stmt::Ternary(stored, Op3::Select, Ty::Boolean, equal, new, current));
                self.store(t, p, Operand::Register(stored));
                let at = self.place(call.destination);
                self.pair_out(at, &[(current, t), (equal, Ty::Boolean)]);
                Done::Nothing
            }
            "atomic_xadd" | "atomic_xsub" | "atomic_and" | "atomic_nand" | "atomic_or" | "atomic_xor"
            | "atomic_max" | "atomic_min" | "atomic_umax" | "atomic_umin" => {
                let (p, t) = self.pointer_and_pointee(&args[0]);
                let (v, vt) = self.scalar(&args[1]);
                let old = self.load(t, p);
                let new = self.read_modify(name, t, old, v, vt);
                self.store(t, p, new);
                Done::Value(old)
            }
            "atomic_fence" | "atomic_singlethreadfence" => Done::Nothing,

            // ---- control ----
            "abort" => {
                // The process ends: the raiser under `terminate` ends the lane as `terminated`.
                let r = self.fresh();
                let raiser = self.p.raiser;
                self.finish_into(|next| Term::Call {
                    callee: raiser,
                    args: vec![word(0u8), word(0u8)],
                    result: r,
                    next,
                    unwind: Unwind::Terminate,
                });
                self.finish(Term::Unreachable);
                Done::Ended
            }
            // `assert_*` whose type meets its validity requirement: rustc's codegen emits nothing (one that fails it
            // is the call's `Decided::Panics`).
            "assert_inhabited" | "assert_zero_valid" | "assert_mem_uninitialized_valid" => Done::Nothing,
            "caller_location" => Done::Value(self.caller_location(location)),
            "catch_unwind" => {
                self.catch_unwind(call);
                Done::Ended
            }
            "black_box" => self.copy_out(&args[0], call),

            // ---- pointers and memory ----
            "arith_offset" => {
                let (p, pointee) = self.pointer_and_pointee_ty(&args[0]);
                let (count, _) = self.scalar(&args[1]);
                let isize = self.p.types.isize();
                let delta = self.binary(Op2::Mul, isize, count, word(self.p.types.size(pointee)));
                let t = self.fresh();
                self.emit(Stmt::Advance(t, p, isize, delta));
                Done::Value(Operand::Register(t))
            }
            "ptr_mask" => {
                let (p, _) = self.scalar(&args[0]);
                let (mask, _) = self.scalar(&args[1]);
                let usize = self.usize();
                let a = self.fresh();
                self.emit(Stmt::Address(a, p));
                let masked = self.binary(Op2::And, usize, Operand::Register(a), mask);
                let t = self.fresh();
                self.emit(Stmt::WithAddress(t, p, masked));
                Done::Value(Operand::Register(t))
            }
            "ptr_offset_from" | "ptr_offset_from_unsigned" => {
                // The distance in elements between two pointers into one allocation, exact.
                let (a, pointee) = self.pointer_and_pointee_ty(&args[0]);
                let (b, _) = self.scalar(&args[1]);
                let usize = self.usize();
                let (x, y) = (self.fresh(), self.fresh());
                self.emit(Stmt::Address(x, a));
                self.emit(Stmt::Address(y, b));
                let bytes = self.binary(Op2::Sub, usize, Operand::Register(x), Operand::Register(y));
                let ty = if name == "ptr_offset_from" { self.p.types.isize() } else { usize };
                Done::Value(self.binary(Op2::Div, ty, bytes, word(self.p.types.size(pointee))))
            }
            "copy" | "volatile_copy_memory" | "volatile_copy_nonoverlapping_memory" => {
                // `copy(src, dst, count)`; the volatile ones are `(dst, src, count)`. A copy is a memmove.
                let (from, to) = if name == "copy" { (0, 1) } else { (1, 0) };
                let (dst, pointee) = self.pointer_and_pointee_ty(&args[to]);
                let (src, _) = self.scalar(&args[from]);
                let bytes = self.element_bytes(&args[2], pointee);
                self.emit(Stmt::Copy(dst, src, bytes));
                Done::Nothing
            }
            "write_bytes" | "volatile_set_memory" => {
                let (dst, pointee) = self.pointer_and_pointee_ty(&args[0]);
                let (byte, _) = self.scalar(&args[1]);
                let bytes = self.element_bytes(&args[2], pointee);
                self.emit(Stmt::Fill(dst, byte, bytes));
                Done::Nothing
            }
            "volatile_load" | "unaligned_volatile_load" => {
                // A lane's memory has no side effects to order and no alignment to keep: a plain read.
                let (p, pointee) = self.pointer_and_pointee_ty(&args[0]);
                match self.p.types.scalar(pointee) {
                    Some(t) => Done::Value(self.load(t, p)),
                    None => {
                        let at = self.place(call.destination);
                        self.write(at.ptr, pointee, Source::Memory(p));
                        Done::Nothing
                    }
                }
            }
            "volatile_store" | "unaligned_volatile_store" | "nontemporal_store" => {
                let (p, pointee) = self.pointer_and_pointee_ty(&args[0]);
                let src = self.source(&args[1]);
                self.write(p, pointee, src);
                Done::Nothing
            }
            "raw_eq" => {
                // Bytewise equality of two `T`s.
                let (a, pointee) = self.pointer_and_pointee_ty(&args[0]);
                let (b, _) = self.scalar(&args[1]);
                let order = Ty::Integer { bits: u8::BITS as u64, signed: true };
                let t = self.fresh();
                self.emit(Stmt::Compare(t, order, a, b, word(self.p.types.size(pointee))));
                Done::Value(self.binary(Op2::Eq, order, Operand::Register(t), word(0u8)))
            }
            "compare_bytes" => {
                let (a, _) = self.scalar(&args[0]);
                let (b, _) = self.scalar(&args[1]);
                let (n, _) = self.scalar(&args[2]);
                let (ty, _) = self.place_ty(call.destination);
                let order = self.p.types.scalar(ty).expect("compare_bytes gives an i32");
                let t = self.fresh();
                self.emit(Stmt::Compare(t, order, a, b, n));
                Done::Value(Operand::Register(t))
            }
            "vtable_size" | "vtable_align" => {
                let (vtable, _) = self.scalar(&args[0]);
                let entries = self.p.intake.vtable;
                let entry = if name == "vtable_size" { entries.size } else { entries.align };
                let at = self.advance(vtable, entry * self.p.intake.pointer_bytes);
                let usize = self.usize();
                Done::Value(self.load(usize, at))
            }
            "size_of_val" | "align_of_val" => {
                let pointee = self.pointee_of(&args[0]);
                let meta = self.metadata(&args[0]);
                let (size, align) = self.size_and_align(pointee, meta);
                Done::Value(if name == "size_of_val" { size } else { align })
            }

            // ---- integers ----
            "ctpop" | "ctlz" | "ctlz_nonzero" | "cttz" | "cttz_nonzero" => {
                let op = match name {
                    "ctpop" => Op1::Popcount,
                    "ctlz" | "ctlz_nonzero" => Op1::LeadingZeros,
                    _ => Op1::TrailingZeros,
                };
                let (v, t) = self.scalar(&args[0]);
                let count = self.fresh();
                self.emit(Stmt::Unary(count, op, t, v));
                Done::Value(self.convert_to_destination(Operand::Register(count), t, call))
            }
            "bswap" | "bitreverse" => {
                let op = if name == "bswap" { Op1::SwapBytes } else { Op1::ReverseBits };
                let (v, t) = self.scalar(&args[0]);
                let r = self.fresh();
                self.emit(Stmt::Unary(r, op, t, v));
                Done::Value(Operand::Register(r))
            }
            "exact_div" => {
                let (a, t) = self.scalar(&args[0]);
                let (b, _) = self.scalar(&args[1]);
                Done::Value(self.binary(Op2::Div, t, a, b))
            }
            "saturating_add" | "saturating_sub" => {
                let (a, t) = self.scalar(&args[0]);
                let (b, _) = self.scalar(&args[1]);
                Done::Value(self.saturating(name == "saturating_add", t, a, b))
            }

            // ---- floats ----
            "sqrtf16" | "sqrtf32" | "sqrtf64" | "sqrtf128" => self.float_unary(Op1::Sqrt, &args[0]),
            "floorf16" | "floorf32" | "floorf64" | "floorf128" => self.float_unary(Op1::Floor, &args[0]),
            "ceilf16" | "ceilf32" | "ceilf64" | "ceilf128" => self.float_unary(Op1::Ceil, &args[0]),
            "truncf16" | "truncf32" | "truncf64" | "truncf128" => self.float_unary(Op1::Trunc, &args[0]),
            "round_ties_even_f16" | "round_ties_even_f32" | "round_ties_even_f64" | "round_ties_even_f128" => {
                self.float_unary(Op1::Nearest, &args[0])
            }
            "fabs" => self.float_unary(Op1::Abs, &args[0]),
            "roundf16" | "roundf32" | "roundf64" | "roundf128" => {
                let (x, t) = self.scalar(&args[0]);
                Done::Value(self.round_half_away(t, x))
            }
            "copysignf16" | "copysignf32" | "copysignf64" | "copysignf128" => self.float_binary(Op2::CopySign, args),
            "fadd_fast" | "fadd_algebraic" => self.float_binary(Op2::Add, args),
            "fsub_fast" | "fsub_algebraic" => self.float_binary(Op2::Sub, args),
            "fmul_fast" | "fmul_algebraic" => self.float_binary(Op2::Mul, args),
            "fdiv_fast" | "fdiv_algebraic" => self.float_binary(Op2::Div, args),
            "frem_fast" | "frem_algebraic" => self.float_binary(Op2::Rem, args),
            // `fmuladd` may fuse or not ("nondeterministically", core::intrinsics): the lane fuses, one rounding.
            "fmaf16" | "fmaf32" | "fmaf64" | "fmaf128" | "fmuladdf16" | "fmuladdf32" | "fmuladdf64" | "fmuladdf128" => {
                let (a, t) = self.scalar(&args[0]);
                let (b, _) = self.scalar(&args[1]);
                let (c, _) = self.scalar(&args[2]);
                let r = self.fresh();
                self.emit(Stmt::Ternary(r, Op3::Fma, t, a, b, c));
                Done::Value(Operand::Register(r))
            }
            "float_to_int_unchecked" => {
                let (v, t) = self.scalar(&args[0]);
                Done::Value(self.convert_to_destination(v, t, call))
            }
            "powif16" | "powif32" | "powif64" | "powif128" => {
                let (a, t) = self.scalar(&args[0]);
                let (b, bt) = self.scalar(&args[1]);
                Done::Value(self.powi(a, t, b, bt))
            }
            "sinf16" | "sinf32" | "sinf64" | "sinf128" | "cosf16"
            | "cosf32" | "cosf64" | "cosf128" | "powf16" | "powf32" | "powf64" | "powf128" | "expf16" | "expf32"
            | "expf64" | "expf128" | "exp2f16" | "exp2f32" | "exp2f64" | "exp2f128" | "logf16" | "logf32" | "logf64"
            | "logf128" | "log10f16" | "log10f32" | "log10f64" | "log10f128" | "log2f16" | "log2f32" | "log2f64"
            | "log2f128" => Done::Blocked(TRANSCENDENTAL.into()),
            "va_arg" => Done::Blocked(VARIADIC.into()),
            other => Done::Blocked(format!("no lowering of the intrinsic {other}")),
        }
    }

    // ---- operands ----

    /// A pointer operand and the element type of what it points to.
    fn pointer_and_pointee(&mut self, op: &ix::Operand) -> (Operand, Ty) {
        let (p, pointee) = self.pointer_and_pointee_ty(op);
        let t = self.p.types.scalar(pointee).expect("an atomic's type is an integer or a pointer");
        (p, t)
    }

    /// A pointer operand and the type it points to.
    pub(super) fn pointer_and_pointee_ty(&mut self, op: &ix::Operand) -> (Operand, TypeId) {
        let pointee = self.pointee_of(op);
        let (p, _) = self.scalar(op);
        (p, pointee)
    }

    /// The type a pointer operand (thin or wide) points to.
    fn pointee_of(&self, op: &ix::Operand) -> TypeId {
        let ty = self.operand_ty(op).expect("a typed pointer");
        self.p.types.pointee(ty).expect("a pointer")
    }

    /// The metadata of a pointer operand to an unsized value (a slice's length, a vtable), or `None` for a thin one.
    fn metadata(&mut self, op: &ix::Operand) -> Option<Operand> {
        if self.operand_scalar_ty(op).is_some() {
            return None;
        }
        let ty = self.operand_ty(op).expect("a typed pointer");
        let at = self.memory(op);
        let [_, (o1, t1)] = self.p.types.pair(ty).expect("a wide pointer");
        let p1 = self.advance(at, o1);
        Some(self.load(t1, p1))
    }

    /// `count` elements of `pointee`, in bytes.
    fn element_bytes(&mut self, count: &ix::Operand, pointee: TypeId) -> Operand {
        let (n, t) = self.scalar(count);
        self.binary(Op2::Mul, t, n, word(self.p.types.size(pointee)))
    }

    /// Whether two values of element type `t` are the same bits: pointers by address (an atomic compare-exchange
    /// compares the stored bits).
    fn same_bits(&mut self, t: Ty, a: Operand, b: Operand) -> Operand {
        match t {
            Ty::Address { .. } => {
                let usize = self.usize();
                let (x, y) = (self.fresh(), self.fresh());
                self.emit(Stmt::Address(x, a));
                self.emit(Stmt::Address(y, b));
                self.binary(Op2::Eq, usize, Operand::Register(x), Operand::Register(y))
            }
            _ => self.binary(Op2::Eq, t, a, b),
        }
    }

    /// The new value of an atomic read-modify-write `name` of the old value (of type `t`) and the operand `v` (of type
    /// `vt`): a pointer's address moves by bytes (`xadd`, `xsub`) or takes the bit operation, keeping its provenance.
    fn read_modify(&mut self, name: &str, t: Ty, old: Operand, v: Operand, vt: Ty) -> Operand {
        let op = match name {
            "atomic_xadd" => Op2::Add,
            "atomic_xsub" => Op2::Sub,
            "atomic_and" | "atomic_nand" => Op2::And,
            "atomic_or" => Op2::Or,
            "atomic_xor" => Op2::Xor,
            "atomic_max" | "atomic_umax" => Op2::Max,
            _ => Op2::Min,
        };
        if let Ty::Address { .. } = t {
            if let Op2::Add | Op2::Sub = op {
                let isize = self.p.types.isize();
                let delta = if op == Op2::Sub {
                    let n = self.fresh();
                    self.emit(Stmt::Unary(n, Op1::Neg, vt, v));
                    Operand::Register(n)
                } else {
                    v
                };
                let r = self.fresh();
                self.emit(Stmt::Advance(r, old, isize, delta));
                return Operand::Register(r);
            }
            let usize = self.usize();
            let a = self.fresh();
            self.emit(Stmt::Address(a, old));
            let bits = self.bit_op(name, op, usize, Operand::Register(a), v);
            let r = self.fresh();
            self.emit(Stmt::WithAddress(r, old, bits));
            return Operand::Register(r);
        }
        // `max`/`min` compare signed, `umax`/`umin` unsigned, whatever the type's own signedness.
        let ty = match (name, t) {
            ("atomic_max" | "atomic_min", Ty::Integer { bits, .. }) => Ty::Integer { bits, signed: true },
            ("atomic_umax" | "atomic_umin", Ty::Integer { bits, .. }) => Ty::Integer { bits, signed: false },
            _ => t,
        };
        self.bit_op(name, op, ty, old, v)
    }

    /// `a op b`, negated for `nand`.
    fn bit_op(&mut self, name: &str, op: Op2, ty: Ty, a: Operand, b: Operand) -> Operand {
        let r = self.binary(op, ty, a, b);
        if name != "atomic_nand" {
            return r;
        }
        let n = self.fresh();
        self.emit(Stmt::Unary(n, Op1::Not, ty, r));
        Operand::Register(n)
    }

    /// Write `parts` (values and their element types) into the destination's fields in order: a tuple result.
    fn pair_out(&mut self, at: Addr, parts: &[(Operand, Ty)]) {
        for (i, &(v, t)) in parts.iter().enumerate() {
            let p = self.advance(at.ptr, self.p.types.field_offset(at.ty, None, i));
            self.store(t, p, v);
        }
    }

    /// A value converted to the destination's element type.
    fn convert_to_destination(&mut self, v: Operand, from: Ty, call: &Call) -> Operand {
        let (ty, _) = self.place_ty(call.destination);
        let to = self.p.types.scalar(ty).expect("a register destination");
        let r = self.fresh();
        self.emit(Stmt::Unary(r, Op1::Convert(to), from, v));
        Operand::Register(r)
    }

    /// The operand's value, unchanged, for the destination (a register value, or one in memory copied there).
    fn copy_out(&mut self, op: &ix::Operand, call: &Call) -> Done {
        match self.operand_scalar_ty(op) {
            Some(_) => Done::Value(self.scalar(op).0),
            None => {
                let (ty, _) = self.place_ty(call.destination);
                let src = self.source(op);
                let at = self.place(call.destination);
                self.write(at.ptr, ty, src);
                Done::Nothing
            }
        }
    }

    // ---- arithmetic ----

    /// `a + b` or `a - b` clamped to the type's range: on overflow, the bound the exact result passed.
    pub(super) fn saturating(&mut self, add: bool, t: Ty, a: Operand, b: Operand) -> Operand {
        let Ty::Integer { bits, signed } = t else { panic!("saturating arithmetic on integers") };
        let (op, overflows) = if add { (Op2::Add, Op2::AddOverflows) } else { (Op2::Sub, Op2::SubOverflows) };
        let wrapped = self.binary(op, t, a, b);
        let over = self.binary(overflows, t, a, b);
        let all = u128::MAX >> (u128::BITS as u64 - bits);
        let bound = if signed {
            // Past MAX when adding a non-negative (subtracting a negative) number, else past MIN.
            let max = all >> 1;
            let min = max + 1;
            let negative = self.binary(Op2::Lt, t, b, word(0u8));
            let up = if add { Operand::Register(self.not(negative)) } else { negative };
            let r = self.fresh();
            self.emit(Stmt::Ternary(r, Op3::Select, Ty::Boolean, up, word(max), word(min)));
            Operand::Register(r)
        } else if add {
            word(all)
        } else {
            word(0u8)
        };
        let r = self.fresh();
        self.emit(Stmt::Ternary(r, Op3::Select, Ty::Boolean, over, bound, wrapped));
        Operand::Register(r)
    }

    /// A truth value's negation.
    fn not(&mut self, v: Operand) -> Reg {
        let r = self.fresh();
        self.emit(Stmt::Unary(r, Op1::Not, Ty::Boolean, v));
        r
    }

    fn float_unary(&mut self, op: Op1, arg: &ix::Operand) -> Done {
        let (v, t) = self.scalar(arg);
        let r = self.fresh();
        self.emit(Stmt::Unary(r, op, t, v));
        Done::Value(Operand::Register(r))
    }

    fn float_binary(&mut self, op: Op2, args: &[ix::Operand]) -> Done {
        let (a, t) = self.scalar(&args[0]);
        let (b, _) = self.scalar(&args[1]);
        Done::Value(self.binary(op, t, a, b))
    }

    /// `round`: the nearest integer, halfway cases away from zero. `x - trunc(x)` is exact, so the result is
    /// `trunc(x)` moved one away from zero when that difference is at least a half (NaN and infinities stay, since the
    /// comparison with a NaN difference is false).
    pub(super) fn round_half_away(&mut self, t: Ty, x: Operand) -> Operand {
        let Ty::Float { exponent, fraction } = t else { panic!("round on a float") };
        let truncated = self.fresh();
        self.emit(Stmt::Unary(truncated, Op1::Trunc, t, x));
        let difference = self.binary(Op2::Sub, t, x, Operand::Register(truncated));
        let magnitude = self.fresh();
        self.emit(Stmt::Unary(magnitude, Op1::Abs, t, difference));
        let half = float_constant(exponent, fraction, FloatConstant::Half);
        let one = float_constant(exponent, fraction, FloatConstant::One);
        let away = self.binary(Op2::Ge, t, Operand::Register(magnitude), word(half));
        let step = self.binary(Op2::CopySign, t, word(one), x);
        let moved = self.binary(Op2::Add, t, Operand::Register(truncated), step);
        let r = self.fresh();
        self.emit(Stmt::Ternary(r, Op3::Select, Ty::Boolean, away, moved, Operand::Register(truncated)));
        Operand::Register(r)
    }

    /// `a` (of float type `t`) to the integer power `b` (of type `bt`), as compiler-rt's `__powidf2` and its kin
    /// compute it, the function LLVM calls for `llvm.powi`: multiply in `a` for each set bit of `b`, squaring `a`
    /// between bits, `b` halved toward zero each step, then the reciprocal when `b` is negative. The same
    /// multiplications in the same order, so the same bits.
    fn powi(&mut self, a: Operand, t: Ty, b: Operand, bt: Ty) -> Operand {
        let Ty::Float { exponent, fraction } = t else { panic!("powi on a float") };
        let one = word(float_constant(exponent, fraction, FloatConstant::One));
        let (r, x, n) = (self.fresh(), self.fresh(), self.fresh());
        self.mov(r, one);
        self.mov(x, a);
        self.mov(n, b);
        let (head, multiply, halve, square, exit, reciprocal, done) =
            (self.p.reserve(), self.p.reserve(), self.p.reserve(), self.p.reserve(), self.p.reserve(), self.p.reserve(), self.p.reserve());
        self.finish(Term::Goto(head));
        self.start(head);
        let low = self.binary(Op2::And, bt, Operand::Register(n), word(1u8));
        let odd = self.binary(Op2::Ne, bt, low, word(0u8));
        self.finish(Term::Branch(odd, multiply, halve));
        self.start(multiply);
        self.emit(Stmt::Binary(r, Op2::Mul, t, Operand::Register(r), Operand::Register(x)));
        self.finish(Term::Goto(halve));
        self.start(halve);
        self.emit(Stmt::Binary(n, Op2::Div, bt, Operand::Register(n), word(2u8)));
        let finished = self.binary(Op2::Eq, bt, Operand::Register(n), word(0u8));
        self.finish(Term::Branch(finished, exit, square));
        self.start(square);
        self.emit(Stmt::Binary(x, Op2::Mul, t, Operand::Register(x), Operand::Register(x)));
        self.finish(Term::Goto(head));
        self.start(exit);
        let negative = self.binary(Op2::Lt, bt, b, word(0u8));
        self.finish(Term::Branch(negative, reciprocal, done));
        self.start(reciprocal);
        self.emit(Stmt::Binary(r, Op2::Div, t, one, Operand::Register(r)));
        self.finish(Term::Goto(done));
        self.start(done);
        Operand::Register(r)
    }

    // ---- sizes ----

    /// The size and alignment of a value of type `ty` whose pointer carries `meta` (rustc's `size_and_align_of_dst`):
    /// a sized type's own; a slice's length times its element's size; a `str`'s length; a trait object's from its
    /// vtable; a struct or tuple with an unsized last field, the field's offset (aligned to the field's alignment) plus
    /// its size, rounded up to the larger of the two alignments.
    pub(super) fn size_and_align(&mut self, ty: TypeId, meta: Option<Operand>) -> (Operand, Operand) {
        let types = self.p.types;
        if types.sized(ty) {
            return (word(types.size(ty)), word(types.align(ty)));
        }
        let usize = self.usize();
        let meta = meta.expect("an unsized value's pointer has metadata");
        match &types.get(ty).kind {
            ix::TypeKind::Slice { elem } => {
                let size = self.binary(Op2::Mul, usize, meta, word(types.size(*elem)));
                (size, word(types.align(*elem)))
            }
            ix::TypeKind::Str => (meta, word(types.align(ty))),
            ix::TypeKind::Dynamic => {
                let entries = self.p.intake.vtable;
                let bytes = self.p.intake.pointer_bytes;
                let s = self.advance(meta, entries.size * bytes);
                let a = self.advance(meta, entries.align * bytes);
                (self.load(usize, s), self.load(usize, a))
            }
            ix::TypeKind::Adt { variants, .. } => {
                let last = variants[0].fields.len() - 1;
                let tail = variants[0].fields[last];
                self.tail_size_and_align(ty, last, tail, meta)
            }
            ix::TypeKind::Tuple(fields) => {
                let last = fields.len() - 1;
                let tail = fields[last];
                self.tail_size_and_align(ty, last, tail, meta)
            }
            other => panic!("an unsized {other:?}"),
        }
    }

    fn tail_size_and_align(&mut self, ty: TypeId, last: usize, tail: TypeId, meta: Operand) -> (Operand, Operand) {
        let types = self.p.types;
        let usize = self.usize();
        let (tail_size, tail_align) = self.size_and_align(tail, Some(meta));
        let offset = self.align_up(word(types.field_offset(ty, None, last)), tail_align);
        let align = self.binary(Op2::Max, usize, word(types.align(ty)), tail_align);
        let unrounded = self.binary(Op2::Add, usize, offset, tail_size);
        (self.align_up(unrounded, align), align)
    }

    /// `n` rounded up to a multiple of `align` (a power of two): `(n + align - 1) & !(align - 1)`.
    pub(super) fn align_up(&mut self, n: Operand, align: Operand) -> Operand {
        let usize = self.usize();
        let less = self.binary(Op2::Sub, usize, align, word(1u8));
        let sum = self.binary(Op2::Add, usize, n, less);
        let mask = self.fresh();
        self.emit(Stmt::Unary(mask, Op1::Not, usize, less));
        self.binary(Op2::And, usize, sum, Operand::Register(mask))
    }

    // ---- unwinding ----

    /// `catch_unwind(try_fn, data, catch_fn) -> i32`: call `try_fn(data)`; if it returns, 0; if it unwinds, call
    /// `catch_fn(data, payload)` with the value being unwound, and 1 (rustc_codegen_llvm's `codegen_gnu_try`).
    fn catch_unwind(&mut self, call: &Call) {
        let args = call.args;
        let (try_fn, _) = self.scalar(&args[0]);
        let (data, _) = self.scalar(&args[1]);
        let (catch_fn, _) = self.scalar(&args[2]);
        let types = self.p.types;
        let try_signature = Signature::of_pointer(&types, self.operand_ty(&args[0]).expect("a typed `try_fn`"));
        let catch_signature = Signature::of_pointer(&types, self.operand_ty(&args[2]).expect("a typed `catch_fn`"));
        let caught = self.p.reserve();
        let returned = self.p.reserve();
        let join = self.p.reserve();
        let r = self.fresh();
        let term = self.dispatch(try_fn, &try_signature, word(0u8), vec![data], r, returned, Unwind::Cleanup(caught));
        self.finish(term);

        self.start(returned);
        self.set_scalar(call.destination, word(0u8));
        self.finish(Term::Goto(join));

        self.start(caught);
        let payload = self.fresh();
        self.emit(Stmt::Caught(payload));
        let handled = self.p.reserve();
        let r = self.fresh();
        let term = self.dispatch(catch_fn, &catch_signature, word(0u8), vec![data, Operand::Register(payload)], r, handled, Unwind::Continue);
        self.finish(term);
        self.start(handled);
        self.set_scalar(call.destination, word(1u8));
        self.finish(Term::Goto(join));

        self.start(join);
        let term = self.target(call.target);
        self.finish(term);
    }
}

/// The lowering function of the intrinsics lowered here (the register's `LOWER_INTRINSIC`).
pub(super) const LOWER_INTRINSIC: &str = "uorx_intake::lower::body::intrinsic";
/// The lowering function of a call (the register's `LOWER_CALL`): an intrinsic lowered as a call of its `libm`
/// function.
const LOWER_CALL: &str = "uorx_intake::lower::body::call";

/// Float constants the lowering needs, by their value.
#[derive(Clone, Copy)]
enum FloatConstant {
    Half,
    One,
}

/// The bits of a float constant in the IEEE 754 binary format with `exponent` exponent bits and `fraction` trailing
/// significand bits: a power of two `2^e` has the biased exponent `bias + e` and a zero significand (IEEE 754-2019
/// §3.4, bias `2^(exponent-1) - 1`).
fn float_constant(exponent: u64, fraction: u64, c: FloatConstant) -> u128 {
    let bias = (1u128 << (exponent - 1)) - 1;
    let biased = match c {
        FloatConstant::Half => bias - 1,
        FloatConstant::One => bias,
    };
    biased << fraction
}
