// Ops on whole strips, as lanes/src/Ops.lex.tex defines each (op, type) pair: the hot loops for integers in a machine
// word and for binary32/binary64 (machine.rs), limbs for wider integers (wide.rs), and the model's own float
// arithmetic for every other format (softfloat.rs). Operands arrive already in the storage of the type they are read
// as (a narrower word zero-extended).

use crate::lanes::{Lanes, Storage, Ty};
use crate::machine::{self, Hard, Word, lanes1};
use crate::nat::Nat;
use crate::rule::Op;
use crate::softfloat::{Format, Rounding};
use crate::wide::WideInt;
use crate::{each_word, map_word};

// Which hardware format, if any, a float type is.
#[derive(Clone, Copy, PartialEq, Eq)]
enum HardFormat {
    Binary32,
    Binary64,
}

fn hard_format(exponent: u32, fraction: u32) -> Option<HardFormat> {
    if exponent == <u32 as Hard>::EXPONENT && fraction == <u32 as Hard>::FRACTION {
        Some(HardFormat::Binary32)
    } else if exponent == <u64 as Hard>::EXPONENT && fraction == <u64 as Hard>::FRACTION {
        Some(HardFormat::Binary64)
    } else {
        None
    }
}

// The view an op takes of a type: a float's bit ops read it as an unsigned integer of its width, and a boolean is
// an unsigned one-bit integer.
fn view(op: Op, ty: Ty) -> Ty {
    match ty {
        Ty::Float { .. } if op.on_float_bits() => Ty::Int { bits: ty.bits(), signed: false },
        Ty::Boolean => Ty::Int { bits: 1, signed: false },
        _ => ty,
    }
}

fn truths(bools: impl Iterator<Item = bool>) -> Lanes {
    Lanes::W8(bools.map(u8::from).collect())
}

// An Op2 on operands read as `ty`. A truth-valued op gives booleans (one byte each, 0 or 1).
pub fn binary(op: Op, ty: Ty, a: &Lanes, b: &Lanes) -> Lanes {
    assert_eq!(a.len(), b.len(), "operands of one strip differ in length");
    match view(op, ty) {
        Ty::Int { bits, signed } => {
            let truth = op.truth();
            macro_rules! go {
                ($x:expr, $y:expr, $wrap:path) => {
                    if truth { Lanes::W8(machine::int_truth(op, bits, signed, $x, $y)) } else { $wrap(machine::int_binary(op, bits, signed, $x, $y)) }
                };
            }
            match (a, b) {
                (Lanes::W8(x), Lanes::W8(y)) => go!(x, y, Lanes::W8),
                (Lanes::W16(x), Lanes::W16(y)) => go!(x, y, Lanes::W16),
                (Lanes::W32(x), Lanes::W32(y)) => go!(x, y, Lanes::W32),
                (Lanes::W64(x), Lanes::W64(y)) => go!(x, y, Lanes::W64),
                _ => {
                    let w = WideInt { bits: u64::from(bits), signed };
                    let storage = if truth { Storage::W8 } else { a.storage() };
                    Lanes::from_fn(storage, a.len(), |i| w.binary(op, &a.get(i), &b.get(i)))
                }
            }
        }
        Ty::Float { exponent, fraction } => {
            let truth = op.truth();
            match (hard_format(exponent, fraction), a, b) {
                (Some(HardFormat::Binary32), Lanes::W32(x), Lanes::W32(y)) => {
                    if truth { Lanes::W8(machine::float_truth(op, x, y)) } else { Lanes::W32(machine::float_binary(op, x, y)) }
                }
                (Some(HardFormat::Binary64), Lanes::W64(x), Lanes::W64(y)) => {
                    if truth { Lanes::W8(machine::float_truth(op, x, y)) } else { Lanes::W64(machine::float_binary(op, x, y)) }
                }
                _ => {
                    let f = Format { exponent, fraction };
                    let n = a.len();
                    if truth {
                        return truths((0..n).map(|i| {
                            let (x, y) = (a.get(i), b.get(i));
                            match op {
                                Op::Eq => f.eq(&x, &y),
                                Op::Ne => !f.eq(&x, &y),
                                Op::Lt => f.lt(&x, &y),
                                Op::Le => f.le(&x, &y),
                                Op::Gt => f.lt(&y, &x),
                                Op::Ge => f.le(&y, &x),
                                _ => false, // the overflow flags are 0 on floats
                            }
                        }));
                    }
                    let all_ones = Nat::ones(u64::from(ty.bits()));
                    Lanes::from_fn(a.storage(), n, |i| {
                        let (x, y) = (a.get(i), b.get(i));
                        match op {
                            Op::Add => f.canonical(f.add(&x, &y)),
                            Op::Sub => f.canonical(f.sub(&x, &y)),
                            Op::Mul => f.canonical(f.mul(&x, &y)),
                            Op::Div => f.canonical(f.div(&x, &y)),
                            Op::Rem => f.canonical(f.rem(&x, &y)),
                            Op::Min => f.canonical(f.minimum(&x, &y)),
                            Op::Max => f.canonical(f.maximum(&x, &y)),
                            Op::CopySign => f.copy_sign(&x, &y),
                            Op::Cmp => {
                                if x == y {
                                    Nat::zero()
                                } else if f.below(&x, &y) {
                                    all_ones.clone()
                                } else {
                                    Nat::from_u64(1)
                                }
                            }
                            _ => unreachable!("{op:?} is not a float Op2"),
                        }
                    })
                }
            }
        }
        Ty::Boolean => unreachable!("a boolean is viewed as an integer"),
    }
}

// An Op1 other than a conversion, on an operand read as `ty`.
pub fn unary(op: Op, ty: Ty, a: &Lanes) -> Lanes {
    match view(op, ty) {
        Ty::Int { bits, signed } => {
            let w = WideInt { bits: u64::from(bits), signed };
            map_word!(a, v => machine::int_unary(op, bits, signed, v), limbs, words => {
                let wide = Lanes::Wide(*limbs, words.clone());
                (0..wide.len()).flat_map(|i| w.unary(op, &wide.get(i)).to_limbs(*limbs)).collect()
            })
        }
        Ty::Float { exponent, fraction } => match (hard_format(exponent, fraction), a) {
            (Some(HardFormat::Binary32), Lanes::W32(v)) => Lanes::W32(machine::float_unary(op, v)),
            (Some(HardFormat::Binary64), Lanes::W64(v)) => Lanes::W64(machine::float_unary(op, v)),
            _ => {
                let f = Format { exponent, fraction };
                Lanes::from_fn(a.storage(), a.len(), |i| {
                    let x = a.get(i);
                    match op {
                        Op::Neg => f.neg(&x),
                        Op::Abs => f.abs(&x),
                        Op::Sqrt => f.canonical(f.sqrt(&x)),
                        Op::Ceil => f.canonical(f.integral(Rounding::Up, &x)),
                        Op::Floor => f.canonical(f.integral(Rounding::Down, &x)),
                        Op::Trunc => f.canonical(f.integral(Rounding::TowardZero, &x)),
                        Op::Nearest => f.canonical(f.integral(Rounding::TiesEven, &x)),
                        _ => unreachable!("{op:?} is not a float Op1"),
                    }
                })
            }
        },
        Ty::Boolean => unreachable!("a boolean is viewed as an integer"),
    }
}

// fma: integers wrap(a * b + c); floats one rounding, NaN canonical.
pub fn fma(ty: Ty, a: &Lanes, b: &Lanes, c: &Lanes) -> Lanes {
    match view(Op::Fma, ty) {
        Ty::Int { bits, signed } => match (a, b, c) {
            (Lanes::W8(x), Lanes::W8(y), Lanes::W8(z)) => Lanes::W8(machine::int_fma(bits, x, y, z)),
            (Lanes::W16(x), Lanes::W16(y), Lanes::W16(z)) => Lanes::W16(machine::int_fma(bits, x, y, z)),
            (Lanes::W32(x), Lanes::W32(y), Lanes::W32(z)) => Lanes::W32(machine::int_fma(bits, x, y, z)),
            (Lanes::W64(x), Lanes::W64(y), Lanes::W64(z)) => Lanes::W64(machine::int_fma(bits, x, y, z)),
            _ => {
                let w = WideInt { bits: u64::from(bits), signed };
                Lanes::from_fn(a.storage(), a.len(), |i| w.fma(&a.get(i), &b.get(i), &c.get(i)))
            }
        },
        Ty::Float { exponent, fraction } => match (hard_format(exponent, fraction), a, b, c) {
            (Some(HardFormat::Binary32), Lanes::W32(x), Lanes::W32(y), Lanes::W32(z)) => Lanes::W32(machine::float_fma(x, y, z)),
            (Some(HardFormat::Binary64), Lanes::W64(x), Lanes::W64(y), Lanes::W64(z)) => Lanes::W64(machine::float_fma(x, y, z)),
            _ => {
                let f = Format { exponent, fraction };
                Lanes::from_fn(a.storage(), a.len(), |i| f.canonical(f.fma(&a.get(i), &b.get(i), &c.get(i))))
            }
        },
        Ty::Boolean => unreachable!("a boolean is viewed as an integer"),
    }
}

// Whether each word is not zero, as one byte per element (a select's condition).
pub fn nonzero(a: &Lanes) -> Vec<u8> {
    #[inline(always)]
    fn go<W: Word>(v: &[W]) -> Vec<u8> {
        lanes1(v, |x| u8::from(x != W::ZERO))
    }
    each_word!(a, v => go(v), limbs, w => w.chunks(*limbs).map(|l| u8::from(l.iter().any(|&x| x != 0))).collect())
}

// b where the condition is not zero, else c; b and c share a storage.
pub fn select(condition: &[u8], then: &Lanes, otherwise: &Lanes) -> Lanes {
    let m = condition;
    match (then, otherwise) {
        (Lanes::W8(a), Lanes::W8(b)) => Lanes::W8(machine::select(m, a, b)),
        (Lanes::W16(a), Lanes::W16(b)) => Lanes::W16(machine::select(m, a, b)),
        (Lanes::W32(a), Lanes::W32(b)) => Lanes::W32(machine::select(m, a, b)),
        (Lanes::W64(a), Lanes::W64(b)) => Lanes::W64(machine::select(m, a, b)),
        (Lanes::Wide(limbs, a), Lanes::Wide(_, b)) => Lanes::Wide(
            *limbs,
            m.iter().enumerate().flat_map(|(i, &s)| if s != 0 { &a[i * limbs..(i + 1) * limbs] } else { &b[i * limbs..(i + 1) * limbs] }.iter().copied()).collect(),
        ),
        _ => panic!("select arms differ in storage"),
    }
}

// An integer word read by its signedness: (negative, magnitude).
fn read_int(v: &Nat, bits: u32, signed: bool) -> (bool, Nat) {
    let bits = u64::from(bits);
    if signed && v.bit(bits - 1) { (true, Nat::power_of_two(bits).sub(v)) } else { (false, v.clone()) }
}

// A signed integer wrapped into `bits` bits, two's complement (Bits.reprOf).
fn write_int(negative: bool, magnitude: &Nat, bits: u32) -> Nat {
    let bits = u64::from(bits);
    let m = magnitude.low_bits(bits);
    if negative && !m.is_zero() { Nat::power_of_two(bits).sub(&m) } else { m }
}

// Machine-word integers widened to 64 bits by their signedness (two's complement bits in a u64).
fn widen(a: &Lanes, bits: u32, signed: bool) -> Option<Vec<u64>> {
    #[inline(always)]
    fn go<W: Word>(v: &[W], bits: u32, signed: bool) -> Vec<u64> {
        let shift = W::BITS - bits;
        if signed { lanes1(v, |x| x.s_i64(shift) as u64) } else { lanes1(v, |x| x.into()) }
    }
    match a {
        Lanes::Wide(..) => None,
        _ => Some(each_word!(a, v => go(v, bits, signed), _l, _w => unreachable!())),
    }
}

// 64-bit values cut to `bits` bits in the storage for that type.
fn narrow(v: &[u64], bits: u32, storage: Storage) -> Lanes {
    let mask = u64::MAX >> (u64::BITS - bits);
    match storage {
        Storage::W8 => Lanes::W8(lanes1(v, |x| (x & mask) as u8)),
        Storage::W16 => Lanes::W16(lanes1(v, |x| (x & mask) as u16)),
        Storage::W32 => Lanes::W32(lanes1(v, |x| (x & mask) as u32)),
        Storage::W64 => Lanes::W64(lanes1(v, |x| x & mask)),
        Storage::Wide(_) => unreachable!("narrow is for machine words"),
    }
}

// Float to an integer of at most 64 bits: truncate toward zero, saturate, NaN to 0 (Float.floatToInt and
// floatToNat). Every bound is a power of two, exact in binary64.
#[inline(always)]
fn trunc_sat(x: f64, bits: u32, signed: bool) -> u64 {
    let mask = u64::MAX >> (u64::BITS - bits);
    if x.is_nan() {
        return 0;
    }
    let t = x.trunc();
    if signed {
        let half = (1u128 << (bits - 1)) as f64;
        if t >= half {
            mask >> 1
        } else if t < -half {
            (mask >> 1) + 1
        } else {
            (t as i64 as u64) & mask
        }
    } else if t >= (1u128 << bits) as f64 {
        mask
    } else if t <= 0.0 {
        0
    } else {
        t as u64
    }
}

#[inline(always)]
fn fix32(f: f32) -> u32 {
    if f.is_nan() { <u32 as Hard>::CANONICAL_NAN } else { f.to_bits() }
}
#[inline(always)]
fn fix64(f: f64) -> u64 {
    if f.is_nan() { <u64 as Hard>::CANONICAL_NAN } else { f.to_bits() }
}

// convert (Ops.convertWord): integer to integer wraps or sign-extends by the source's signedness; integer to float
// rounds to nearest-even (signed or not by the source); float to integer truncates and saturates, NaN to 0; float to
// float rounds, NaN canonical; anything to boolean is "not zero" (a float's magnitude); a boolean is an unsigned
// one-bit integer.
pub fn convert(from: Ty, to: Ty, a: &Lanes) -> Lanes {
    let n = a.len();
    let storage = to.storage();
    match (from, to) {
        (Ty::Float { exponent, fraction }, Ty::Boolean) => {
            let f = Format { exponent, fraction };
            truths((0..n).map(|i| !f.magnitude_is_zero(&a.get(i))))
        }
        (_, Ty::Boolean) => Lanes::W8(nonzero(a)),
        (Ty::Float { exponent: fe, fraction: ff }, Ty::Float { exponent: te, fraction: tf }) => {
            match (hard_format(fe, ff), hard_format(te, tf), a) {
                (Some(HardFormat::Binary32), Some(HardFormat::Binary64), Lanes::W32(v)) => Lanes::W64(lanes1(v, |x| fix64(f64::from(f32::from_bits(x))))),
                (Some(HardFormat::Binary64), Some(HardFormat::Binary32), Lanes::W64(v)) => Lanes::W32(lanes1(v, |x| fix32(f64::from_bits(x) as f32))),
                (Some(HardFormat::Binary32), Some(HardFormat::Binary32), Lanes::W32(v)) => Lanes::W32(lanes1(v, |x| fix32(f32::from_bits(x)))),
                (Some(HardFormat::Binary64), Some(HardFormat::Binary64), Lanes::W64(v)) => Lanes::W64(lanes1(v, |x| fix64(f64::from_bits(x)))),
                _ => {
                    let (src, dst) = (Format { exponent: fe, fraction: ff }, Format { exponent: te, fraction: tf });
                    Lanes::from_fn(storage, n, |i| dst.canonical(dst.convert_from(&src, &a.get(i))))
                }
            }
        }
        (Ty::Float { exponent, fraction }, _) => {
            let (bits, signed) = to.as_int().expect("an integer target");
            let fast = !matches!(storage, Storage::Wide(_));
            match (hard_format(exponent, fraction), a) {
                (Some(HardFormat::Binary32), Lanes::W32(v)) if fast => {
                    narrow(&lanes1(v, |x| trunc_sat(f64::from(f32::from_bits(x)), bits, signed)), bits, storage)
                }
                (Some(HardFormat::Binary64), Lanes::W64(v)) if fast => narrow(&lanes1(v, |x| trunc_sat(f64::from_bits(x), bits, signed)), bits, storage),
                _ => {
                    let src = Format { exponent, fraction };
                    let width = u64::from(bits);
                    Lanes::from_fn(storage, n, |i| if signed { src.to_int(width, &a.get(i)) } else { src.to_nat(width, &a.get(i)) })
                }
            }
        }
        (_, Ty::Float { exponent, fraction }) => {
            let (bits, signed) = from.as_int().expect("an integer source");
            match (hard_format(exponent, fraction), widen(a, bits, signed)) {
                (Some(HardFormat::Binary32), Some(v)) => {
                    Lanes::W32(if signed { lanes1(&v, |x| (x as i64 as f32).to_bits()) } else { lanes1(&v, |x| (x as f32).to_bits()) })
                }
                (Some(HardFormat::Binary64), Some(v)) => {
                    Lanes::W64(if signed { lanes1(&v, |x| (x as i64 as f64).to_bits()) } else { lanes1(&v, |x| (x as f64).to_bits()) })
                }
                _ => {
                    let dst = Format { exponent, fraction };
                    Lanes::from_fn(storage, n, |i| if signed { dst.of_int(u64::from(bits), &a.get(i)) } else { dst.of_nat(&a.get(i)) })
                }
            }
        }
        _ => {
            let (from_bits, signed) = from.as_int().expect("an integer source");
            let (to_bits, _) = to.as_int().expect("an integer target");
            match (widen(a, from_bits, signed), storage) {
                (Some(v), Storage::W8 | Storage::W16 | Storage::W32 | Storage::W64) => narrow(&v, to_bits, storage),
                _ => Lanes::from_fn(storage, n, |i| {
                    let (negative, magnitude) = read_int(&a.get(i), from_bits, signed);
                    write_int(negative, &magnitude, to_bits)
                }),
            }
        }
    }
}

// Index words taken modulo a column's length (a gather's indices): the word read as an unsigned number of any width.
pub fn indices_modulo(words: &Lanes, len: usize) -> Vec<usize> {
    let m = len as u64;
    #[inline(always)]
    fn go<W: Word>(v: &[W], m: u64) -> Vec<usize> {
        lanes1(v, |x| (Into::<u64>::into(x) % m) as usize)
    }
    each_word!(words, v => go(v, m), limbs, w => w.chunks(*limbs).map(|l| (Nat::from_limbs(l.to_vec()).rem_u64(m)) as usize).collect())
}
