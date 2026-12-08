// Integer ops one element at a time on natural numbers: integers wider than the widest machine word (and the
// reference the machine-word loops are tested against). This follows lanes/src/Ops.lex.tex's intUnary and intBinary:
// words wrap modulo 2^bits, and signedness only chooses how an op reads the bits.

use crate::nat::Nat;
use crate::rule::Op;
use std::cmp::Ordering;

pub struct WideInt {
    pub bits: u64,
    pub signed: bool,
}

// A byte's bits (Ops.byteBits).
const BYTE_BITS: u64 = u8::BITS as u64;

impl WideInt {
    fn wrap(&self, v: Nat) -> Nat {
        v.low_bits(self.bits)
    }
    fn sign_bit(&self) -> Nat {
        Nat::power_of_two(self.bits - 1)
    }
    fn negative(&self, v: &Nat) -> bool {
        self.signed && *v >= self.sign_bit()
    }
    // Two's complement negation in `bits` bits.
    fn neg(&self, v: &Nat) -> Nat {
        self.wrap(Nat::power_of_two(self.bits).sub(&self.wrap(v.clone())))
    }
    // The value read by the type's signedness: (negative, magnitude).
    fn read(&self, v: &Nat) -> (bool, Nat) {
        if self.negative(v) { (true, Nat::power_of_two(self.bits).sub(v)) } else { (false, v.clone()) }
    }
    // A signed value as a word (Bits.reprOf).
    fn repr(&self, negative: bool, magnitude: &Nat) -> Nat {
        let m = self.wrap(magnitude.clone());
        if negative && !m.is_zero() { Nat::power_of_two(self.bits).sub(&m) } else { m }
    }
    fn all_ones(&self) -> Nat {
        Nat::ones(self.bits)
    }
    // Order by the type's signedness (Bits.reprLess).
    pub fn order(&self, a: &Nat, b: &Nat) -> Ordering {
        if self.signed {
            let flip = self.sign_bit();
            a.bitwise(&flip, |x, y| x ^ y).cmp(&b.bitwise(&flip, |x, y| x ^ y))
        } else {
            a.cmp(b)
        }
    }
    fn amount(&self, b: &Nat) -> u64 {
        b.rem_u64(self.bits)
    }
    // Whether a signed (negative, magnitude) fits the type (Bits.fitsIn).
    fn fits(&self, negative: bool, magnitude: &Nat) -> bool {
        if self.signed {
            if negative { *magnitude <= self.sign_bit() } else { *magnitude < self.sign_bit() }
        } else {
            (!negative || magnitude.is_zero()) && *magnitude < Nat::power_of_two(self.bits)
        }
    }
    // Signed addition of (negative, magnitude) pairs.
    fn signed_add(a: (bool, Nat), b: (bool, Nat)) -> (bool, Nat) {
        if a.0 == b.0 {
            (a.0, a.1.add(&b.1))
        } else if b.1 <= a.1 {
            (a.0, a.1.sub(&b.1))
        } else {
            (b.0, b.1.sub(&a.1))
        }
    }

    pub fn binary(&self, op: Op, a: &Nat, b: &Nat) -> Nat {
        let truth = |t: bool| Nat::from_u64(u64::from(t));
        match op {
            Op::Add => self.wrap(a.add(b)),
            Op::Sub => self.wrap(a.add(&Nat::power_of_two(self.bits).sub(&self.wrap(b.clone())))),
            Op::Mul => self.wrap(a.mul(b)),
            Op::Div | Op::Rem => {
                if b.is_zero() {
                    return if op == Op::Div { self.all_ones() } else { a.clone() };
                }
                // Truncating: the quotient negative when the signs differ, the remainder with the dividend's sign.
                let ((na, ma), (nb, mb)) = (self.read(a), self.read(b));
                let (q, r) = ma.divrem(&mb);
                if op == Op::Div { self.repr(na != nb, &q) } else { self.repr(na, &r) }
            }
            Op::Min => {
                if self.order(b, a) == Ordering::Less { b.clone() } else { a.clone() }
            }
            Op::Max => {
                if self.order(a, b) == Ordering::Less { b.clone() } else { a.clone() }
            }
            Op::And => self.wrap(a.bitwise(b, |x, y| x & y)),
            Op::Or => self.wrap(a.bitwise(b, |x, y| x | y)),
            Op::Xor => self.wrap(a.bitwise(b, |x, y| x ^ y)),
            Op::Shl => self.wrap(a.shl(self.amount(b))),
            Op::Shr => {
                let k = self.amount(b);
                let (negative, magnitude) = self.read(a);
                if negative {
                    // Floor division of a negative value: the magnitude rounded up.
                    self.repr(true, &magnitude.add(&Nat::ones(k)).shr(k))
                } else {
                    a.shr(k)
                }
            }
            Op::Rotl | Op::Rotr => {
                let k = self.amount(b);
                let k = if op == Op::Rotl { k } else { self.bits - k };
                self.wrap(a.shl(k)).add(&a.shr(self.bits - k))
            }
            Op::CopySign => a.clone(),
            // base^exponent mod 2^bits by square-and-multiply over the exponent's `bits` bits (Ops.powerBits).
            Op::Pow => {
                let (mut base, mut acc) = (a.clone(), self.wrap(Nat::from_u64(1)));
                for i in 0..self.bits {
                    if b.bit(i) {
                        acc = self.wrap(acc.mul(&base));
                    }
                    base = self.wrap(base.mul(&base));
                }
                acc
            }
            Op::Eq => truth(a == b),
            Op::Ne => truth(a != b),
            Op::Lt => truth(self.order(a, b) == Ordering::Less),
            Op::Le => truth(self.order(a, b) != Ordering::Greater),
            Op::Gt => truth(self.order(a, b) == Ordering::Greater),
            Op::Ge => truth(self.order(a, b) != Ordering::Less),
            // -1 (all ones), 0 or 1 in the operand's type.
            Op::Cmp => match (a == b, self.order(a, b) == Ordering::Less) {
                (true, _) => Nat::zero(),
                (false, true) => self.all_ones(),
                (false, false) => Nat::from_u64(1),
            },
            Op::AddOverflows => {
                if self.signed {
                    let (n, m) = Self::signed_add(self.read(a), self.read(b));
                    truth(!self.fits(n, &m))
                } else {
                    truth(Nat::power_of_two(self.bits) <= a.add(b))
                }
            }
            Op::SubOverflows => {
                if self.signed {
                    let (nb, mb) = self.read(b);
                    let (n, m) = Self::signed_add(self.read(a), (!nb, mb));
                    truth(!self.fits(n, &m))
                } else {
                    truth(a < b)
                }
            }
            Op::MulOverflows => {
                if self.signed {
                    let ((na, ma), (nb, mb)) = (self.read(a), self.read(b));
                    truth(!self.fits(na != nb, &ma.mul(&mb)))
                } else {
                    truth(Nat::power_of_two(self.bits) <= a.mul(b))
                }
            }
            _ => unreachable!("{op:?} is not an Op2"),
        }
    }

    pub fn unary(&self, op: Op, a: &Nat) -> Nat {
        match op {
            Op::Not => self.all_ones().sub(&self.wrap(a.clone())),
            Op::Neg => self.neg(a),
            // abs only changes a negative signed value.
            Op::Abs => {
                if self.negative(a) { self.neg(a) } else { a.clone() }
            }
            Op::Popcount => Nat::from_u64(a.low_bits(self.bits).count_ones()),
            Op::LeadingZeros => Nat::from_u64(self.bits.saturating_sub(a.bit_length())),
            Op::TrailingZeros => Nat::from_u64(a.trailing_zeros().map_or(self.bits, |tz| tz.min(self.bits))),
            // The low bytesFor(bits) bytes in reverse order: a word as wide as those bytes.
            Op::SwapBytes => {
                let count = self.bits.div_ceil(BYTE_BITS);
                (0..count).fold(Nat::zero(), |built, i| built.shl(BYTE_BITS).add(&a.shr(i * BYTE_BITS).low_bits(BYTE_BITS)))
            }
            Op::ReverseBits => (0..self.bits).fold(Nat::zero(), |built, i| if a.bit(i) { built.add(&Nat::power_of_two(self.bits - 1 - i)) } else { built }),
            Op::Succ => self.wrap(a.add(&Nat::from_u64(1))),
            Op::Pred => self.wrap(a.add(&self.all_ones())),
            // Rounding ops leave an integer as it is.
            Op::Sqrt | Op::Ceil | Op::Floor | Op::Trunc | Op::Nearest => a.clone(),
            _ => unreachable!("{op:?} is not an integer Op1"),
        }
    }

    pub fn fma(&self, a: &Nat, b: &Nat, c: &Nat) -> Nat {
        self.wrap(a.mul(b).add(c))
    }
}
