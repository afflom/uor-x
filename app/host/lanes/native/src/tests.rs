// Cross-checks between independent paths: the soft float against the hardware on binary32 and binary64, and the
// limb integers against the machine-word integers at the same bit counts. Inputs are random bit patterns, half of
// them drawn near the special exponents (zero, subnormal, infinity, NaN) where rounding goes wrong first.

use crate::lanes::{Lanes, Ty};
use crate::machine::{self, Hard};
use crate::nat::Nat;
use crate::ops;
use crate::rule::Op;
use crate::softfloat::{Format, Rounding};
use crate::wide::WideInt;

// SplitMix64, a small well-known generator; the seed is arbitrary.
struct Random(u64);
impl Random {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        z ^ (z >> 31)
    }
    // A float's bits with the exponent field often pushed to its extremes.
    fn float_bits<H: Hard>(&mut self) -> H {
        let r = self.next();
        let field_shift = H::FRACTION;
        let ones = (1u64 << H::EXPONENT) - 1;
        let fraction = r & ((1u64 << H::FRACTION) - 1);
        let field = match self.next() % 8 {
            0 => 0,
            1 => ones,
            2 => 1,
            3 => ones - 1,
            _ => self.next() & ones,
        };
        let sign = self.next() & 1;
        H::from_u64((sign << (H::EXPONENT + H::FRACTION)) | (field << field_shift) | fraction)
    }
}

const SAMPLES: usize = 20_000;

// The soft float (the model transcribed) against the hardware with NaN fix-up, op by op.
fn check_format<H: Hard>() {
    let f = Format { exponent: H::EXPONENT, fraction: H::FRACTION };
    let mut r = Random(u64::from(H::BITS));
    let a: Vec<H> = (0..SAMPLES).map(|_| r.float_bits::<H>()).collect();
    let b: Vec<H> = (0..SAMPLES).map(|_| r.float_bits::<H>()).collect();
    let c: Vec<H> = (0..SAMPLES).map(|_| r.float_bits::<H>()).collect();
    let nat = |x: H| Nat::from_u64(x.into());
    let all = Nat::ones(u64::from(H::BITS));
    for op in [Op::Add, Op::Sub, Op::Mul, Op::Div, Op::Rem, Op::Min, Op::Max, Op::CopySign, Op::Cmp] {
        let hard = machine::float_binary(op, &a, &b);
        for i in 0..SAMPLES {
            let (x, y) = (nat(a[i]), nat(b[i]));
            let soft = match op {
                Op::Add => f.canonical(f.add(&x, &y)),
                Op::Sub => f.canonical(f.sub(&x, &y)),
                Op::Mul => f.canonical(f.mul(&x, &y)),
                Op::Div => f.canonical(f.div(&x, &y)),
                Op::Rem => f.canonical(f.rem(&x, &y)),
                Op::Min => f.canonical(f.minimum(&x, &y)),
                Op::Max => f.canonical(f.maximum(&x, &y)),
                Op::CopySign => f.copy_sign(&x, &y),
                _ => if x == y { Nat::zero() } else if f.below(&x, &y) { all.clone() } else { Nat::from_u64(1) },
            };
            assert_eq!(soft, nat(hard[i]), "{op:?} {:x} {:x}", a[i].into(), b[i].into());
        }
    }
    for op in [Op::Eq, Op::Ne, Op::Lt, Op::Le, Op::Gt, Op::Ge] {
        let hard = machine::float_truth(op, &a, &b);
        for i in 0..SAMPLES {
            let (x, y) = (nat(a[i]), nat(b[i]));
            let soft = match op {
                Op::Eq => f.eq(&x, &y),
                Op::Ne => !f.eq(&x, &y),
                Op::Lt => f.lt(&x, &y),
                Op::Le => f.le(&x, &y),
                Op::Gt => f.lt(&y, &x),
                _ => f.le(&y, &x),
            };
            assert_eq!(u8::from(soft), hard[i], "{op:?} {:x} {:x}", a[i].into(), b[i].into());
        }
    }
    for (op, mode) in [(Op::Ceil, Some(Rounding::Up)), (Op::Floor, Some(Rounding::Down)), (Op::Trunc, Some(Rounding::TowardZero)), (Op::Nearest, Some(Rounding::TiesEven)), (Op::Sqrt, None), (Op::Neg, None), (Op::Abs, None)] {
        let hard = machine::float_unary(op, &a);
        for i in 0..SAMPLES {
            let x = nat(a[i]);
            let soft = match (op, mode) {
                (_, Some(mode)) => f.canonical(f.integral(mode, &x)),
                (Op::Sqrt, _) => f.canonical(f.sqrt(&x)),
                (Op::Neg, _) => f.neg(&x),
                _ => f.abs(&x),
            };
            assert_eq!(soft, nat(hard[i]), "{op:?} {:x}", a[i].into());
        }
    }
    let hard = machine::float_fma(&a, &b, &c);
    for i in 0..SAMPLES {
        assert_eq!(f.canonical(f.fma(&nat(a[i]), &nat(b[i]), &nat(c[i]))), nat(hard[i]), "fma {:x} {:x} {:x}", a[i].into(), b[i].into(), c[i].into());
    }
    // Products near each other's negation, where fma's single rounding shows.
    let near: Vec<H> = (0..SAMPLES).map(|i| H::from_u64(Into::<u64>::into(hard[i]) ^ Into::<u64>::into(H::SIGN))).collect();
    let fused = machine::float_fma(&a, &b, &near);
    for i in 0..SAMPLES {
        assert_eq!(f.canonical(f.fma(&nat(a[i]), &nat(b[i]), &nat(near[i]))), nat(fused[i]), "fma near {:x} {:x}", a[i].into(), b[i].into());
    }
}

#[test]
fn soft_float_matches_binary32() {
    check_format::<u32>();
}

#[test]
fn soft_float_matches_binary64() {
    check_format::<u64>();
}

// Conversions: the fast paths against the model's conversions.
#[test]
fn conversions_match_soft() {
    let mut r = Random(2);
    let f32_ty = Ty::Float { exponent: <u32 as Hard>::EXPONENT, fraction: <u32 as Hard>::FRACTION };
    let f64_ty = Ty::Float { exponent: <u64 as Hard>::EXPONENT, fraction: <u64 as Hard>::FRACTION };
    let a32: Vec<u32> = (0..SAMPLES).map(|_| r.float_bits::<u32>()).collect();
    let a64: Vec<u64> = (0..SAMPLES).map(|_| r.float_bits::<u64>()).collect();
    let f32f = Format { exponent: <u32 as Hard>::EXPONENT, fraction: <u32 as Hard>::FRACTION };
    let f64f = Format { exponent: <u64 as Hard>::EXPONENT, fraction: <u64 as Hard>::FRACTION };
    let narrowed = ops::convert(f64_ty, f32_ty, &Lanes::W64(a64.clone()));
    let widened = ops::convert(f32_ty, f64_ty, &Lanes::W32(a32.clone()));
    for i in 0..SAMPLES {
        assert_eq!(narrowed.get(i), f32f.canonical(f32f.convert_from(&f64f, &Nat::from_u64(a64[i]))), "f64->f32 {:x}", a64[i]);
        assert_eq!(widened.get(i), f64f.canonical(f64f.convert_from(&f32f, &Nat::from_u64(u64::from(a32[i])))), "f32->f64 {:x}", a32[i]);
    }
    for bits in [1, 7, 8, 12, 31, 32, 33, 63, 64] {
        for signed in [false, true] {
            let to = Ty::Int { bits, signed };
            let hard = ops::convert(f64_ty, to, &Lanes::W64(a64.clone()));
            for i in 0..SAMPLES {
                let x = Nat::from_u64(a64[i]);
                let soft = if signed { f64f.to_int(u64::from(bits), &x) } else { f64f.to_nat(u64::from(bits), &x) };
                assert_eq!(hard.get(i), soft, "f64 {:x} -> {}", a64[i], to.key());
            }
            let ints: Vec<u64> = (0..SAMPLES).map(|_| r.next() & (u64::MAX >> (u64::BITS - bits))).collect();
            let from = ops::convert(Ty::Int { bits: u64::BITS, signed: false }, to, &Lanes::W64(ints));
            let hard = ops::convert(to, f32_ty, &from);
            for i in 0..SAMPLES {
                let v = from.get(i);
                let soft = if signed { f32f.of_int(u64::from(bits), &v) } else { f32f.of_nat(&v) };
                assert_eq!(hard.get(i), soft, "{} {:?} -> f32", to.key(), v);
            }
        }
    }
}

// Limb integers (the model's intBinary/intUnary) at machine bit counts against the machine words.
#[test]
fn wide_matches_machine() {
    let mut r = Random(3);
    for bits in [1u32, 5, 8, 12, 16, 33, 64] {
        for signed in [false, true] {
            let mask = u64::MAX >> (u64::BITS - bits);
            // Small values and extremes turn up often, so division, shifts and overflow see 0, 1, -1, MIN and MAX.
            let mut pick = || match r.next() % 4 {
                0 => [0, 1, mask, mask >> 1, (mask >> 1) + 1][(r.next() % 5) as usize] & mask,
                _ => r.next() & mask,
            };
            let a: Vec<u64> = (0..SAMPLES).map(|_| pick()).collect();
            let b: Vec<u64> = (0..SAMPLES).map(|_| pick()).collect();
            let c: Vec<u64> = (0..SAMPLES).map(|_| pick()).collect();
            let w = WideInt { bits: u64::from(bits), signed };
            let n = Nat::from_u64;
            for op in [Op::Add, Op::Sub, Op::Mul, Op::Div, Op::Rem, Op::Min, Op::Max, Op::And, Op::Or, Op::Xor, Op::Shl, Op::Shr, Op::Rotl, Op::Rotr, Op::CopySign, Op::Cmp, Op::Pow] {
                let hard = machine::int_binary(op, bits, signed, &a, &b);
                for i in 0..SAMPLES {
                    assert_eq!(n(hard[i]), w.binary(op, &n(a[i]), &n(b[i])), "{op:?} {bits} {signed} {} {}", a[i], b[i]);
                }
            }
            for op in [Op::Eq, Op::Ne, Op::Lt, Op::Le, Op::Gt, Op::Ge, Op::AddOverflows, Op::SubOverflows, Op::MulOverflows] {
                let hard = machine::int_truth(op, bits, signed, &a, &b);
                for i in 0..SAMPLES {
                    assert_eq!(n(u64::from(hard[i])), w.binary(op, &n(a[i]), &n(b[i])), "{op:?} {bits} {signed} {} {}", a[i], b[i]);
                }
            }
            for op in [Op::Not, Op::Neg, Op::Abs, Op::Popcount, Op::LeadingZeros, Op::TrailingZeros, Op::SwapBytes, Op::ReverseBits, Op::Succ, Op::Pred, Op::Sqrt, Op::Nearest] {
                let hard = machine::int_unary(op, bits, signed, &a);
                for i in 0..SAMPLES {
                    assert_eq!(n(hard[i]), w.unary(op, &n(a[i])), "{op:?} {bits} {signed} {}", a[i]);
                }
            }
            let hard = machine::int_fma(bits, &a, &b, &c);
            for i in 0..SAMPLES {
                assert_eq!(n(hard[i]), w.fma(&n(a[i]), &n(b[i]), &n(c[i])), "fma {bits}");
            }
        }
    }
}
