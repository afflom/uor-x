// The hot loops: whole-strip element loops for integers held in a machine word (u8, u16, u32, u64) and for the
// hardware float formats (binary32, binary64). Each loop is a plain zip over slices with no branch that depends on
// anything but the element, so LLVM vectorizes it; `lanes1`/`lanes2`/`lanes3` compile it inside a #[target_feature]
// function for the CPU's widest level (AVX-512 on this machine), chosen at run time.
//
// An integer of `bits` bits lives in the low bits of its word, the rest zero. `shift` = word bits - type bits. A
// signed view sign-extends the low bits ((x << shift) as signed >> shift); every result is masked back to `bits`.

use crate::rule::Op;
use crate::width::{Level, level};
use std::ops::{BitAnd, BitOr, BitXor, Not};

pub trait Word:
    Copy
    + Default
    + Eq
    + Ord
    + Send
    + Sync
    + 'static
    + BitAnd<Output = Self>
    + BitOr<Output = Self>
    + BitXor<Output = Self>
    + Not<Output = Self>
    + Into<u64>
{
    const BITS: u32;
    const ZERO: Self;
    const MAX: Self;
    // The low bits of v.
    fn from_u64(v: u64) -> Self;
    fn wadd(self, o: Self) -> Self;
    fn wsub(self, o: Self) -> Self;
    fn wmul(self, o: Self) -> Self;
    fn wneg(self) -> Self;
    fn udiv(self, o: Self) -> Self;
    fn urem(self, o: Self) -> Self;
    // Shifts by an amount below BITS.
    fn shl(self, n: u32) -> Self;
    fn shr(self, n: u32) -> Self;
    fn ones(self) -> u32;
    fn lz(self) -> u32;
    fn tz(self) -> u32;
    fn swap(self) -> Self;
    fn reverse(self) -> Self;
    // Signed views of the low (BITS - shift) bits.
    fn s_lt(self, o: Self, shift: u32) -> bool;
    fn s_div(self, o: Self, shift: u32) -> Self;
    fn s_rem(self, o: Self, shift: u32) -> Self;
    fn s_shr(self, n: u32, shift: u32) -> Self;
    fn s_abs(self, shift: u32) -> Self;
    fn s_i64(self, shift: u32) -> i64;
}

macro_rules! word {
    ($u:ty, $s:ty) => {
        impl Word for $u {
            const BITS: u32 = <$u>::BITS;
            const ZERO: $u = 0;
            const MAX: $u = <$u>::MAX;
            #[inline(always)]
            fn from_u64(v: u64) -> $u {
                v as $u
            }
            #[inline(always)]
            fn wadd(self, o: $u) -> $u {
                self.wrapping_add(o)
            }
            #[inline(always)]
            fn wsub(self, o: $u) -> $u {
                self.wrapping_sub(o)
            }
            #[inline(always)]
            fn wmul(self, o: $u) -> $u {
                self.wrapping_mul(o)
            }
            #[inline(always)]
            fn wneg(self) -> $u {
                self.wrapping_neg()
            }
            #[inline(always)]
            fn udiv(self, o: $u) -> $u {
                self / o
            }
            #[inline(always)]
            fn urem(self, o: $u) -> $u {
                self % o
            }
            #[inline(always)]
            fn shl(self, n: u32) -> $u {
                self.wrapping_shl(n)
            }
            #[inline(always)]
            fn shr(self, n: u32) -> $u {
                self.wrapping_shr(n)
            }
            #[inline(always)]
            fn ones(self) -> u32 {
                self.count_ones()
            }
            #[inline(always)]
            fn lz(self) -> u32 {
                self.leading_zeros()
            }
            #[inline(always)]
            fn tz(self) -> u32 {
                self.trailing_zeros()
            }
            #[inline(always)]
            fn swap(self) -> $u {
                self.swap_bytes()
            }
            #[inline(always)]
            fn reverse(self) -> $u {
                self.reverse_bits()
            }
            #[inline(always)]
            fn s_lt(self, o: $u, shift: u32) -> bool {
                ((self << shift) as $s >> shift) < ((o << shift) as $s >> shift)
            }
            #[inline(always)]
            fn s_div(self, o: $u, shift: u32) -> $u {
                (((self << shift) as $s >> shift).wrapping_div((o << shift) as $s >> shift)) as $u
            }
            #[inline(always)]
            fn s_rem(self, o: $u, shift: u32) -> $u {
                (((self << shift) as $s >> shift).wrapping_rem((o << shift) as $s >> shift)) as $u
            }
            #[inline(always)]
            fn s_shr(self, n: u32, shift: u32) -> $u {
                ((self << shift) as $s >> (shift + n)) as $u
            }
            #[inline(always)]
            fn s_abs(self, shift: u32) -> $u {
                ((self << shift) as $s >> shift).wrapping_abs() as $u
            }
            #[inline(always)]
            fn s_i64(self, shift: u32) -> i64 {
                ((self << shift) as $s >> shift) as i64
            }
        }
    };
}
word!(u8, i8);
word!(u16, i16);
word!(u32, i32);
word!(u64, i64);

// The loop shapes every kernel uses: one output per element, written in order into a buffer of the strip's length.
// Plain zips over slices with nothing but the element in the body, which LLVM vectorizes.
#[inline(always)]
pub fn map1<A: Copy, O: Copy + Default>(a: &[A], f: impl Fn(A) -> O) -> Vec<O> {
    let mut out = vec![O::default(); a.len()];
    for (o, &x) in out.iter_mut().zip(a) {
        *o = f(x);
    }
    out
}
#[inline(always)]
pub fn map2<A: Copy, B: Copy, O: Copy + Default>(a: &[A], b: &[B], f: impl Fn(A, B) -> O) -> Vec<O> {
    assert_eq!(a.len(), b.len(), "operands of one strip differ in length");
    let mut out = vec![O::default(); a.len()];
    for ((o, &x), &y) in out.iter_mut().zip(a).zip(b) {
        *o = f(x, y);
    }
    out
}
#[inline(always)]
pub fn map3<A: Copy, B: Copy, C: Copy, O: Copy + Default>(a: &[A], b: &[B], c: &[C], f: impl Fn(A, B, C) -> O) -> Vec<O> {
    assert!(a.len() == b.len() && b.len() == c.len(), "operands of one strip differ in length");
    let mut out = vec![O::default(); a.len()];
    for (((o, &x), &y), &z) in out.iter_mut().zip(a).zip(b).zip(c) {
        *o = f(x, y, z);
    }
    out
}

// Multiversioning: `lanesN` runs `mapN` compiled for the widest instruction level the CPU has, picked at run time.
// Each level's copy is a #[target_feature] function whose body is the #[inline(always)] loop, with the per-element
// closure (small, so always inlined) inside it; LLVM vectorizes the loop for that level's registers.
macro_rules! multiversion {
    ($name:ident = $inner:ident <$($g:ident),*> ($($arg:ident : $t:ty),*) -> $r:ty) => {
        #[inline(always)]
        pub fn $name<$($g: Copy),*, O: Copy + Default>($($arg: $t),*) -> $r {
            #[cfg(target_arch = "x86_64")]
            #[target_feature(enable = "avx512f,avx512bw")]
            fn avx512<$($g: Copy),*, O: Copy + Default>($($arg: $t),*) -> $r {
                $inner($($arg),*)
            }
            #[cfg(target_arch = "x86_64")]
            #[target_feature(enable = "avx2")]
            fn avx2<$($g: Copy),*, O: Copy + Default>($($arg: $t),*) -> $r {
                $inner($($arg),*)
            }
            #[cfg(target_arch = "aarch64")]
            #[target_feature(enable = "sve")]
            fn sve<$($g: Copy),*, O: Copy + Default>($($arg: $t),*) -> $r {
                $inner($($arg),*)
            }
            match level() {
                // SAFETY: each arm runs only when its features were detected.
                #[cfg(target_arch = "x86_64")]
                Level::Avx512 => unsafe { avx512($($arg),*) },
                #[cfg(target_arch = "x86_64")]
                Level::Avx2 => unsafe { avx2($($arg),*) },
                #[cfg(target_arch = "aarch64")]
                Level::Sve => unsafe { sve($($arg),*) },
                Level::Base => $inner($($arg),*),
            }
        }
    };
}
multiversion!(lanes1 = map1<A>(a: &[A], f: impl Fn(A) -> O) -> Vec<O>);
multiversion!(lanes2 = map2<A, B>(a: &[A], b: &[B], f: impl Fn(A, B) -> O) -> Vec<O>);
multiversion!(lanes3 = map3<A, B, C>(a: &[A], b: &[B], c: &[C], f: impl Fn(A, B, C) -> O) -> Vec<O>);

// out[j] = column[indices[j]]. The bounds are checked once for the whole strip, so the loop body is a bare indexed
// load, which LLVM turns into vector gathers (vpgatherqd / vpgatherqq on AVX-512).
#[inline(always)]
fn gather_loop<W: Copy + Default>(column: &[W], indices: &[usize]) -> Vec<W> {
    let mut out = vec![W::default(); indices.len()];
    for (o, &i) in out.iter_mut().zip(indices) {
        // SAFETY: every index was checked against the column's length below.
        *o = unsafe { *column.get_unchecked(i) };
    }
    out
}

pub fn gather<W: Copy + Default>(column: &[W], indices: &[usize]) -> Vec<W> {
    assert!(indices.iter().all(|&i| i < column.len()), "a gather index is past its column");
    #[cfg(target_arch = "x86_64")]
    #[target_feature(enable = "avx512f,avx512bw")]
    fn avx512<W: Copy + Default>(column: &[W], indices: &[usize]) -> Vec<W> {
        gather_loop(column, indices)
    }
    #[cfg(target_arch = "x86_64")]
    #[target_feature(enable = "avx2")]
    fn avx2<W: Copy + Default>(column: &[W], indices: &[usize]) -> Vec<W> {
        gather_loop(column, indices)
    }
    #[cfg(target_arch = "aarch64")]
    #[target_feature(enable = "sve")]
    fn sve<W: Copy + Default>(column: &[W], indices: &[usize]) -> Vec<W> {
        gather_loop(column, indices)
    }
    match level() {
        // SAFETY: each arm runs only when its features were detected.
        #[cfg(target_arch = "x86_64")]
        Level::Avx512 => unsafe { avx512(column, indices) },
        #[cfg(target_arch = "x86_64")]
        Level::Avx2 => unsafe { avx2(column, indices) },
        #[cfg(target_arch = "aarch64")]
        Level::Sve => unsafe { sve(column, indices) },
        Level::Base => gather_loop(column, indices),
    }
}

// The mask of a type's bits within its word, and the word bits above them.
#[inline(always)]
fn low<W: Word>(bits: u32) -> (W, u32) {
    let shift = W::BITS - bits;
    (W::MAX.shr(shift), shift)
}

#[inline(always)]
fn truth(b: bool) -> u8 {
    u8::from(b)
}

// Op2 on integers held in a machine word (Ops.intBinary), except the truth-valued ones (`int_truth`).
pub fn int_binary<W: Word>(op: Op, bits: u32, signed: bool, a: &[W], b: &[W]) -> Vec<W> {
    let (mask, shift) = low::<W>(bits);
    let one = W::from_u64(1);
    // A shift amount is the right operand modulo the type's bits.
    let amounts = |b: &[W]| -> Vec<W> {
        if bits.is_power_of_two() {
            let m = W::from_u64(u64::from(bits) - 1);
            lanes1(b, |y| y & m)
        } else {
            let n = W::from_u64(u64::from(bits));
            lanes1(b, |y| y.urem(n))
        }
    };
    let amount = |k: W| -> u32 { Into::<u64>::into(k) as u32 };
    match op {
        Op::Add => lanes2(a, b, |x, y| x.wadd(y) & mask),
        Op::Sub => lanes2(a, b, |x, y| x.wsub(y) & mask),
        Op::Mul => lanes2(a, b, |x, y| x.wmul(y) & mask),
        // Total division: x div 0 = all ones, x rem 0 = x; signed MIN div -1 wraps to MIN and MIN rem -1 is 0. In
        // `bits` bits, -1 is the mask itself.
        Op::Div if signed => lanes2(a, b, |x, y| {
            if y == W::ZERO {
                mask
            } else if y == mask {
                x.wneg() & mask
            } else {
                x.s_div(y, shift) & mask
            }
        }),
        Op::Div => lanes2(a, b, |x, y| if y == W::ZERO { mask } else { x.udiv(y) }),
        Op::Rem if signed => lanes2(a, b, |x, y| {
            if y == W::ZERO {
                x
            } else if y == mask {
                W::ZERO
            } else {
                x.s_rem(y, shift) & mask
            }
        }),
        Op::Rem => lanes2(a, b, |x, y| if y == W::ZERO { x } else { x.urem(y) }),
        Op::Min if signed => lanes2(a, b, |x, y| if y.s_lt(x, shift) { y } else { x }),
        Op::Min => lanes2(a, b, |x, y| if y < x { y } else { x }),
        Op::Max if signed => lanes2(a, b, |x, y| if x.s_lt(y, shift) { y } else { x }),
        Op::Max => lanes2(a, b, |x, y| if x < y { y } else { x }),
        Op::And => lanes2(a, b, |x, y| x & y & mask),
        Op::Or => lanes2(a, b, |x, y| (x | y) & mask),
        Op::Xor => lanes2(a, b, |x, y| (x ^ y) & mask),
        Op::Shl => lanes2(a, &amounts(b), |x, k| x.shl(amount(k)) & mask),
        Op::Shr if signed => lanes2(a, &amounts(b), |x, k| x.s_shr(amount(k), shift) & mask),
        Op::Shr => lanes2(a, &amounts(b), |x, k| x.shr(amount(k))),
        // Rotations within `bits`; every shift stays below the word's bits ((x >> 1) >> (bits - 1 - k) is x >> (bits
        // - k), which is zero for k = 0).
        Op::Rotl => lanes2(a, &amounts(b), |x, k| (x.shl(amount(k)) | x.shr(1).shr(bits - 1 - amount(k))) & mask),
        Op::Rotr => lanes2(a, &amounts(b), |x, k| (x.shr(amount(k)) | x.shl(1).shl(bits - 1 - amount(k))) & mask),
        Op::CopySign => a.to_vec(),
        // base^exponent mod 2^bits by square-and-multiply over the exponent's `bits` bits (Ops.powerBits).
        Op::Pow => lanes2(a, b, |x, y| {
            let (mut base, mut exponent, mut acc) = (x, y, one & mask);
            for _ in 0..bits {
                if exponent & one != W::ZERO {
                    acc = acc.wmul(base) & mask;
                }
                base = base.wmul(base) & mask;
                exponent = exponent.shr(1);
            }
            acc
        }),
        // -1 (all ones), 0 or 1 in the operand's type.
        Op::Cmp if signed => lanes2(a, b, |x, y| if x == y { W::ZERO } else if x.s_lt(y, shift) { mask } else { one }),
        Op::Cmp => lanes2(a, b, |x, y| if x == y { W::ZERO } else if x < y { mask } else { one }),
        _ => unreachable!("{op:?} is not an integer Op2 with a word result"),
    }
}

// The truth-valued Op2s on integers: comparisons and the overflow flags of add, sub and mul.
pub fn int_truth<W: Word>(op: Op, bits: u32, signed: bool, a: &[W], b: &[W]) -> Vec<u8> {
    let (mask, shift) = low::<W>(bits);
    // Exact results of a word-sized op fit i128, so the overflow flags compare against the type's range there.
    let min = -(1i128 << (bits - 1));
    let max = (1i128 << (bits - 1)) - 1;
    let top = i128::from(Into::<u64>::into(mask));
    let wide = |x: W| -> i128 { if signed { i128::from(x.s_i64(shift)) } else { i128::from(Into::<u64>::into(x)) } };
    let outside = |v: i128| -> bool { if signed { v < min || v > max } else { v < 0 || v > top } };
    match (op, signed) {
        (Op::Eq, _) => lanes2(a, b, |x, y| truth(x == y)),
        (Op::Ne, _) => lanes2(a, b, |x, y| truth(x != y)),
        (Op::Lt, true) => lanes2(a, b, |x, y| truth(x.s_lt(y, shift))),
        (Op::Le, true) => lanes2(a, b, |x, y| truth(!y.s_lt(x, shift))),
        (Op::Gt, true) => lanes2(a, b, |x, y| truth(y.s_lt(x, shift))),
        (Op::Ge, true) => lanes2(a, b, |x, y| truth(!x.s_lt(y, shift))),
        (Op::Lt, false) => lanes2(a, b, |x, y| truth(x < y)),
        (Op::Le, false) => lanes2(a, b, |x, y| truth(x <= y)),
        (Op::Gt, false) => lanes2(a, b, |x, y| truth(x > y)),
        (Op::Ge, false) => lanes2(a, b, |x, y| truth(x >= y)),
        (Op::AddOverflows, _) => lanes2(a, b, |x, y| truth(outside(wide(x) + wide(y)))),
        (Op::SubOverflows, _) => lanes2(a, b, |x, y| truth(outside(wide(x) - wide(y)))),
        (Op::MulOverflows, _) => lanes2(a, b, |x, y| truth(wide(x).checked_mul(wide(y)).is_none_or(outside))),
        _ => unreachable!("{op:?} is not a truth-valued Op2"),
    }
}

// Op1 on integers held in a machine word (Ops.intUnary).
pub fn int_unary<W: Word>(op: Op, bits: u32, signed: bool, a: &[W]) -> Vec<W> {
    let (mask, shift) = low::<W>(bits);
    // swapBytes reverses the low bytesFor(bits) bytes; the result is as wide as those bytes.
    let byte_shift = W::BITS - bits.div_ceil(u8::BITS) * u8::BITS;
    match op {
        Op::Not => lanes1(a, |x| !x & mask),
        Op::Neg => lanes1(a, |x| x.wneg() & mask),
        // abs changes only a negative signed value, and wraps: abs MIN = MIN.
        Op::Abs if signed => lanes1(a, |x| x.s_abs(shift) & mask),
        Op::Abs => a.to_vec(),
        Op::Popcount => lanes1(a, |x| W::from_u64(u64::from((x & mask).ones()))),
        Op::LeadingZeros => lanes1(a, |x| W::from_u64(u64::from(x.lz().saturating_sub(shift)))),
        // trailingZeros of zero is the type's bits.
        Op::TrailingZeros => lanes1(a, |x| W::from_u64(u64::from(x.tz().min(bits)))),
        Op::SwapBytes => lanes1(a, |x| x.swap().shr(byte_shift)),
        Op::ReverseBits => lanes1(a, |x| x.reverse().shr(shift)),
        Op::Succ => lanes1(a, |x| x.wadd(W::from_u64(1)) & mask),
        Op::Pred => lanes1(a, |x| x.wsub(W::from_u64(1)) & mask),
        // The rounding ops leave an integer as it is.
        Op::Sqrt | Op::Ceil | Op::Floor | Op::Trunc | Op::Nearest => a.to_vec(),
        _ => unreachable!("{op:?} is not an integer Op1"),
    }
}

// fma on integers: wrap(a * b + c).
pub fn int_fma<W: Word>(bits: u32, a: &[W], b: &[W], c: &[W]) -> Vec<W> {
    let (mask, _) = low::<W>(bits);
    lanes3(a, b, c, |x, y, z| x.wmul(y).wadd(z) & mask)
}

// b where the condition is not zero, else c.
pub fn select<W: Copy + Default>(condition: &[u8], then: &[W], otherwise: &[W]) -> Vec<W> {
    lanes3(condition, then, otherwise, |m, t, e| if m != 0 { t } else { e })
}

// A hardware float format and the word that holds its bits.
pub trait Hard: Word {
    type F: Copy + PartialOrd + std::ops::Add<Output = Self::F> + std::ops::Sub<Output = Self::F> + std::ops::Mul<Output = Self::F> + std::ops::Div<Output = Self::F> + std::ops::Rem<Output = Self::F>;
    // Fraction bits (the significand's stored bits) and exponent bits, from the float type itself.
    const FRACTION: u32;
    const EXPONENT: u32;
    // The sign bit, and the canonical quiet NaN: sign 0, exponent all ones, top fraction bit 1, the rest 0.
    const SIGN: Self;
    const CANONICAL_NAN: Self;
    fn to_f(self) -> Self::F;
    fn from_f(f: Self::F) -> Self;
    fn is_nan(f: Self::F) -> bool;
    fn sqrt(f: Self::F) -> Self::F;
    fn ceil(f: Self::F) -> Self::F;
    fn floor(f: Self::F) -> Self::F;
    fn trunc(f: Self::F) -> Self::F;
    fn nearest(f: Self::F) -> Self::F;
    fn fma(a: Self::F, b: Self::F, c: Self::F) -> Self::F;
}

macro_rules! hard {
    ($u:ty, $f:ty) => {
        impl Hard for $u {
            type F = $f;
            const FRACTION: u32 = <$f>::MANTISSA_DIGITS - 1;
            const EXPONENT: u32 = <$u>::BITS - 1 - Self::FRACTION;
            const SIGN: $u = 1 << (<$u>::BITS - 1);
            const CANONICAL_NAN: $u = (!Self::SIGN & !((1 << Self::FRACTION) - 1)) | (1 << (Self::FRACTION - 1));
            #[inline(always)]
            fn to_f(self) -> $f {
                <$f>::from_bits(self)
            }
            #[inline(always)]
            fn from_f(f: $f) -> $u {
                f.to_bits()
            }
            #[inline(always)]
            fn is_nan(f: $f) -> bool {
                f.is_nan()
            }
            #[inline(always)]
            fn sqrt(f: $f) -> $f {
                f.sqrt()
            }
            #[inline(always)]
            fn ceil(f: $f) -> $f {
                f.ceil()
            }
            #[inline(always)]
            fn floor(f: $f) -> $f {
                f.floor()
            }
            #[inline(always)]
            fn trunc(f: $f) -> $f {
                f.trunc()
            }
            #[inline(always)]
            fn nearest(f: $f) -> $f {
                f.round_ties_even()
            }
            #[inline(always)]
            fn fma(a: $f, b: $f, c: $f) -> $f {
                a.mul_add(b, c)
            }
        }
    };
}
hard!(u32, f32);
hard!(u64, f64);

// A result's bits, with any NaN replaced by the canonical one (x86 and ARM produce different NaN payloads).
#[inline(always)]
fn fix<H: Hard>(f: H::F) -> H {
    if H::is_nan(f) { H::CANONICAL_NAN } else { H::from_f(f) }
}

// A total-order key in the word: IEEE totalOrder as an unsigned comparison, which is Float.floatBelow (-0 below +0,
// negative NaNs lowest, positive NaNs highest).
#[inline(always)]
fn order_key<H: Hard>(x: H) -> H {
    if x & H::SIGN != H::ZERO { !x } else { x | H::SIGN }
}

// Op2 on a hardware float with a word result (Ops.floatBinary); bit ops are routed to the integer loops instead.
pub fn float_binary<H: Hard>(op: Op, a: &[H], b: &[H]) -> Vec<H> {
    let one = H::from_u64(1);
    let all = H::MAX;
    match op {
        Op::Add => lanes2(a, b, |x, y| fix::<H>(x.to_f() + y.to_f())),
        Op::Sub => lanes2(a, b, |x, y| fix::<H>(x.to_f() - y.to_f())),
        Op::Mul => lanes2(a, b, |x, y| fix::<H>(x.to_f() * y.to_f())),
        Op::Div => lanes2(a, b, |x, y| fix::<H>(x.to_f() / y.to_f())),
        // The remainder of truncated division (fmod), exact.
        Op::Rem => lanes2(a, b, |x, y| fix::<H>(x.to_f() % y.to_f())),
        // IEEE 754-2019 minimum and maximum: a NaN operand gives NaN, otherwise the order of floatBelow.
        Op::Min => lanes2(a, b, |x, y| {
            if H::is_nan(x.to_f()) || H::is_nan(y.to_f()) {
                H::CANONICAL_NAN
            } else if order_key(x) < order_key(y) {
                x
            } else {
                y
            }
        }),
        Op::Max => lanes2(a, b, |x, y| {
            if H::is_nan(x.to_f()) || H::is_nan(y.to_f()) {
                H::CANONICAL_NAN
            } else if order_key(y) < order_key(x) {
                x
            } else {
                y
            }
        }),
        Op::CopySign => lanes2(a, b, |x, y| (x & !H::SIGN) | (y & H::SIGN)),
        // -1 (all ones), 0 or 1 in the float's width; equal bits are 0.
        Op::Cmp => lanes2(a, b, |x, y| if x == y { H::ZERO } else if order_key(x) < order_key(y) { all } else { one }),
        _ => unreachable!("{op:?} is not a float Op2 with a word result"),
    }
}

// The truth-valued Op2s on a hardware float: false on NaN except ne; the overflow flags are always 0 on floats.
pub fn float_truth<H: Hard>(op: Op, a: &[H], b: &[H]) -> Vec<u8> {
    match op {
        Op::Eq => lanes2(a, b, |x, y| truth(x.to_f() == y.to_f())),
        Op::Ne => lanes2(a, b, |x, y| truth(x.to_f() != y.to_f())),
        Op::Lt => lanes2(a, b, |x, y| truth(x.to_f() < y.to_f())),
        Op::Le => lanes2(a, b, |x, y| truth(x.to_f() <= y.to_f())),
        Op::Gt => lanes2(a, b, |x, y| truth(x.to_f() > y.to_f())),
        Op::Ge => lanes2(a, b, |x, y| truth(x.to_f() >= y.to_f())),
        Op::AddOverflows | Op::SubOverflows | Op::MulOverflows => vec![0; a.len()],
        _ => unreachable!("{op:?} is not a truth-valued Op2"),
    }
}

// Op1 on a hardware float (Ops.floatUnary). neg and abs are sign-bit ops: a NaN keeps its payload.
pub fn float_unary<H: Hard>(op: Op, a: &[H]) -> Vec<H> {
    match op {
        Op::Neg => lanes1(a, |x| x ^ H::SIGN),
        Op::Abs => lanes1(a, |x| x & !H::SIGN),
        Op::Sqrt => lanes1(a, |x| fix::<H>(H::sqrt(x.to_f()))),
        Op::Ceil => lanes1(a, |x| fix::<H>(H::ceil(x.to_f()))),
        Op::Floor => lanes1(a, |x| fix::<H>(H::floor(x.to_f()))),
        Op::Trunc => lanes1(a, |x| fix::<H>(H::trunc(x.to_f()))),
        Op::Nearest => lanes1(a, |x| fix::<H>(H::nearest(x.to_f()))),
        _ => unreachable!("{op:?} is not a float Op1"),
    }
}

// fma on a hardware float: one rounding, NaN canonical.
pub fn float_fma<H: Hard>(a: &[H], b: &[H], c: &[H]) -> Vec<H> {
    lanes3(a, b, c, |x, y, z| fix::<H>(H::fma(x.to_f(), y.to_f(), z.to_f())))
}
