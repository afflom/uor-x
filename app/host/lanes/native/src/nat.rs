// Natural numbers of any size, as little-endian u64 limbs with no zero limb on top. They carry integers wider than a
// machine word and the significands of the soft-float formats. Plain schoolbook arithmetic: the hot paths for machine
// widths never come here.

use std::cmp::Ordering;

pub const LIMB_BITS: u32 = u64::BITS;

#[derive(Clone, Debug, PartialEq, Eq, Default, Hash)]
pub struct Nat(Vec<u64>);

impl Nat {
    pub fn zero() -> Nat {
        Nat(Vec::new())
    }
    pub fn from_u64(v: u64) -> Nat {
        Nat::from_limbs(vec![v])
    }
    pub fn from_u128(v: u128) -> Nat {
        Nat::from_limbs(vec![v as u64, (v >> LIMB_BITS) as u64])
    }
    // From limbs in any state; drops zero limbs on top.
    pub fn from_limbs(mut limbs: Vec<u64>) -> Nat {
        while limbs.last() == Some(&0) {
            limbs.pop();
        }
        Nat(limbs)
    }
    // Exactly `count` limbs, zero-padded; the value must fit.
    pub fn to_limbs(&self, count: usize) -> Vec<u64> {
        debug_assert!(self.0.len() <= count);
        let mut out = self.0.clone();
        out.resize(count, 0);
        out
    }
    pub fn is_zero(&self) -> bool {
        self.0.is_empty()
    }
    pub fn low_u64(&self) -> u64 {
        self.0.first().copied().unwrap_or(0)
    }
    pub fn to_u128(&self) -> Option<u128> {
        match self.0.as_slice() {
            [] => Some(0),
            [a] => Some(u128::from(*a)),
            [a, b] => Some(u128::from(*a) | (u128::from(*b) << LIMB_BITS)),
            _ => None,
        }
    }
    pub fn bit_length(&self) -> u64 {
        match self.0.last() {
            None => 0,
            Some(top) => (self.0.len() as u64 - 1) * u64::from(LIMB_BITS) + u64::from(LIMB_BITS - top.leading_zeros()),
        }
    }
    pub fn bit(&self, i: u64) -> bool {
        let limb = i / u64::from(LIMB_BITS);
        usize::try_from(limb).ok().and_then(|l| self.0.get(l)).is_some_and(|v| (v >> (i % u64::from(LIMB_BITS))) & 1 == 1)
    }
    // 2^n.
    pub fn power_of_two(n: u64) -> Nat {
        Nat::from_u64(1).shl(n)
    }
    // 2^n - 1: n one bits.
    pub fn ones(n: u64) -> Nat {
        Nat::power_of_two(n).sub(&Nat::from_u64(1))
    }
    pub fn count_ones(&self) -> u64 {
        self.0.iter().map(|v| u64::from(v.count_ones())).sum()
    }
    // Trailing zero bits; None for zero.
    pub fn trailing_zeros(&self) -> Option<u64> {
        let i = self.0.iter().position(|&v| v != 0)?;
        Some(i as u64 * u64::from(LIMB_BITS) + u64::from(self.0[i].trailing_zeros()))
    }

    pub fn shl(&self, n: u64) -> Nat {
        if self.is_zero() {
            return Nat::zero();
        }
        let limbs = (n / u64::from(LIMB_BITS)) as usize;
        let bits = (n % u64::from(LIMB_BITS)) as u32;
        let mut out = vec![0; limbs];
        if bits == 0 {
            out.extend_from_slice(&self.0);
        } else {
            let mut carry = 0;
            for &v in &self.0 {
                out.push((v << bits) | carry);
                carry = v >> (LIMB_BITS - bits);
            }
            out.push(carry);
        }
        Nat::from_limbs(out)
    }
    pub fn shr(&self, n: u64) -> Nat {
        let limbs = n / u64::from(LIMB_BITS);
        if limbs >= self.0.len() as u64 {
            return Nat::zero();
        }
        let src = &self.0[limbs as usize..];
        let bits = (n % u64::from(LIMB_BITS)) as u32;
        if bits == 0 {
            return Nat::from_limbs(src.to_vec());
        }
        let out = (0..src.len())
            .map(|i| (src[i] >> bits) | src.get(i + 1).map_or(0, |next| next << (LIMB_BITS - bits)))
            .collect();
        Nat::from_limbs(out)
    }
    // The value modulo 2^n.
    pub fn low_bits(&self, n: u64) -> Nat {
        let whole = (n / u64::from(LIMB_BITS)) as usize;
        if whole >= self.0.len() {
            return self.clone();
        }
        let mut out = self.0[..whole].to_vec();
        let bits = (n % u64::from(LIMB_BITS)) as u32;
        if bits != 0 {
            out.push(self.0[whole] & (u64::MAX >> (LIMB_BITS - bits)));
        }
        Nat::from_limbs(out)
    }
    pub fn add(&self, other: &Nat) -> Nat {
        let (long, short) = if self.0.len() >= other.0.len() { (self, other) } else { (other, self) };
        let mut out = Vec::with_capacity(long.0.len() + 1);
        let mut carry = false;
        for (i, &a) in long.0.iter().enumerate() {
            let (s, c1) = a.overflowing_add(short.0.get(i).copied().unwrap_or(0));
            let (s, c2) = s.overflowing_add(u64::from(carry));
            out.push(s);
            carry = c1 || c2;
        }
        out.push(u64::from(carry));
        Nat::from_limbs(out)
    }
    // self - other; other must not exceed self.
    pub fn sub(&self, other: &Nat) -> Nat {
        assert!(*self >= *other, "a natural subtraction went below zero");
        let mut out = Vec::with_capacity(self.0.len());
        let mut borrow = false;
        for (i, &a) in self.0.iter().enumerate() {
            let (d, b1) = a.overflowing_sub(other.0.get(i).copied().unwrap_or(0));
            let (d, b2) = d.overflowing_sub(u64::from(borrow));
            out.push(d);
            borrow = b1 || b2;
        }
        Nat::from_limbs(out)
    }
    pub fn mul(&self, other: &Nat) -> Nat {
        if self.is_zero() || other.is_zero() {
            return Nat::zero();
        }
        let mut out = vec![0u64; self.0.len() + other.0.len()];
        for (i, &a) in self.0.iter().enumerate() {
            let mut carry: u128 = 0;
            for (j, &b) in other.0.iter().enumerate() {
                let t = u128::from(a) * u128::from(b) + u128::from(out[i + j]) + carry;
                out[i + j] = t as u64;
                carry = t >> LIMB_BITS;
            }
            out[i + other.0.len()] = carry as u64;
        }
        Nat::from_limbs(out)
    }
    // (quotient, remainder); the divisor must not be zero.
    pub fn divrem(&self, divisor: &Nat) -> (Nat, Nat) {
        assert!(!divisor.is_zero(), "a natural division by zero");
        if let (Some(a), Some(b)) = (self.to_u128(), divisor.to_u128()) {
            return (Nat::from_u128(a / b), Nat::from_u128(a % b));
        }
        if self < divisor {
            return (Nat::zero(), self.clone());
        }
        // Shift-and-subtract, one quotient bit at a time from the top.
        let n = self.bit_length();
        let mut quotient = vec![0u64; self.0.len()];
        let mut rem = Nat::zero();
        for i in (0..n).rev() {
            rem = rem.shl(1);
            if self.bit(i) {
                rem = rem.add(&Nat::from_u64(1));
            }
            if rem >= *divisor {
                rem = rem.sub(divisor);
                quotient[(i / u64::from(LIMB_BITS)) as usize] |= 1 << (i % u64::from(LIMB_BITS));
            }
        }
        (Nat::from_limbs(quotient), rem)
    }
    pub fn rem_u64(&self, m: u64) -> u64 {
        assert!(m != 0, "a remainder modulo zero");
        self.0.iter().rev().fold(0u64, |r, &v| (((u128::from(r)) << LIMB_BITS | u128::from(v)) % u128::from(m)) as u64)
    }
    // The integer square root and whether it is exact.
    pub fn isqrt(&self) -> (Nat, bool) {
        if self.is_zero() {
            return (Nat::zero(), true);
        }
        // Newton's iteration from a power of two at or above the root decreases to the floor of the root.
        let mut x = Nat::power_of_two(self.bit_length().div_ceil(2));
        loop {
            let y = x.add(&self.divrem(&x).0).shr(1);
            if y >= x {
                break;
            }
            x = y;
        }
        let exact = x.mul(&x) == *self;
        (x, exact)
    }
    pub fn bitwise(&self, other: &Nat, f: impl Fn(u64, u64) -> u64) -> Nat {
        let n = self.0.len().max(other.0.len());
        Nat::from_limbs((0..n).map(|i| f(self.0.get(i).copied().unwrap_or(0), other.0.get(i).copied().unwrap_or(0))).collect())
    }
    pub fn from_decimal(text: &str) -> Result<Nat, String> {
        if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!("{text:?} is not a decimal integer"));
        }
        // Decimal text: base ten is what the format is.
        const DECIMAL: u32 = 10;
        let radix = Nat::from_u64(u64::from(DECIMAL));
        let mut v = Nat::zero();
        for c in text.chars() {
            let digit = c.to_digit(DECIMAL).ok_or_else(|| format!("{text:?} is not a decimal integer"))?;
            v = v.mul(&radix).add(&Nat::from_u64(u64::from(digit)));
        }
        Ok(v)
    }
}

impl Ord for Nat {
    fn cmp(&self, other: &Nat) -> Ordering {
        self.0.len().cmp(&other.0.len()).then_with(|| self.0.iter().rev().cmp(other.0.iter().rev()))
    }
}
impl PartialOrd for Nat {
    fn partial_cmp(&self, other: &Nat) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
