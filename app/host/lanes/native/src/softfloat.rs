// Floating point for any exponent and fraction width, in software: every format but binary32 and binary64 (which run
// on the hardware in machine.rs) goes through here, one element at a time. This is core/src/Float.lex.tex, the rule
// language's own definition, transcribed function by function onto natural numbers, so a format of any size runs and
// every result is the model's bit for bit. Exponents are natural numbers too, never a machine integer; every power of
// two built here is bounded first, as the model bounds it, so no work scales with the exponent field's value.
// (On binary32 and binary64 the model is IEEE 754 round-to-nearest-even; tests.rs holds this file to the hardware.)
//
// Notation as in the model: e exponent bits, m fraction bits; a value's `sig` is its significand with the hidden bit
// and `exp` its biased exponent field (1 for subnormals); `bm` = bias + m.

use crate::nat::Nat;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Format {
    pub exponent: u32,
    pub fraction: u32,
}

// The model's rounding keeps two guard bits beyond the precision (floatGuardRoundBits).
const GUARD_ROUND_BITS: u64 = 2;

fn p2(k: u64) -> Nat {
    Nat::power_of_two(k)
}
// A shift amount the model has already bounded by a bit length.
fn small(k: &Nat) -> u64 {
    k.to_u128().and_then(|v| u64::try_from(v).ok()).expect("a shift the model bounds by a bit length")
}
fn n(v: u64) -> Nat {
    Nat::from_u64(v)
}
// Natural subtraction, floored at zero (the model's `prim subtract`).
fn monus(a: &Nat, b: &Nat) -> Nat {
    if a >= b { a.sub(b) } else { Nat::zero() }
}
fn monus64(a: u64, b: u64) -> u64 {
    a.saturating_sub(b)
}

// Rounding modes for floatIntegral.
#[derive(Clone, Copy)]
pub enum Rounding {
    TowardZero,
    Down,
    Up,
    TiesEven,
}

impl Format {
    fn e(&self) -> u64 {
        u64::from(self.exponent)
    }
    fn m(&self) -> u64 {
        u64::from(self.fraction)
    }
    fn sign(&self) -> Nat {
        p2(self.e() + self.m())
    }
    fn unit(&self) -> Nat {
        p2(self.m())
    }
    fn emax(&self) -> Nat {
        monus(&p2(self.e()), &n(1))
    }
    fn bias(&self) -> Nat {
        monus(&p2(monus64(self.e(), 1)), &n(1))
    }
    fn bm(&self) -> Nat {
        self.bias().add(&n(self.m()))
    }
    fn precision(&self) -> u64 {
        self.m() + 1
    }
    // floatRoundingWidth: m + floatRoundingSpare, the spare being floatPrecision 0 plus the guard bits.
    fn rounding_width(&self) -> u64 {
        self.m() + 1 + GUARD_ROUND_BITS
    }
    fn quotient_shift(&self) -> u64 {
        self.m() + self.m() + 1 + GUARD_ROUND_BITS
    }
    fn inf(&self) -> Nat {
        self.emax().mul(&self.unit())
    }
    fn quiet_bit(&self) -> Nat {
        p2(monus64(self.m(), 1))
    }
    pub fn nan(&self) -> Nat {
        self.inf().add(&self.quiet_bit())
    }
    fn mag(&self, x: &Nat) -> Nat {
        x.low_bits(self.e() + self.m())
    }
    fn negative(&self, x: &Nat) -> bool {
        *x >= self.sign()
    }
    fn field(&self, x: &Nat) -> Nat {
        self.mag(x).shr(self.m())
    }
    fn sig(&self, x: &Nat) -> Nat {
        let fraction = x.low_bits(self.m());
        if self.field(x).is_zero() { fraction } else { fraction.add(&self.unit()) }
    }
    fn exp(&self, x: &Nat) -> Nat {
        let f = self.field(x);
        if f.is_zero() { n(1) } else { f }
    }
    pub fn is_nan(&self, x: &Nat) -> bool {
        self.inf() < self.mag(x)
    }
    fn is_inf(&self, x: &Nat) -> bool {
        self.mag(x) == self.inf()
    }
    fn quiet(&self, x: &Nat) -> Nat {
        if x.shr(monus64(self.m(), 1)).bit(0) { x.clone() } else { x.add(&self.quiet_bit()) }
    }
    fn signed(&self, s: bool, x: Nat) -> Nat {
        if s { self.sign().add(&x) } else { x }
    }
    // Ops::canonical: any NaN becomes the canonical one.
    pub fn canonical(&self, x: Nat) -> Nat {
        if self.is_nan(&x) { self.nan() } else { x }
    }

    // Sign-bit ops: no rounding, no NaN canonicalization (Ops.floatUnary neg/abs, floatCopySign).
    pub fn neg(&self, x: &Nat) -> Nat {
        if self.negative(x) { x.sub(&self.sign()) } else { x.add(&self.sign()) }
    }
    pub fn abs(&self, x: &Nat) -> Nat {
        self.mag(x)
    }
    pub fn copy_sign(&self, a: &Nat, b: &Nat) -> Nat {
        self.signed(self.negative(b), self.mag(a))
    }

    // floatRound: (-1)^s * n0 placed by the biased exponents tp and tn0, `st` the sticky bit of a value cut short.
    fn round(&self, s: bool, n0: &Nat, tp: &Nat, tn0: &Nat, st: bool) -> Nat {
        let p = self.precision();
        let l0 = n0.bit_length();
        let w = monus64(p, l0);
        let num = n0.shl(w);
        let tn = tn0.add(&n(w));
        let l = l0 + w;
        let k1 = n(monus64(l, p));
        let k2 = monus(&n(1).add(&tn), tp);
        let k = if k2 <= k1 { k1 } else { k2 };
        // Everything below a quarter of the last place: a zero (checked before 2^k is built).
        if n(l + GUARD_ROUND_BITS) <= k {
            return self.signed(s, Nat::zero());
        }
        let k = small(&k);
        let q = num.shr(k);
        let r = num.low_bits(k);
        let h = if k >= 1 { p2(k - 1) } else { Nat::zero() };
        let up = k >= 1 && (h < r || (r == h && (st || q.bit(0))));
        let q2 = if up { q.add(&n(1)) } else { q };
        let carry = q2 == p2(p);
        let q3 = if carry { self.unit() } else { q2 };
        let el = tp.add(&n(k)).add(&n(u64::from(carry)));
        if q3 < self.unit() {
            return self.signed(s, q3);
        }
        let ef = monus(&el, &tn);
        if self.emax() <= ef {
            return self.signed(s, self.inf());
        }
        self.signed(s, ef.mul(&self.unit()).add(&q3.sub(&self.unit())))
    }

    #[allow(clippy::too_many_arguments)]
    fn sum_core(&self, guard: u64, shift: u64, tn: &Nat, s1: bool, g1: &Nat, e1: &Nat, s2: bool, g2: &Nat, e2: &Nat) -> Nat {
        let d = monus(e1, e2);
        let same = s1 == s2;
        if d <= n(guard) {
            let x = g1.shl(small(&d));
            if same {
                self.round(s1, &x.add(g2), e2, tn, false)
            } else if x == *g2 {
                Nat::zero()
            } else if *g2 < x {
                self.round(s1, &x.sub(g2), e2, tn, false)
            } else {
                self.round(s2, &g2.sub(&x), e2, tn, false)
            }
        } else {
            let w = g1.shl(shift);
            let tn = tn.add(&n(shift));
            if same { self.round(s1, &w, e1, &tn, true) } else { self.round(s1, &w.sub(&n(1)), e1, &tn, true) }
        }
    }

    pub fn add(&self, a: &Nat, b: &Nat) -> Nat {
        if self.is_nan(a) {
            return self.quiet(a);
        }
        if self.is_nan(b) {
            return self.quiet(b);
        }
        let (sa, sb) = (self.negative(a), self.negative(b));
        let (ma, mb) = (self.mag(a), self.mag(b));
        if self.is_inf(a) {
            return if self.is_inf(b) && sa != sb { self.nan() } else { a.clone() };
        }
        if self.is_inf(b) {
            return b.clone();
        }
        if ma.is_zero() && mb.is_zero() {
            return self.signed(sa && sb, Nat::zero());
        }
        if ma.is_zero() {
            return b.clone();
        }
        if mb.is_zero() {
            return a.clone();
        }
        let (ga, gb, ea, eb) = (self.sig(a), self.sig(b), self.exp(a), self.exp(b));
        let rw = self.rounding_width();
        if eb <= ea {
            self.sum_core(rw, GUARD_ROUND_BITS, &Nat::zero(), sa, &ga, &ea, sb, &gb, &eb)
        } else {
            self.sum_core(rw, GUARD_ROUND_BITS, &Nat::zero(), sb, &gb, &eb, sa, &ga, &ea)
        }
    }

    pub fn sub(&self, a: &Nat, b: &Nat) -> Nat {
        if self.is_nan(b) { self.add(a, b) } else { self.add(a, &self.neg(b)) }
    }

    pub fn mul(&self, a: &Nat, b: &Nat) -> Nat {
        if self.is_nan(a) {
            return self.quiet(a);
        }
        if self.is_nan(b) {
            return self.quiet(b);
        }
        let s = self.negative(a) != self.negative(b);
        let zero = self.mag(a).is_zero() || self.mag(b).is_zero();
        if self.is_inf(a) || self.is_inf(b) {
            return if zero { self.nan() } else { self.signed(s, self.inf()) };
        }
        if zero {
            return self.signed(s, Nat::zero());
        }
        self.round(s, &self.sig(a).mul(&self.sig(b)), &self.exp(a).add(&self.exp(b)), &self.bm(), false)
    }

    pub fn div(&self, a: &Nat, b: &Nat) -> Nat {
        if self.is_nan(a) {
            return self.quiet(a);
        }
        if self.is_nan(b) {
            return self.quiet(b);
        }
        let s = self.negative(a) != self.negative(b);
        if self.is_inf(a) {
            return if self.is_inf(b) { self.nan() } else { self.signed(s, self.inf()) };
        }
        if self.is_inf(b) {
            return self.signed(s, Nat::zero());
        }
        if self.mag(b).is_zero() {
            return if self.mag(a).is_zero() { self.nan() } else { self.signed(s, self.inf()) };
        }
        if self.mag(a).is_zero() {
            return self.signed(s, Nat::zero());
        }
        let shift = self.quotient_shift();
        let (q, r) = self.sig(a).shl(shift).divrem(&self.sig(b));
        self.round(s, &q, &self.exp(a).add(&self.bm()), &self.exp(b).add(&n(shift)), !r.is_zero())
    }

    // floatRem: the remainder of truncated division (fmod), exact.
    pub fn rem(&self, a: &Nat, b: &Nat) -> Nat {
        if self.is_nan(a) {
            return self.quiet(a);
        }
        if self.is_nan(b) {
            return self.quiet(b);
        }
        if self.is_inf(a) || self.mag(b).is_zero() {
            return self.nan();
        }
        if self.is_inf(b) || self.mag(a).is_zero() {
            return a.clone();
        }
        let sa = self.negative(a);
        let (ga, gb, ea, eb) = (self.sig(a), self.sig(b), self.exp(a), self.exp(b));
        if eb <= ea {
            let r = ga.mul(&pow2_mod(&ea.sub(&eb), &gb)).divrem(&gb).1;
            self.round(sa, &r, &eb, &Nat::zero(), false)
        } else {
            let d = eb.sub(&ea);
            if n(self.precision()) <= d {
                return a.clone();
            }
            let r = ga.divrem(&gb.shl(small(&d))).1;
            self.round(sa, &r, &ea, &Nat::zero(), false)
        }
    }

    // floatKey: values ordered as natural numbers (negatives below the sign point, +0 and -0 equal).
    fn key(&self, x: &Nat) -> Nat {
        if self.negative(x) { self.sign().sub(&self.mag(x)) } else { self.sign().add(x) }
    }
    fn ordered(&self, a: &Nat, b: &Nat) -> bool {
        !self.is_nan(a) && !self.is_nan(b)
    }
    pub fn eq(&self, a: &Nat, b: &Nat) -> bool {
        self.ordered(a, b) && self.key(a) == self.key(b)
    }
    pub fn lt(&self, a: &Nat, b: &Nat) -> bool {
        self.ordered(a, b) && self.key(a) < self.key(b)
    }
    pub fn le(&self, a: &Nat, b: &Nat) -> bool {
        self.ordered(a, b) && self.key(a) <= self.key(b)
    }
    // floatBelow: the strict part of a total order (-0 below +0, NaNs at the ends by sign).
    pub fn below(&self, a: &Nat, b: &Nat) -> bool {
        let (ka, kb) = (self.key(a), self.key(b));
        ka < kb || (ka == kb && self.negative(a))
    }
    pub fn minimum(&self, a: &Nat, b: &Nat) -> Nat {
        if self.is_nan(a) {
            return self.quiet(a);
        }
        if self.is_nan(b) {
            return self.quiet(b);
        }
        if self.below(a, b) { a.clone() } else { b.clone() }
    }
    pub fn maximum(&self, a: &Nat, b: &Nat) -> Nat {
        if self.is_nan(a) {
            return self.quiet(a);
        }
        if self.is_nan(b) {
            return self.quiet(b);
        }
        if self.below(b, a) { a.clone() } else { b.clone() }
    }

    // floatFma: a * b + c with one rounding.
    pub fn fma(&self, a: &Nat, b: &Nat, c: &Nat) -> Nat {
        for x in [a, b, c] {
            if self.is_nan(x) {
                return self.quiet(x);
            }
        }
        let sp = self.negative(a) != self.negative(b);
        let sc = self.negative(c);
        let pzero = self.mag(a).is_zero() || self.mag(b).is_zero();
        let pinf = self.is_inf(a) || self.is_inf(b);
        if pinf && pzero {
            return self.nan();
        }
        if pinf {
            return if self.is_inf(c) && sp != sc { self.nan() } else { self.signed(sp, self.inf()) };
        }
        if self.is_inf(c) {
            return c.clone();
        }
        if pzero {
            return if self.mag(c).is_zero() { self.signed(sp && sc, Nat::zero()) } else { c.clone() };
        }
        let gp = self.sig(a).mul(&self.sig(b));
        let ep = self.exp(a).add(&self.exp(b));
        let bm = self.bm();
        if self.mag(c).is_zero() {
            return self.round(sp, &gp, &ep, &bm, false);
        }
        let gc = self.sig(c);
        let ec = self.exp(c).add(&bm);
        let guard = self.precision() + self.precision() + self.rounding_width();
        let rw = self.rounding_width();
        if ec <= ep {
            self.sum_core(guard, rw, &bm, sp, &gp, &ep, sc, &gc, &ec)
        } else {
            self.sum_core(guard, rw, &bm, sc, &gc, &ec, sp, &gp, &ep)
        }
    }

    pub fn sqrt(&self, x: &Nat) -> Nat {
        if self.is_nan(x) {
            return self.quiet(x);
        }
        if self.mag(x).is_zero() {
            return x.clone();
        }
        if self.negative(x) {
            return self.nan();
        }
        if self.is_inf(x) {
            return x.clone();
        }
        let guard = self.rounding_width();
        let z = self.exp(x).add(&self.bm());
        let odd = u64::from(z.bit(0));
        // A square root (floatRootDegree 2) of sig * 2^(2 guard + odd).
        let w = self.sig(x).shl(2 * guard + odd);
        let (q, exact) = w.isqrt();
        self.round(false, &q, &z.sub(&n(odd)).shr(1), &n(guard), !exact)
    }

    // floatIntegral: round to an integral value in `mode`.
    pub fn integral(&self, mode: Rounding, x: &Nat) -> Nat {
        if self.is_inf(x) {
            return x.clone();
        }
        if self.is_nan(x) {
            return self.quiet(x);
        }
        let s = self.negative(x);
        let ex = self.exp(x);
        let bm = self.bm();
        if bm <= ex {
            return x.clone();
        }
        let d = bm.sub(&ex);
        let cap = n(self.precision() + 1);
        let k = small(if d <= cap { &d } else { &cap });
        let g = self.sig(x);
        let q = g.shr(k);
        let r = g.low_bits(k);
        let h = if k >= 1 { p2(k - 1) } else { Nat::zero() };
        let up = match mode {
            Rounding::TowardZero => false,
            Rounding::Down => s && !r.is_zero(),
            Rounding::Up => !s && !r.is_zero(),
            Rounding::TiesEven => h < r || (!r.is_zero() && r == h && q.bit(0)),
        };
        let q = if up { q.add(&n(1)) } else { q };
        self.round(s, &q, &bm, &Nat::zero(), false)
    }

    pub fn of_nat(&self, x: &Nat) -> Nat {
        self.round(false, x, &self.bm(), &Nat::zero(), false)
    }
    // floatOfInt: x is a `width`-bit two's complement word.
    pub fn of_int(&self, width: u64, x: &Nat) -> Nat {
        if p2(monus64(width, 1)) <= *x { self.signed(true, self.of_nat(&p2(width).sub(x))) } else { self.of_nat(x) }
    }
    // floatToNat: truncate, saturate to `width` bits; NaN and negatives give 0.
    pub fn to_nat(&self, width: u64, x: &Nat) -> Nat {
        if self.is_nan(x) || self.negative(x) {
            return Nat::zero();
        }
        let top = monus(&p2(width), &n(1));
        if self.is_inf(x) {
            return top;
        }
        let (ex, g, bm) = (self.exp(x), self.sig(x), self.bm());
        let y = if bm <= ex {
            let d = ex.sub(&bm);
            if n(width) <= d {
                return top;
            }
            g.shl(small(&d))
        } else {
            let d = bm.sub(&ex);
            if n(self.precision()) <= d {
                return Nat::zero();
            }
            g.shr(small(&d))
        };
        if y <= top { y } else { top }
    }
    // floatToInt: truncate, saturate to a `width`-bit two's complement word; NaN gives 0.
    pub fn to_int(&self, width: u64, x: &Nat) -> Nat {
        let h = monus64(width, 1);
        if self.is_nan(x) {
            return Nat::zero();
        }
        if self.negative(x) {
            let a = self.to_nat(width, &self.abs(x));
            let c = if p2(h) <= a { p2(h) } else { a };
            return if c.is_zero() { Nat::zero() } else { p2(width).sub(&c) };
        }
        self.to_nat(h, x)
    }
    // floatConvert: a value of format `source` in this format.
    pub fn convert_from(&self, source: &Format, x: &Nat) -> Nat {
        let s = source.negative(x);
        if source.is_nan(x) {
            return self.signed(s, self.nan());
        }
        if source.is_inf(x) {
            return self.signed(s, self.inf());
        }
        if source.mag(x).is_zero() {
            return self.signed(s, Nat::zero());
        }
        self.round(s, &source.sig(x), &source.exp(x).add(&self.bm()), &source.bm(), false)
    }
    pub fn magnitude_is_zero(&self, x: &Nat) -> bool {
        self.mag(x).is_zero()
    }
}

// 2^d mod md (floatPowMod), by squaring over the bits of d.
fn pow2_mod(d: &Nat, md: &Nat) -> Nat {
    let mut r = n(1).divrem(md).1;
    for i in (0..d.bit_length()).rev() {
        r = r.mul(&r).divrem(md).1;
        if d.bit(i) {
            r = r.shl(1).divrem(md).1;
        }
    }
    r
}
