//! Integers as wide as their values: a sign and a magnitude of 32-bit limbs, least significant first.
//!
//! The evaluator keeps a number that fits 128 signed bits as `V::Num(i128)`, the fast path, and any other as a
//! `Big`; every result is put back in the narrowest form (`norm`), so the two never hold the same value. Division
//! rounds toward zero, as Lean's `Int.div` on the model's terms and the reference evaluator's BigInt do.

use alloc::vec::Vec;
use core::cmp::Ordering;

/// A number outside `i128`, or one on its way there: `neg` is its sign, `mag` its magnitude with no zero limb on top.
#[derive(Clone, PartialEq, Eq)]
pub struct Big {
    pub neg: bool,
    pub mag: Vec<u32>,
}

const LIMB: u32 = u32::BITS;

fn trim(mut mag: Vec<u32>) -> Vec<u32> {
    while mag.last() == Some(&0) {
        mag.pop();
    }
    mag
}

impl Big {
    pub fn of(n: i128) -> Big {
        let mut m = n.unsigned_abs();
        let mut mag = Vec::new();
        while m != 0 {
            mag.push(m as u32);
            m >>= LIMB;
        }
        Big { neg: n < 0, mag }
    }

    /// The number a constant spells: its magnitude's bytes, least significant first, and its sign.
    pub fn from_bytes(bytes: &[u8], neg: bool) -> Big {
        let limb_bytes = core::mem::size_of::<u32>();
        let mag = bytes.chunks(limb_bytes).map(|c| c.iter().enumerate().fold(0u32, |a, (i, b)| a | (*b as u32) << (u8::BITS as usize * i))).collect();
        let mag = trim(mag);
        Big { neg: neg && !mag.is_empty(), mag }
    }

    /// The magnitude's bytes, least significant first, with no zero byte on top: what `from_bytes` reads back.
    pub fn magnitude_bytes(&self) -> Vec<u8> {
        let mut out: Vec<u8> = self.mag.iter().flat_map(|l| l.to_le_bytes()).collect();
        while out.last() == Some(&0) {
            out.pop();
        }
        out
    }

    /// The value as an `i128`, when it fits.
    pub fn small(&self) -> Option<i128> {
        let limbs = (u128::BITS / LIMB) as usize;
        if self.mag.len() > limbs {
            return None;
        }
        let m = self.mag.iter().rev().fold(0u128, |a, l| (a << LIMB) | *l as u128);
        if self.neg {
            if m <= i128::MAX as u128 + 1 { Some((m as i128).wrapping_neg()) } else { None }
        } else if m <= i128::MAX as u128 {
            Some(m as i128)
        } else {
            None
        }
    }

    fn signed(neg: bool, mag: Vec<u32>) -> Big {
        let mag = trim(mag);
        Big { neg: neg && !mag.is_empty(), mag }
    }

    pub fn neg(&self) -> Big {
        Big::signed(!self.neg, self.mag.clone())
    }

    pub fn add(&self, other: &Big) -> Big {
        if self.neg == other.neg {
            return Big::signed(self.neg, mag_add(&self.mag, &other.mag));
        }
        match mag_cmp(&self.mag, &other.mag) {
            Ordering::Less => Big::signed(other.neg, mag_sub(&other.mag, &self.mag)),
            _ => Big::signed(self.neg, mag_sub(&self.mag, &other.mag)),
        }
    }

    pub fn sub(&self, other: &Big) -> Big {
        self.add(&other.neg())
    }

    pub fn mul(&self, other: &Big) -> Big {
        Big::signed(self.neg != other.neg, mag_mul(&self.mag, &other.mag))
    }

    /// Quotient and remainder, rounding toward zero; the remainder takes the dividend's sign. `other` is not zero.
    pub fn divrem(&self, other: &Big) -> (Big, Big) {
        let (q, r) = mag_divrem(&self.mag, &other.mag);
        (Big::signed(self.neg != other.neg, q), Big::signed(self.neg, r))
    }

    pub fn cmp(&self, other: &Big) -> Ordering {
        match (self.neg, other.neg) {
            (false, true) => Ordering::Greater,
            (true, false) => Ordering::Less,
            (false, false) => mag_cmp(&self.mag, &other.mag),
            (true, true) => mag_cmp(&other.mag, &self.mag),
        }
    }
}

fn mag_cmp(a: &[u32], b: &[u32]) -> Ordering {
    if a.len() != b.len() {
        return a.len().cmp(&b.len());
    }
    for (x, y) in a.iter().rev().zip(b.iter().rev()) {
        if x != y {
            return x.cmp(y);
        }
    }
    Ordering::Equal
}

fn mag_add(a: &[u32], b: &[u32]) -> Vec<u32> {
    let (long, short) = if a.len() >= b.len() { (a, b) } else { (b, a) };
    let mut out = Vec::with_capacity(long.len() + 1);
    let mut carry = 0u64;
    for i in 0..long.len() {
        let s = long[i] as u64 + *short.get(i).unwrap_or(&0) as u64 + carry;
        out.push(s as u32);
        carry = s >> LIMB;
    }
    if carry != 0 {
        out.push(carry as u32);
    }
    out
}

/// `a - b` for `a >= b`.
fn mag_sub(a: &[u32], b: &[u32]) -> Vec<u32> {
    let mut out = Vec::with_capacity(a.len());
    let mut borrow = 0i64;
    for i in 0..a.len() {
        let mut d = a[i] as i64 - *b.get(i).unwrap_or(&0) as i64 - borrow;
        borrow = 0;
        if d < 0 {
            d += 1i64 << LIMB;
            borrow = 1;
        }
        out.push(d as u32);
    }
    trim(out)
}

fn mag_mul(a: &[u32], b: &[u32]) -> Vec<u32> {
    if a.is_empty() || b.is_empty() {
        return Vec::new();
    }
    let mut out = alloc::vec![0u32; a.len() + b.len()];
    for (i, x) in a.iter().enumerate() {
        let mut carry = 0u64;
        for (j, y) in b.iter().enumerate() {
            let t = *x as u64 * *y as u64 + out[i + j] as u64 + carry;
            out[i + j] = t as u32;
            carry = t >> LIMB;
        }
        out[i + b.len()] = carry as u32;
    }
    trim(out)
}

/// Long division of magnitudes (Knuth, TAOCP vol. 2, 4.3.1, Algorithm D). `b` is not zero.
fn mag_divrem(a: &[u32], b: &[u32]) -> (Vec<u32>, Vec<u32>) {
    if mag_cmp(a, b) == Ordering::Less {
        return (Vec::new(), a.to_vec());
    }
    if b.len() == 1 {
        let d = b[0] as u64;
        let mut q = alloc::vec![0u32; a.len()];
        let mut r = 0u64;
        for i in (0..a.len()).rev() {
            let cur = (r << LIMB) | a[i] as u64;
            q[i] = (cur / d) as u32;
            r = cur % d;
        }
        return (trim(q), trim(alloc::vec![r as u32]));
    }
    // D1: normalise so the divisor's top limb has its high bit set.
    let s = b[b.len() - 1].leading_zeros();
    let shl = |x: &[u32], extra: bool| -> Vec<u32> {
        let mut out = Vec::with_capacity(x.len() + 1);
        let mut carry = 0u32;
        for l in x {
            out.push(if s == 0 { *l } else { (l << s) | carry });
            carry = if s == 0 { 0 } else { l >> (LIMB - s) };
        }
        if extra {
            out.push(carry);
        }
        out
    };
    let v = shl(b, false);
    let mut u = shl(a, true);
    let n = v.len();
    let m = a.len() - n;
    let mut q = alloc::vec![0u32; m + 1];
    let base = 1u64 << LIMB;
    for j in (0..=m).rev() {
        // D3: estimate the quotient limb from the top two limbs, then correct it.
        let top = ((u[j + n] as u64) << LIMB) | u[j + n - 1] as u64;
        let mut qhat = top / v[n - 1] as u64;
        let mut rhat = top % v[n - 1] as u64;
        while qhat >= base || qhat * v[n - 2] as u64 > ((rhat << LIMB) | u[j + n - 2] as u64) {
            qhat -= 1;
            rhat += v[n - 1] as u64;
            if rhat >= base {
                break;
            }
        }
        // D4: multiply and subtract.
        let mut borrow = 0i64;
        let mut carry = 0u64;
        for i in 0..n {
            let p = qhat * v[i] as u64 + carry;
            carry = p >> LIMB;
            let t = u[i + j] as i64 - borrow - (p & u32::MAX as u64) as i64;
            u[i + j] = t as u32;
            borrow = if t < 0 { 1 } else { 0 };
        }
        let t = u[j + n] as i64 - borrow - carry as i64;
        u[j + n] = t as u32;
        // D5, D6: the estimate was one too large; add the divisor back.
        if t < 0 {
            qhat -= 1;
            let mut c = 0u64;
            for i in 0..n {
                let s2 = u[i + j] as u64 + v[i] as u64 + c;
                u[i + j] = s2 as u32;
                c = s2 >> LIMB;
            }
            u[j + n] = u[j + n].wrapping_add(c as u32);
        }
        q[j] = qhat as u32;
    }
    // D8: the remainder is u's low n limbs, shifted back.
    let mut r = alloc::vec![0u32; n];
    for i in 0..n {
        r[i] = if s == 0 { u[i] } else { (u[i] >> s) | (u[i + 1] << (LIMB - s)) };
    }
    (trim(q), trim(r))
}
