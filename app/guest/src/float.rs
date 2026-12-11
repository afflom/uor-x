//! uor-x's jets of base's IEEE binary arithmetic (base/src/Float.lex.tex, app/host/program.mjs JETS): floatAdd,
//! floatSub, floatMul, floatDiv, floatRound, the comparisons floatLt, floatLe and floatEq with floatIsNan,
//! floatNegative and floatKey, and the format's constants and fields that other definitions call on every number.
//!
//! A float is a natural holding the bit pattern of a format with `e` exponent bits and `m` fraction bits, both
//! arguments, so one jet serves binary64, binary32 and any other format. Each function here is the model's definition
//! of the same name read term for term, on the guest's integers: a natural's subtraction stops at zero, a quotient
//! or remainder by zero is zero (the stated zero case of every `prim quotient` and `prim remainder` in Float), and
//! Bits `pow2` and Float `floatBits`, whose fuel is their own argument and so never runs out, are the exact power and bit
//! length. A pattern past the sign bit, or any other natural, is read as the model reads it, so every input has the
//! model's value. A format too wide for the guest's memory is a trap, as it is for the model's own evaluation.

use crate::int::Big;
use crate::{bits, divide, int, minus, norm, order, plus, same, small, times, trap, truth, V};
use core::cmp::Ordering;


/// Bits pow2 (binaryRadix to the natural `k`; the jet's κ pins binaryRadix's 2).
pub fn pow2(k: &V) -> V {
    let k = match small(k) {
        Some(k) if k >= 0 && k <= u32::MAX as i128 => k as u32,
        _ => trap(),
    };
    if k < i128::BITS - 1 {
        return int(1i128 << k);
    }
    let mut mag = alloc::vec![0u32; (k / u32::BITS) as usize];
    mag.push(1u32 << (k % u32::BITS));
    norm(Big { neg: false, mag })
}

fn nat(n: i128) -> V {
    int(n)
}

/// A natural's subtraction, `prim subtract` at Nat: zero when `b` is the larger.
fn sub(a: &V, b: &V) -> V {
    match order(a, b) {
        Ordering::Greater => minus(a, b),
        _ => nat(0),
    }
}

/// `prim quotient a b 0` and `prim remainder a b 0` at Nat.
fn quot(a: &V, b: &V) -> V {
    if is_zero(b) { nat(0) } else { divide(a, b, false) }
}

fn rem(a: &V, b: &V) -> V {
    if is_zero(b) { nat(0) } else { divide(a, b, true) }
}

fn is_zero(v: &V) -> bool {
    matches!(v, V::Num(0))
}

/// `a <=? b`, `a <? b` and `a =? b` on naturals.
fn le(a: &V, b: &V) -> bool {
    order(a, b) != Ordering::Greater
}

fn lt(a: &V, b: &V) -> bool {
    order(a, b) == Ordering::Less
}

fn eq(a: &V, b: &V) -> bool {
    same(a, b)
}

fn odd(v: &V) -> bool {
    !is_zero(&rem(v, &nat(2)))
}

/// Float floatSign e m: the sign bit of the format, two to `e + m`.
pub fn sign(e: &V, m: &V) -> V {
    pow2(&plus(e, m))
}

/// Float floatEmax e: the all-ones exponent field.
pub fn emax(e: &V) -> V {
    sub(&pow2(e), &nat(1))
}

/// Float floatInf e m: the pattern of positive infinity.
pub fn inf(e: &V, m: &V) -> V {
    times(&emax(e), &pow2(m))
}

/// Float floatMag e m x: the pattern with its sign bit cleared.
pub fn mag(e: &V, m: &V, x: &V) -> V {
    rem(x, &sign(e, m))
}

/// Float floatField e m x: the exponent field.
pub fn field(e: &V, m: &V, x: &V) -> V {
    quot(&mag(e, m, x), &pow2(m))
}

/// A format's constants, each its definition's value, computed once for an operation.
struct Format {
    e: V,
    m: V,
    /// floatSign: the sign bit.
    sign: V,
    /// floatUnit: the least normal significand, and the implicit bit.
    unit: V,
    /// floatEmax: the all-ones exponent field.
    emax: V,
    /// floatInf: positive infinity.
    inf: V,
    /// floatQuietBit: the bit that makes a NaN quiet.
    quiet: V,
    /// The widths rounding works in, the model's own (Float floatPrecision, floatGuardRoundBits,
    /// floatRoundingWidth and floatQuotientShift), of the constants the program passes after a jet's arguments.
    widths: Widths,
}

/// The widths rounding works in for a format of `m` fraction bits, each its definition in the model read term for term
/// from the two constants the program passes (app/host/program.mjs FLOAT_WIDTHS), Float floatGuardRoundBits and
/// floatRoundingSpare (floatPrecision 0 and the guard and round bits): the precision (floatPrecision m, m +
/// floatPrecision 0), the guard and round bits kept past it, the width a sum aligns within (floatRoundingWidth m, m +
/// floatRoundingSpare), and the bits a quotient carries (floatQuotientShift m, (m + m) + floatRoundingSpare).
struct Widths {
    precision: V,
    guard_round: V,
    rounding: V,
    quotient: V,
}

impl Widths {
    fn of(m: &V, v: &[V]) -> Widths {
        match v {
            [guard_round, spare] => Widths {
                precision: plus(m, &sub(spare, guard_round)),
                guard_round: guard_round.clone(),
                rounding: plus(m, spare),
                quotient: plus(&plus(m, m), spare),
            },
            _ => trap(),
        }
    }
}

impl Format {
    fn of(e: &V, m: &V, widths: Widths) -> Format {
        let unit = pow2(m);
        let emax = emax(e);
        Format {
            sign: sign(e, m),
            inf: times(&emax, &unit),
            quiet: pow2(&sub(m, &nat(1))),
            e: e.clone(),
            m: m.clone(),
            unit,
            emax,
            widths,
        }
    }

    /// floatBias + m: floatBm, the exponent that scales a significand to an integer.
    fn bm(&self) -> V {
        plus(&sub(&pow2(&sub(&self.e, &nat(1))), &nat(1)), &self.m)
    }

    /// floatNan: the quiet NaN.
    fn nan(&self) -> V {
        plus(&self.inf, &self.quiet)
    }

    fn mag(&self, x: &V) -> V {
        rem(x, &self.sign)
    }

    fn negative(&self, x: &V) -> bool {
        le(&self.sign, x)
    }

    fn field(&self, x: &V) -> V {
        quot(&self.mag(x), &self.unit)
    }

    /// floatSig: the significand, the implicit bit set for a normal number.
    fn sig(&self, x: &V) -> V {
        let fraction = rem(x, &self.unit);
        if is_zero(&self.field(x)) { fraction } else { plus(&fraction, &self.unit) }
    }

    /// floatExp: the exponent field, a subnormal's read as one.
    fn exp(&self, x: &V) -> V {
        let f = self.field(x);
        if is_zero(&f) { nat(1) } else { f }
    }

    fn is_nan(&self, x: &V) -> bool {
        lt(&self.inf, &self.mag(x))
    }

    fn is_infinite(&self, x: &V) -> bool {
        eq(&self.mag(x), &self.inf)
    }

    /// floatQuiet: a NaN with its quiet bit set.
    fn quieted(&self, x: &V) -> V {
        if odd(&quot(x, &self.quiet)) { x.clone() } else { plus(x, &self.quiet) }
    }

    /// floatNeg: the sign bit flipped.
    fn neg(&self, x: &V) -> V {
        if self.negative(x) { sub(x, &self.sign) } else { plus(x, &self.sign) }
    }

    /// floatSigned: `x` with the sign bit added when `s`.
    fn signed(&self, s: bool, x: &V) -> V {
        if s { plus(&self.sign, x) } else { x.clone() }
    }

    /// floatRound: the float nearest `n0 · 2^tp / 2^tn0` with sign `s`, ties to even; `st` says a nonzero part
    /// below `n0` was dropped already (a sticky bit).
    fn round(&self, s: bool, n0: &V, tp: &V, tn0: &V, st: bool) -> V {
        let one = nat(1);
        let p = self.widths.precision.clone();
        let l0 = bits(n0, n0);
        let w = sub(&p, &l0);
        let n = times(n0, &pow2(&w));
        let tn = plus(tn0, &w);
        let l = plus(&l0, &w);
        let k1 = sub(&l, &p);
        let k2 = sub(&plus(&one, &tn), tp);
        let k = if le(&k2, &k1) { k1 } else { k2 };
        if le(&plus(&l, &self.widths.guard_round), &k) {
            return self.signed(s, &nat(0));
        }
        let pk = pow2(&k);
        let q = quot(&n, &pk);
        let r = rem(&n, &pk);
        let h = quot(&pk, &nat(2));
        let up = le(&one, &k) && (lt(&h, &r) || (eq(&r, &h) && (st || odd(&q))));
        let q2 = if up { plus(&q, &one) } else { q };
        let carry = eq(&q2, &pow2(&p));
        let q3 = if carry { self.unit.clone() } else { q2 };
        let el = plus(&plus(tp, &k), &nat(carry as i128));
        if lt(&q3, &self.unit) {
            return self.signed(s, &q3);
        }
        let ef = sub(&el, &tn);
        if le(&self.emax, &ef) {
            self.signed(s, &self.inf)
        } else {
            self.signed(s, &plus(&times(&ef, &self.unit), &sub(&q3, &self.unit)))
        }
    }

    /// floatSumCore: the sum of `±g1 · 2^e1` and `±g2 · 2^e2`, `e2 <= e1`, aligned exactly when the exponents
    /// are within `guard` and otherwise with the smaller folded into a sticky bit below `shift` guard bits.
    #[allow(clippy::too_many_arguments)]
    fn sum(&self, guard: &V, shift: &V, tn: &V, s1: bool, g1: &V, e1: &V, s2: bool, g2: &V, e2: &V) -> V {
        let d = sub(e1, e2);
        let same = s1 == s2;
        if le(&d, guard) {
            let x = times(g1, &pow2(&d));
            if same {
                self.round(s1, &plus(&x, g2), e2, tn, false)
            } else if eq(&x, g2) {
                nat(0)
            } else if lt(g2, &x) {
                self.round(s1, &sub(&x, g2), e2, tn, false)
            } else {
                self.round(s2, &sub(g2, &x), e2, tn, false)
            }
        } else {
            let w = times(g1, &pow2(shift));
            let wide = plus(tn, shift);
            if same {
                self.round(s1, &w, e1, &wide, true)
            } else {
                self.round(s1, &sub(&w, &nat(1)), e1, &wide, true)
            }
        }
    }

    /// floatAdd.
    fn add(&self, a: &V, b: &V) -> V {
        if self.is_nan(a) {
            return self.quieted(a);
        }
        if self.is_nan(b) {
            return self.quieted(b);
        }
        let (sa, sb) = (self.negative(a), self.negative(b));
        let (ma, mb) = (self.mag(a), self.mag(b));
        if self.is_infinite(a) {
            return if self.is_infinite(b) && sa != sb { self.nan() } else { a.clone() };
        }
        if self.is_infinite(b) {
            return b.clone();
        }
        if is_zero(&ma) && is_zero(&mb) {
            return self.signed(sa && sb, &nat(0));
        }
        if is_zero(&ma) {
            return b.clone();
        }
        if is_zero(&mb) {
            return a.clone();
        }
        let (ga, gb, ea, eb) = (self.sig(a), self.sig(b), self.exp(a), self.exp(b));
        let guard = self.widths.rounding.clone();
        let (shift, tn) = (self.widths.guard_round.clone(), nat(0));
        if le(&eb, &ea) {
            self.sum(&guard, &shift, &tn, sa, &ga, &ea, sb, &gb, &eb)
        } else {
            self.sum(&guard, &shift, &tn, sb, &gb, &eb, sa, &ga, &ea)
        }
    }

    /// floatSub: a NaN `b` is passed on as it is, any other negated.
    fn sub(&self, a: &V, b: &V) -> V {
        if self.is_nan(b) { self.add(a, b) } else { self.add(a, &self.neg(b)) }
    }

    /// The sign of a product or quotient, and the first NaN operand quieted, if there is one.
    fn product_sign(&self, a: &V, b: &V) -> Result<bool, V> {
        if self.is_nan(a) {
            return Err(self.quieted(a));
        }
        if self.is_nan(b) {
            return Err(self.quieted(b));
        }
        Ok(self.negative(a) != self.negative(b))
    }

    /// floatMul.
    fn mul(&self, a: &V, b: &V) -> V {
        let s = match self.product_sign(a, b) {
            Ok(s) => s,
            Err(nan) => return nan,
        };
        let zero = is_zero(&self.mag(a)) || is_zero(&self.mag(b));
        if self.is_infinite(a) || self.is_infinite(b) {
            return if zero { self.nan() } else { self.signed(s, &self.inf) };
        }
        if zero {
            return self.signed(s, &nat(0));
        }
        let g = times(&self.sig(a), &self.sig(b));
        self.round(s, &g, &plus(&self.exp(a), &self.exp(b)), &self.bm(), false)
    }

    /// floatDiv: the quotient's significand carries `2m + 3` bits past the point, and the remainder a sticky bit.
    fn div(&self, a: &V, b: &V) -> V {
        let s = match self.product_sign(a, b) {
            Ok(s) => s,
            Err(nan) => return nan,
        };
        if self.is_infinite(a) {
            return if self.is_infinite(b) { self.nan() } else { self.signed(s, &self.inf) };
        }
        if self.is_infinite(b) {
            return self.signed(s, &nat(0));
        }
        let (a_zero, b_zero) = (is_zero(&self.mag(a)), is_zero(&self.mag(b)));
        if b_zero {
            return if a_zero { self.nan() } else { self.signed(s, &self.inf) };
        }
        if a_zero {
            return self.signed(s, &nat(0));
        }
        let shift = self.widths.quotient.clone();
        let gb = self.sig(b);
        let num = times(&self.sig(a), &pow2(&shift));
        let tp = plus(&self.exp(a), &self.bm());
        let tn = plus(&self.exp(b), &shift);
        self.round(s, &quot(&num, &gb), &tp, &tn, lt(&nat(0), &rem(&num, &gb)))
    }
}

/// `float_add`, `float_sub`, `float_mul` and `float_div` (Float floatAdd, floatSub, floatMul, floatDiv): `op` names
/// the operation, the arguments are `e`, `m`, `a`, `b`.
pub fn arithmetic(op: Arithmetic, v: &[V]) -> V {
    let f = Format::of(&v[0], &v[1], Widths::of(&v[1], &v[4..]));
    match op {
        Arithmetic::Add => f.add(&v[2], &v[3]),
        Arithmetic::Sub => f.sub(&v[2], &v[3]),
        Arithmetic::Mul => f.mul(&v[2], &v[3]),
        Arithmetic::Div => f.div(&v[2], &v[3]),
    }
}

/// The four operations `arithmetic` runs.
pub enum Arithmetic {
    Add,
    Sub,
    Mul,
    Div,
}

/// `float_round` (Float floatRound): the arguments are `e`, `m`, `s`, `n0`, `tp`, `tn0`, `st`, as the definition
/// takes them.
pub fn round(v: &[V]) -> V {
    Format::of(&v[0], &v[1], Widths::of(&v[1], &v[7..])).round(truth(&v[2]), &v[3], &v[4], &v[5], truth(&v[6]))
}

/// Float floatIsNan e m x: the magnitude past infinity's pattern.
pub fn is_nan(e: &V, m: &V, x: &V) -> bool {
    lt(&inf(e, m), &mag(e, m, x))
}

/// Float floatNegative e m x: the sign bit set (or any pattern past it).
pub fn negative(e: &V, m: &V, x: &V) -> bool {
    le(&sign(e, m), x)
}

/// Float floatKey e m x: the pattern as a natural that orders as the numbers do, the negatives below the sign bit.
pub fn key(e: &V, m: &V, x: &V) -> V {
    let s = sign(e, m);
    if le(&s, x) { sub(&s, &mag(e, m, x)) } else { plus(&s, x) }
}

/// Float floatLt, floatLe and floatEq: both numbers ordered (neither a NaN), and their keys so.
pub enum Comparison {
    Lt,
    Le,
    Eq,
}

/// `float_lt`, `float_le` and `float_eq`: the arguments are `e`, `m`, `a`, `b`.
pub fn compare(c: Comparison, e: &V, m: &V, a: &V, b: &V) -> V {
    if is_nan(e, m, a) || is_nan(e, m, b) {
        return V::Bool(false);
    }
    let (ka, kb) = (key(e, m, a), key(e, m, b));
    V::Bool(match c {
        Comparison::Lt => lt(&ka, &kb),
        Comparison::Le => le(&ka, &kb),
        Comparison::Eq => eq(&ka, &kb),
    })
}
