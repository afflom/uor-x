//! The `simd_*` intrinsics (`core::intrinsics::simd`), lowered element by element within the lane: a SIMD vector
//! (`#[repr(simd)]`, one array field `[T; N]`) lives in memory, its elements `N` scalars of element type `T` at a
//! stride of `T`'s size. Each intrinsic is rustc's codegen of it (`rustc_codegen_llvm::intrinsic::generic_simd_intrinsic`)
//! taken one element at a time; a vector's "mask" element is true when it is non-zero (all ones, by the intrinsics'
//! contract), and a comparison writes all ones or zero.

use super::body::{Call, Lowering};
use super::intrinsic::{Done, TRANSCENDENTAL};
use super::word;
use crate::intake::{self as ix, TypeId};
use crate::rule::{Op1, Op2, Op3, Operand, Stmt, Term, Ty};

/// The name prefix of the intrinsics lowered here.
pub(super) const PREFIX: &str = "simd_";

/// A SIMD vector type's shape.
#[derive(Clone, Copy)]
pub(super) struct Vector {
    /// The element type, as a rustc type.
    pub(super) elem: TypeId,
    /// The element type, as a lane element type.
    pub(super) ty: Ty,
    /// The element count `N`.
    pub(super) count: u64,
    /// The bytes from one element to the next.
    pub(super) stride: u64,
}

impl<'p, 'a> Lowering<'p, 'a> {
    /// The shape of SIMD vector type `ty`: its one field is an array `[T; N]` (`#[repr(simd)]`).
    pub(super) fn vector(&self, ty: TypeId) -> Vector {
        let types = self.p.types;
        let field = types.field_ty(ty, None, 0).expect("a SIMD vector has a field");
        let ix::TypeKind::Array { elem, len } = types.get(field).kind else {
            panic!("a SIMD vector's field is an array: {}", types.get(ty).name)
        };
        let t = types.scalar(elem).expect("a SIMD vector's elements are scalars");
        Vector { elem, ty: t, count: len, stride: types.size(elem) }
    }

    /// The vector shape of an operand's type.
    fn vector_of(&self, op: &ix::Operand) -> Vector {
        self.vector(self.operand_ty(op).expect("a typed operand"))
    }

    /// The address of element `i` of the vector at `base`.
    fn element(&mut self, base: Operand, v: Vector, i: u64) -> Operand {
        self.advance(base, i * v.stride)
    }

    /// The address of the element at a run-time index `index` (of integer type `it`) of the vector at `base`.
    fn element_at(&mut self, base: Operand, v: Vector, index: Operand, it: Ty) -> Operand {
        let usize = self.usize();
        let i = self.fresh();
        self.emit(Stmt::Unary(i, Op1::Convert(usize), it, index));
        let bytes = self.binary(Op2::Mul, usize, Operand::Register(i), word(v.stride));
        let at = self.fresh();
        self.emit(Stmt::Advance(at, base, usize, bytes));
        Operand::Register(at)
    }

    /// Element `i` of the vector at `base`, loaded.
    fn element_value(&mut self, base: Operand, v: Vector, i: u64) -> Operand {
        let at = self.element(base, v, i);
        self.load(v.ty, at)
    }

    /// Whether a mask element `m` (of type `t`) is true: non-zero.
    fn mask_true(&mut self, t: Ty, m: Operand) -> Operand {
        self.binary(Op2::Ne, t, m, word(0u8))
    }

    /// All ones of element type `t` (a true mask element), or zero, by `truth`.
    fn mask_of(&mut self, t: Ty, truth: Operand) -> Operand {
        let Ty::Integer { bits, .. } = t else { panic!("a mask element is an integer") };
        let ones = u128::MAX >> (u128::BITS as u64 - bits);
        let r = self.fresh();
        self.emit(Stmt::Ternary(r, Op3::Select, Ty::Boolean, truth, word(ones), word(0u8)));
        Operand::Register(r)
    }

    /// Write each element of the destination vector from `f` of the element index and the vector arguments' bases.
    fn map(&mut self, call: &Call, inputs: &[usize], f: &mut dyn FnMut(&mut Self, u64, &[Operand]) -> Operand) {
        let bases: Vec<Operand> = inputs.iter().map(|&i| self.memory(&call.args[i])).collect();
        let at = self.place(call.destination);
        let out = self.vector(at.ty);
        for i in 0..out.count {
            let value = f(self, i, &bases);
            let to = self.element(at.ptr, out, i);
            self.store(out.ty, to, value);
        }
    }

    /// The elementwise `op` of the vector arguments `inputs` (each of shape `v`).
    fn elementwise(&mut self, call: &Call, v: Vector, inputs: &[usize], op: &mut dyn FnMut(&mut Self, &[Operand]) -> Operand) -> Done {
        self.map(call, inputs, &mut |s, i, bases| {
            let elems: Vec<Operand> = bases.iter().map(|&b| s.element_value(b, v, i)).collect();
            op(s, &elems)
        });
        Done::Nothing
    }

    /// `simd_<name>` lowered.
    pub(super) fn simd(&mut self, name: &str, call: &Call) -> Done {
        let args = call.args;
        let op = &name[PREFIX.len()..];
        match op {
            "splat" => {
                let (x, _) = self.scalar(&args[0]);
                self.map(call, &[], &mut |_, _, _| x);
                Done::Nothing
            }
            "insert" | "insert_dyn" => {
                let v = self.vector_of(&args[0]);
                let (index, it) = self.scalar(&args[1]);
                let (x, _) = self.scalar(&args[2]);
                let from = self.memory(&args[0]);
                let at = self.place(call.destination);
                self.emit(Stmt::Copy(at.ptr, from, word(v.count * v.stride)));
                let to = self.element_at(at.ptr, v, index, it);
                self.store(v.ty, to, x);
                Done::Nothing
            }
            "extract" | "extract_dyn" => {
                let v = self.vector_of(&args[0]);
                let (index, it) = self.scalar(&args[1]);
                let base = self.memory(&args[0]);
                let at = self.element_at(base, v, index, it);
                Done::Value(self.load(v.ty, at))
            }
            "add" | "sub" | "mul" | "div" | "rem" | "shl" | "shr" | "and" | "or" | "xor" => {
                let binop = match op {
                    "add" => Op2::Add,
                    "sub" => Op2::Sub,
                    "mul" => Op2::Mul,
                    "div" => Op2::Div,
                    "rem" => Op2::Rem,
                    "shl" => Op2::Shl,
                    "shr" => Op2::Shr,
                    "and" => Op2::And,
                    "or" => Op2::Or,
                    _ => Op2::Xor,
                };
                let v = self.vector_of(&args[0]);
                self.elementwise(call, v, &[0, 1], &mut |s, e| s.binary(binop, v.ty, e[0], e[1]))
            }
            "saturating_add" | "saturating_sub" => {
                let v = self.vector_of(&args[0]);
                let add = op == "saturating_add";
                self.elementwise(call, v, &[0, 1], &mut |s, e| s.saturating(add, v.ty, e[0], e[1]))
            }
            "funnel_shl" | "funnel_shr" => {
                let v = self.vector_of(&args[0]);
                let left = op == "funnel_shl";
                self.elementwise(call, v, &[0, 1, 2], &mut |s, e| s.funnel(left, v.ty, e[0], e[1], e[2]))
            }
            "carryless_mul" => {
                let v = self.vector_of(&args[0]);
                self.elementwise(call, v, &[0, 1], &mut |s, e| s.carryless(v.ty, e[0], e[1]))
            }
            "minimum_number_nsz" | "maximum_number_nsz" => {
                let v = self.vector_of(&args[0]);
                let binop = if op == "minimum_number_nsz" { Op2::Min } else { Op2::Max };
                self.elementwise(call, v, &[0, 1], &mut |s, e| s.number(binop, v.ty, e[0], e[1]))
            }
            "neg" | "fabs" | "bswap" | "bitreverse" | "ctlz" | "ctpop" | "cttz" | "ceil" | "floor" | "round_ties_even"
            | "trunc" | "fsqrt" => {
                let unop = match op {
                    "neg" => Op1::Neg,
                    "fabs" => Op1::Abs,
                    "bswap" => Op1::SwapBytes,
                    "bitreverse" => Op1::ReverseBits,
                    "ctlz" => Op1::LeadingZeros,
                    "ctpop" => Op1::Popcount,
                    "cttz" => Op1::TrailingZeros,
                    "ceil" => Op1::Ceil,
                    "floor" => Op1::Floor,
                    "round_ties_even" => Op1::Nearest,
                    "trunc" => Op1::Trunc,
                    _ => Op1::Sqrt,
                };
                let v = self.vector_of(&args[0]);
                self.elementwise(call, v, &[0], &mut |s, e| {
                    let r = s.fresh();
                    s.emit(Stmt::Unary(r, unop, v.ty, e[0]));
                    // A count is an integer of the element type; so is `ctlz`'s and `cttz`'s result here.
                    Operand::Register(r)
                })
            }
            "round" => {
                let v = self.vector_of(&args[0]);
                self.elementwise(call, v, &[0], &mut |s, e| s.round_half_away(v.ty, e[0]))
            }
            "fma" | "relaxed_fma" => {
                // `relaxed_fma` may fuse or not; the lane fuses, one rounding.
                let v = self.vector_of(&args[0]);
                self.elementwise(call, v, &[0, 1, 2], &mut |s, e| {
                    let r = s.fresh();
                    s.emit(Stmt::Ternary(r, Op3::Fma, v.ty, e[0], e[1], e[2]));
                    Operand::Register(r)
                })
            }
            "eq" | "ne" | "lt" | "le" | "gt" | "ge" => {
                let cmp = match op {
                    "eq" => Op2::Eq,
                    "ne" => Op2::Ne,
                    "lt" => Op2::Lt,
                    "le" => Op2::Le,
                    "gt" => Op2::Gt,
                    _ => Op2::Ge,
                };
                let v = self.vector_of(&args[0]);
                let out = self.vector(self.place_ty(call.destination).0);
                self.map(call, &[0, 1], &mut |s, i, b| {
                    let (x, y) = (s.element_value(b[0], v, i), s.element_value(b[1], v, i));
                    let truth = s.binary(cmp, v.ty, x, y);
                    s.mask_of(out.ty, truth)
                });
                Done::Nothing
            }
            "select" => {
                let m = self.vector_of(&args[0]);
                let v = self.vector_of(&args[1]);
                self.map(call, &[0, 1, 2], &mut |s, i, b| {
                    let mask = s.element_value(b[0], m, i);
                    let truth = s.mask_true(m.ty, mask);
                    let (x, y) = (s.element_value(b[1], v, i), s.element_value(b[2], v, i));
                    let r = s.fresh();
                    s.emit(Stmt::Ternary(r, Op3::Select, Ty::Boolean, truth, x, y));
                    Operand::Register(r)
                });
                Done::Nothing
            }
            "select_bitmask" => {
                let v = self.vector_of(&args[1]);
                let (bits, bt) = self.bitmask_value(&args[0]);
                self.map(call, &[1, 2], &mut |s, i, b| {
                    let truth = s.bitmask_bit(bits, bt, v.count, i);
                    let (x, y) = (s.element_value(b[0], v, i), s.element_value(b[1], v, i));
                    let r = s.fresh();
                    s.emit(Stmt::Ternary(r, Op3::Select, Ty::Boolean, truth, x, y));
                    Operand::Register(r)
                });
                Done::Nothing
            }
            "bitmask" => {
                self.bitmask(call);
                Done::Nothing
            }
            "shuffle" => {
                self.shuffle(call);
                Done::Nothing
            }
            "cast" | "as" | "cast_ptr" | "expose_provenance" | "with_exposed_provenance" => {
                // `cast` (an out-of-range float is undefined, so any result serves) and `as` (saturating) are both
                // the lane's `convert`, which is Rust's `as`; the pointer casts keep or expose the address.
                let v = self.vector_of(&args[0]);
                let out = self.vector(self.place_ty(call.destination).0);
                self.map(call, &[0], &mut |s, i, b| {
                    let x = s.element_value(b[0], v, i);
                    if op == "cast_ptr" {
                        return x;
                    }
                    let r = s.fresh();
                    s.emit(Stmt::Unary(r, Op1::Convert(out.ty), v.ty, x));
                    Operand::Register(r)
                });
                Done::Nothing
            }
            "arith_offset" => {
                let v = self.vector_of(&args[0]);
                let o = self.vector_of(&args[1]);
                let pointee = self.p.types.pointee(v.elem).expect("a vector of pointers");
                let size = self.p.types.size(pointee);
                let isize = self.p.types.isize();
                self.map(call, &[0, 1], &mut |s, i, b| {
                    let (p, n) = (s.element_value(b[0], v, i), s.element_value(b[1], o, i));
                    let delta = s.binary(Op2::Mul, isize, n, word(size));
                    let r = s.fresh();
                    s.emit(Stmt::Advance(r, p, isize, delta));
                    Operand::Register(r)
                });
                Done::Nothing
            }
            "reduce_add_ordered" | "reduce_mul_ordered" | "reduce_add_unordered" | "reduce_mul_unordered"
            | "reduce_and" | "reduce_or" | "reduce_xor" | "reduce_max" | "reduce_min" => {
                let v = self.vector_of(&args[0]);
                let base = self.memory(&args[0]);
                // An ordered reduction starts from its accumulator argument; the others from element 0. Unordered
                // float sums may associate any way: the lane's is left to right.
                let (mut acc, first) = match op {
                    "reduce_add_ordered" | "reduce_mul_ordered" => (self.scalar(&args[1]).0, 0),
                    _ => (self.element_value(base, v, 0), 1),
                };
                for i in first..v.count {
                    let x = self.element_value(base, v, i);
                    acc = match op {
                        "reduce_add_ordered" | "reduce_add_unordered" => self.binary(Op2::Add, v.ty, acc, x),
                        "reduce_mul_ordered" | "reduce_mul_unordered" => self.binary(Op2::Mul, v.ty, acc, x),
                        "reduce_and" => self.binary(Op2::And, v.ty, acc, x),
                        "reduce_or" => self.binary(Op2::Or, v.ty, acc, x),
                        "reduce_xor" => self.binary(Op2::Xor, v.ty, acc, x),
                        // A float max or min ignores NaN (LLVM's `vector.reduce.fmax`, `maxnum`).
                        "reduce_max" => self.number(Op2::Max, v.ty, acc, x),
                        _ => self.number(Op2::Min, v.ty, acc, x),
                    };
                }
                Done::Value(acc)
            }
            "reduce_all" | "reduce_any" => {
                let v = self.vector_of(&args[0]);
                let base = self.memory(&args[0]);
                let combine = if op == "reduce_all" { Op2::And } else { Op2::Or };
                let mut acc = word(u8::from(op == "reduce_all"));
                for i in 0..v.count {
                    let m = self.element_value(base, v, i);
                    let truth = self.mask_true(v.ty, m);
                    acc = self.binary(combine, Ty::Boolean, acc, truth);
                }
                Done::Value(acc)
            }
            "gather" | "scatter" | "masked_load" | "masked_store" => {
                self.masked_memory(op, call);
                Done::Ended
            }
            "fsin" | "fcos" | "fexp" | "fexp2" | "flog10" | "flog2" | "flog" => Done::Blocked(TRANSCENDENTAL.into()),
            other => Done::Blocked(format!("no lowering of the intrinsic simd_{other}")),
        }
    }

    /// A funnel shift of `a` and `b` (element type `t`) by `s` modulo the width: `fshl` is the high half of
    /// `(a:b) << s`, `fshr` the low half of `(a:b) >> s`; a zero shift gives `a` (`fshl`) or `b` (`fshr`).
    fn funnel(&mut self, left: bool, t: Ty, a: Operand, b: Operand, s: Operand) -> Operand {
        let Ty::Integer { bits, .. } = t else { panic!("a funnel shift of integers") };
        let u = Ty::Integer { bits, signed: false };
        let shift = self.binary(Op2::Rem, u, s, word(bits));
        let back = self.binary(Op2::Sub, u, word(bits), shift);
        let (hi, lo) = if left {
            (self.binary(Op2::Shl, u, a, shift), self.binary(Op2::Shr, u, b, back))
        } else {
            (self.binary(Op2::Shl, u, a, back), self.binary(Op2::Shr, u, b, shift))
        };
        let joined = self.binary(Op2::Or, u, hi, lo);
        let zero = self.binary(Op2::Eq, u, shift, word(0u8));
        let r = self.fresh();
        self.emit(Stmt::Ternary(r, Op3::Select, Ty::Boolean, zero, if left { a } else { b }, joined));
        Operand::Register(r)
    }

    /// The carry-less product of `a` and `b` modulo `2^bits`: the XOR of `a << k` over the set bits `k` of `b`.
    fn carryless(&mut self, t: Ty, a: Operand, b: Operand) -> Operand {
        let Ty::Integer { bits, .. } = t else { panic!("a carry-less product of integers") };
        let u = Ty::Integer { bits, signed: false };
        let mut acc = word(0u8);
        for k in 0..bits {
            let bit = self.binary(Op2::Shr, u, b, word(k));
            let set = self.binary(Op2::And, u, bit, word(1u8));
            let on = self.binary(Op2::Ne, u, set, word(0u8));
            let shifted = self.binary(Op2::Shl, u, a, word(k));
            let term = self.fresh();
            self.emit(Stmt::Ternary(term, Op3::Select, Ty::Boolean, on, shifted, word(0u8)));
            acc = self.binary(Op2::Xor, u, acc, Operand::Register(term));
        }
        acc
    }

    /// IEEE 754 `minimumNumber`/`maximumNumber` (a NaN operand gives the other) for floats; the plain `min`/`max`
    /// for integers.
    pub(super) fn number(&mut self, op: Op2, t: Ty, a: Operand, b: Operand) -> Operand {
        let r = self.binary(op, t, a, b);
        if !matches!(t, Ty::Float { .. }) {
            return r;
        }
        let a_nan = self.binary(Op2::Ne, t, a, a);
        let b_nan = self.binary(Op2::Ne, t, b, b);
        let not_b = self.fresh();
        self.emit(Stmt::Ternary(not_b, Op3::Select, Ty::Boolean, b_nan, a, r));
        let out = self.fresh();
        self.emit(Stmt::Ternary(out, Op3::Select, Ty::Boolean, a_nan, b, Operand::Register(not_b)));
        Operand::Register(out)
    }

    /// The bit of a bitmask that stands for element `i` of `count`: bit `i` on a little-endian target, bit
    /// `count - 1 - i` on a big-endian one (rustc's `simd_bitmask`: the vector of `i1` bitcast to an integer).
    fn bitmask_index(&self, count: u64, i: u64) -> u64 {
        if self.p.intake.little_endian { i } else { count - 1 - i }
    }

    /// Whether element `i` of `count` is set in the bitmask `bits` (an unsigned integer of type `t`).
    fn bitmask_bit(&mut self, bits: Operand, t: Ty, count: u64, i: u64) -> Operand {
        let k = self.bitmask_index(count, i);
        let shifted = self.binary(Op2::Shr, t, bits, word(k));
        let bit = self.binary(Op2::And, t, shifted, word(1u8));
        self.binary(Op2::Ne, t, bit, word(0u8))
    }

    /// A bitmask operand (an unsigned integer, or an array of bytes read as one integer in the target's byte order)
    /// and its integer type.
    fn bitmask_value(&mut self, op: &ix::Operand) -> (Operand, Ty) {
        if let Some(t) = self.operand_scalar_ty(op) {
            let (v, _) = self.scalar(op);
            let Ty::Integer { bits, .. } = t else { panic!("a bitmask is an integer") };
            return (v, Ty::Integer { bits, signed: false });
        }
        let ty = self.operand_ty(op).expect("a typed operand");
        let t = Ty::Integer { bits: self.p.types.size(ty) * super::types::BYTE_BITS, signed: false };
        let at = self.memory(op);
        (self.load(t, at), t)
    }

    /// `simd_bitmask(v)`: one bit per mask element, into an unsigned integer or an array of bytes (the integer in the
    /// target's byte order).
    fn bitmask(&mut self, call: &Call) {
        let v = self.vector_of(&call.args[0]);
        let base = self.memory(&call.args[0]);
        let (ty, _) = self.place_ty(call.destination);
        let t = Ty::Integer { bits: self.p.types.size(ty) * super::types::BYTE_BITS, signed: false };
        let mut acc = word(0u8);
        for i in 0..v.count {
            let m = self.element_value(base, v, i);
            let truth = self.mask_true(v.ty, m);
            let bit = self.fresh();
            let k = self.bitmask_index(v.count, i);
            self.emit(Stmt::Ternary(bit, Op3::Select, Ty::Boolean, truth, word(1u128 << k), word(0u8)));
            acc = self.binary(Op2::Or, t, acc, Operand::Register(bit));
        }
        match self.p.types.scalar(ty) {
            Some(s) => {
                let r = self.fresh();
                self.emit(Stmt::Unary(r, Op1::Convert(s), t, acc));
                self.set_scalar(call.destination, Operand::Register(r));
            }
            None => {
                let at = self.place(call.destination);
                self.store(t, at.ptr, acc);
            }
        }
    }

    /// `simd_shuffle(x, y, indices)`: element `i` of the result is element `indices[i]` of the concatenation `x ++ y`.
    fn shuffle(&mut self, call: &Call) {
        let args = call.args;
        let v = self.vector_of(&args[0]);
        let (x, y) = (self.memory(&args[0]), self.memory(&args[1]));
        let index_ty = self.operand_ty(&args[2]).expect("typed indices");
        let indices = self.memory(&args[2]);
        let (index_elem, index_stride) = match &self.p.types.get(index_ty).kind {
            ix::TypeKind::Array { elem, .. } => (*elem, self.p.types.size(*elem)),
            _ => {
                let iv = self.vector(index_ty);
                (iv.elem, iv.stride)
            }
        };
        let it = self.p.types.scalar(index_elem).expect("shuffle indices are u32");
        let at = self.place(call.destination);
        let out = self.vector(at.ty);
        for i in 0..out.count {
            let ip = self.advance(indices, i * index_stride);
            let k = self.load(it, ip);
            let first = self.binary(Op2::Lt, it, k, word(v.count));
            let base = self.fresh();
            self.emit(Stmt::Ternary(base, Op3::Select, Ty::Boolean, first, x, y));
            let shifted = self.binary(Op2::Sub, it, k, word(v.count));
            let j = self.fresh();
            self.emit(Stmt::Ternary(j, Op3::Select, Ty::Boolean, first, k, shifted));
            let from = self.element_at(Operand::Register(base), v, Operand::Register(j), it);
            let e = self.load(v.ty, from);
            let to = self.element(at.ptr, out, i);
            self.store(out.ty, to, e);
        }
    }

    /// `gather(values, pointers, mask)`, `scatter(values, pointers, mask)`, `masked_load(mask, pointer, values)`,
    /// `masked_store(mask, pointer, values)`: each element whose mask is set is read from (written to) its pointer —
    /// `pointers[i]`, or `pointer` advanced by `i` elements — and only those, so each is behind a branch. A load's
    /// unset elements are `values`'. Ends the current block at the call's target.
    fn masked_memory(&mut self, op: &str, call: &Call) {
        let args = call.args;
        let (mask_arg, values_arg) = match op {
            "gather" | "scatter" => (2, 0),
            _ => (0, 2),
        };
        let m = self.vector_of(&args[mask_arg]);
        let v = self.vector_of(&args[values_arg]);
        let masks = self.memory(&args[mask_arg]);
        let values = self.memory(&args[values_arg]);
        let gathered = matches!(op, "gather" | "scatter");
        let (pointers, pointer) = if gathered {
            (Some(self.memory(&args[1])), None)
        } else {
            (None, Some(self.scalar(&args[1]).0))
        };
        let pv = gathered.then(|| self.vector_of(&args[1]));
        let loading = matches!(op, "gather" | "masked_load");
        let out = loading.then(|| self.place(call.destination).ptr);
        if let Some(o) = out {
            self.emit(Stmt::Copy(o, values, word(v.count * v.stride)));
        }
        for i in 0..v.count {
            let mask = self.element_value(masks, m, i);
            let truth = self.mask_true(m.ty, mask);
            let set = self.p.reserve();
            let next = self.p.reserve();
            self.finish(Term::Branch(truth, set, next));
            self.start(set);
            let p = match (pointers, pv, pointer) {
                (Some(ps), Some(pv), _) => self.element_value(ps, pv, i),
                (_, _, Some(p)) => self.element(p, v, i),
                _ => unreachable!("a pointer or pointers"),
            };
            match out {
                Some(o) => {
                    let e = self.load(v.ty, p);
                    let to = self.element(o, v, i);
                    self.store(v.ty, to, e);
                }
                None => {
                    let e = self.element_value(values, v, i);
                    self.store(v.ty, p, e);
                }
            }
            self.finish(Term::Goto(next));
            self.start(next);
        }
        let term = self.target(call.target);
        self.finish(term);
    }
}
