//! IEEE 754 binary floating point: the map from core's float types to the
//! model's one definition of every binary format.
//!
//! A format is the pair (exponent width, fraction width), and core's own
//! constants give it: `BITS`, `MANTISSA_DIGITS` and `MAX_EXP` of
//! `library/core/src/num/f*.rs`. A value is held as its bit pattern, a `Nat`
//! below `2^BITS`. So `to_bits`, `from_bits`, classification, comparison
//! and the sign operations are exact by construction.
//!
//! The model is LexLean, written once: the `float*` definitions the
//! evaluator imports. Each definition takes the format's two widths
//! first, and nothing in it is written for one width. Arithmetic is correctly rounded as IEEE 754
//! §4.3.1 defines it, to nearest with ties to even. The exact result is
//! formed in `Nat`, with a sticky bit where it is not finite (division,
//! square root), and one rounder, `floatRound`, packs it. Where an input is
//! NaN, the result is that NaN, quieted (the first operand's, then the
//! second's). Where an operation makes a NaN of its own, the result is the
//! positive quiet NaN core's `NAN` is. Both are NaNs that Rust's semantics
//! allow (the `f32` docs, "NaN bit patterns").
//!
//! A literal's bit pattern is data the embedding computes here, exactly,
//! for any format: the correctly rounded value IEEE 754 defines is unique,
//! so it is the model's `floatOfDecimal`'s. The tests check it against the
//! host's own parse of `f32` and `f64` text.

use std::collections::BTreeMap;
use std::path::Path;

use num_bigint::BigUint;
use num_traits::{One, Zero};

/// An IEEE 754 binary interchange format.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct Format {
    /// The exponent field's width.
    pub(crate) exp: u32,
    /// The fraction field's width: `MANTISSA_DIGITS - 1`.
    pub(crate) frac: u32,
}

impl Format {
    /// The format of `BITS`, `MANTISSA_DIGITS` and `MAX_EXP`, when they
    /// describe a binary interchange format: the exponent field is what is
    /// left after the sign and the fraction, and `MAX_EXP` is `2^(exp-1)`.
    pub(crate) fn from_core(bits: u32, digits: u32, max_exp: i64) -> Option<Format> {
        let exp = bits.checked_sub(digits)?;
        let frac = digits.checked_sub(1)?;
        (exp >= 2 && frac >= 1 && exp < 63 && max_exp == 1i64 << (exp - 1))
            .then_some(Format { exp, frac })
    }
}

/// The formats of the float types core defines: every module of
/// `library/core/src/num` whose inherent `impl` of the type it is named
/// for states `BITS`, `MANTISSA_DIGITS` and `MAX_EXP` as literals.
pub(crate) fn formats(library: &Path) -> BTreeMap<String, Format> {
    let dir = library.join("core").join("src").join("num");
    let mut out = BTreeMap::new();
    for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let Some(ty) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        if let Some(f) = format_of(&text, ty) {
            out.insert(ty.to_string(), f);
        }
    }
    out
}

/// The format the inherent `impl` block of float type `ty` states in a
/// float module's source, by its constants' integer literals.
pub(crate) fn format_of(source: &str, ty: &str) -> Option<Format> {
    let file = crate::mir::core::parse_source(source)?;
    let constants: BTreeMap<String, i64> = file
        .items
        .iter()
        .filter_map(|item| match item {
            syn::Item::Impl(i) if i.trait_.is_none() => Some(i),
            _ => None,
        })
        .filter(|i| matches!(&*i.self_ty, syn::Type::Path(p) if p.path.is_ident(ty)))
        .flat_map(|i| &i.items)
        .filter_map(|item| match item {
            syn::ImplItem::Const(syn::ImplItemConst {
                ident,
                expr:
                    syn::Expr::Lit(syn::ExprLit {
                        lit: syn::Lit::Int(n),
                        ..
                    }),
                ..
            }) => Some((ident.to_string(), n.base10_parse().ok()?)),
            _ => None,
        })
        .collect();
    let constant = |name: &str| constants.get(name).copied();
    let bits = u32::try_from(constant("BITS")?).ok()?;
    let digits = u32::try_from(constant("MANTISSA_DIGITS")?).ok()?;
    Format::from_core(bits, digits, constant("MAX_EXP")?)
}

/// A float literal as MIR prints it, without its type (`1.0E+16`, `-0`,
/// `9.99999974E-5`, `+Inf`, `NaN`), or one of the constants IEEE 754
/// fixes for the format by core's name for it (`NAN`, `MAX`, ...): its bit
/// pattern, the decimal value rounded to nearest, ties to even.
pub(crate) fn literal(f: Format, text: &str) -> Option<BigUint> {
    if let Some((_, constant)) = NAMED.iter().find(|(n, _)| *n == text) {
        return Some(constant(f));
    }
    let (negative, body) = match text.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, text.strip_prefix('+').unwrap_or(text)),
    };
    let magnitude = match body {
        "Inf" => f.inf(),
        "NaN" => f.nan(),
        _ => {
            let (mantissa, exp10) = match body.split_once(['e', 'E']) {
                Some((m, e)) => (m, e.trim_start_matches('+').parse::<i64>().ok()?),
                None => (body, 0),
            };
            let (int, frac) = mantissa.split_once('.').unwrap_or((mantissa, ""));
            if int.is_empty() || !int.chars().chain(frac.chars()).all(|c| c.is_ascii_digit()) {
                return None;
            }
            let digits: BigUint = format!("{int}{frac}").parse().ok()?;
            f.of_decimal(&digits, exp10 - i64::try_from(frac.len()).ok()?)
        }
    };
    Some(f.signed(negative, magnitude))
}

/// Core's constants that IEEE 754 fixes for a format, and each one's bit
/// pattern.
const NAMED: &[(&str, fn(Format) -> BigUint)] = &[
    ("NAN", Format::nan),
    ("INFINITY", Format::inf),
    ("NEG_INFINITY", |f| f.signed(true, f.inf())),
    ("MAX", Format::max),
    ("MIN", |f| f.signed(true, f.max())),
    ("MIN_POSITIVE", Format::unit),
    ("EPSILON", Format::epsilon),
];

/// The encoding of a binary interchange format (IEEE 754 §3.4): a sign
/// bit, then the biased exponent field, then the fraction field.
impl Format {
    /// The fraction field's unit: the biased exponent 1's, so the least
    /// normal magnitude.
    fn unit(self) -> BigUint {
        BigUint::one() << self.frac
    }

    /// The sign bit, above the exponent and fraction fields.
    fn sign(self) -> BigUint {
        BigUint::one() << (self.exp + self.frac)
    }

    /// The exponent bias, `2^(exp-1) - 1`, which is also `emax`
    /// (§3.3, `emin = 1 - emax`).
    fn bias(self) -> i64 {
        (1i64 << (self.exp - 1)) - 1
    }

    /// Infinity: the exponent field all ones, the fraction zero.
    fn inf(self) -> BigUint {
        ((BigUint::one() << self.exp) - 1u32) << self.frac
    }

    /// The positive quiet NaN: infinity's exponent with the fraction's
    /// leading bit, the quiet bit (§6.2.1), set; core's `NAN`.
    fn nan(self) -> BigUint {
        self.inf() + (BigUint::one() << (self.frac - 1))
    }

    /// The greatest finite magnitude, the pattern below infinity's.
    fn max(self) -> BigUint {
        self.inf() - 1u32
    }

    /// The gap from 1 to the next value, `2^-frac`: the biased exponent
    /// `bias - frac` over a zero fraction.
    fn epsilon(self) -> BigUint {
        self.of_ratio(&BigUint::one(), &self.unit())
    }

    fn signed(self, negative: bool, magnitude: BigUint) -> BigUint {
        if negative {
            self.sign() + magnitude
        } else {
            magnitude
        }
    }

    /// The magnitude of `digits * 10^exp10`, rounded as `of_ratio` rounds.
    fn of_decimal(self, digits: &BigUint, exp10: i64) -> BigUint {
        let power = |k: i64| BigUint::from(10u32).pow(u32::try_from(k.max(0)).unwrap_or(u32::MAX));
        self.of_ratio(&(digits * power(exp10)), &power(-exp10))
    }

    /// The magnitude of `num / den`, rounded to nearest, ties to even
    /// (§4.3.1), and past the greatest finite magnitude, infinity (§7.4).
    fn of_ratio(self, num: &BigUint, den: &BigUint) -> BigUint {
        if num.is_zero() {
            return BigUint::zero();
        }
        // The ratio times `2^shift`, as a numerator and a denominator.
        let scaled = |shift: i64| {
            (
                num << shift.max(0).unsigned_abs(),
                den << shift.min(0).unsigned_abs(),
            )
        };
        // `k`, the exponent of the ratio's leading bit: `2^k <= num/den < 2^(k+1)`.
        let width = |n: &BigUint| i64::try_from(n.bits()).unwrap_or(i64::MAX);
        let mut k = width(num) - width(den);
        let (n, d) = scaled(-k);
        if n < d {
            k -= 1;
        }
        // The significand at exponent `e`: the leading bit's, or, below the
        // least normal exponent `emin = 1 - bias`, emin's (a subnormal).
        let emin = 1 - self.bias();
        let mut e = k.max(emin);
        let (n, d) = scaled(i64::from(self.frac) - e);
        let (mut q, r) = (&n / &d, &n % &d);
        let twice = r << 1u32;
        if twice > d || (twice == d && q.bit(0)) {
            q += 1u32;
        }
        if q == self.unit() << 1u32 {
            q >>= 1u32;
            e += 1;
        }
        if e > self.bias() {
            return self.inf();
        }
        if q < self.unit() {
            return q;
        }
        // A normal value: the biased exponent `e + bias`, then the fraction
        // less its implicit leading bit.
        (BigUint::from((e + self.bias()).unsigned_abs()) << self.frac) + q - self.unit()
    }
}

#[cfg(test)]
mod tests {
    //! Literals against the host's own reading of them: Rust's `f32` and
    //! `f64` parse decimal text correctly rounded, so their `to_bits` is
    //! the oracle; `f16` and `f128` against the patterns IEEE 754 gives.

    use super::*;

    const F16: Format = Format { exp: 5, frac: 10 };
    const F32: Format = Format { exp: 8, frac: 23 };
    const F64: Format = Format { exp: 11, frac: 52 };
    const F128: Format = Format { exp: 15, frac: 112 };

    fn xorshift(seed: &mut u64) -> u64 {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 7;
        *seed ^= *seed << 17;
        *seed
    }

    fn bits(f: Format, text: &str) -> u128 {
        let pattern = literal(f, text).unwrap_or_else(|| panic!("{text}"));
        u128::try_from(pattern).unwrap()
    }

    /// The texts of `x` MIR may print: Rust's shortest round trip, plain
    /// and in scientific form, and a longer one that is not the value's own.
    fn texts(x: f64) -> Vec<String> {
        vec![
            format!("{x:?}"),
            format!("{x:e}").replace('e', "E"),
            format!("{x:.30e}"),
        ]
    }

    #[test]
    fn formats_are_read_from_cores_constants() {
        let src = "impl f32 {\n    pub const BITS: u32 = 32;\n    pub const MANTISSA_DIGITS: u32 = 24;\n    pub const MAX_EXP: i32 = 128;\n}";
        assert_eq!(format_of(src, "f32"), Some(F32));
        assert_eq!(format_of(src, "f64"), None);
        let f128 = "impl f128 { pub const BITS: u32 = 128; pub const MANTISSA_DIGITS: u32 = 113; pub const MAX_EXP: i32 = 16_384; }";
        assert_eq!(format_of(f128, "f128"), Some(F128));
        assert_eq!(Format::from_core(32, 24, 127), None);
    }

    #[test]
    fn literals_are_the_hosts() {
        let mut seed = 0x9e37_79b9_7f4a_7c15_u64;
        let mut xs: Vec<u64> = (0..2000).map(|_| xorshift(&mut seed)).collect();
        xs.extend([
            0,
            1,
            0x000f_ffff_ffff_ffff,
            0x0010_0000_0000_0000,
            0x7fef_ffff_ffff_ffff,
        ]);
        for r in xs {
            let x = f64::from_bits(r);
            if !x.is_finite() {
                continue;
            }
            for text in texts(x) {
                assert_eq!(
                    bits(F64, &text),
                    u128::from(text.parse::<f64>().unwrap().to_bits()),
                    "{text}"
                );
            }
            let y = f32::from_bits(r as u32);
            if y.is_finite() {
                for text in texts(f64::from(y)) {
                    assert_eq!(
                        bits(F32, &text),
                        u128::from(text.parse::<f32>().unwrap().to_bits()),
                        "{text}"
                    );
                }
            }
        }
        for text in [
            "0",
            "-0",
            "1",
            "0.1",
            "9.99999974E-5",
            "1.0E+10",
            "3.4028235E+38",
            "1.0E-45",
            "1.0E+39",
            "7.0E-46",
            "1.0E+22",
            "2.2250738585072014E-308",
            "5.0E-324",
            "2.4703282292062328E-324",
            "1.7976931348623158E+308",
            "1.8E+308",
        ] {
            assert_eq!(
                bits(F32, text),
                u128::from(text.parse::<f32>().unwrap().to_bits()),
                "{text}"
            );
            assert_eq!(
                bits(F64, text),
                u128::from(text.parse::<f64>().unwrap().to_bits()),
                "{text}"
            );
        }
        for (text, host) in [
            ("+Inf", f64::INFINITY),
            ("-Inf", f64::NEG_INFINITY),
            ("NaN", f64::NAN),
            ("-NaN", -f64::NAN),
        ] {
            assert_eq!(bits(F64, text), u128::from(host.to_bits()), "{text}");
        }
    }

    #[test]
    fn named_constants_are_the_hosts() {
        for (name, host) in [
            ("NAN", f32::NAN),
            ("INFINITY", f32::INFINITY),
            ("NEG_INFINITY", f32::NEG_INFINITY),
            ("MAX", f32::MAX),
            ("MIN", f32::MIN),
            ("MIN_POSITIVE", f32::MIN_POSITIVE),
            ("EPSILON", f32::EPSILON),
        ] {
            assert_eq!(bits(F32, name), u128::from(host.to_bits()), "{name}");
        }
        for (name, host) in [
            ("MAX", f64::MAX),
            ("MIN_POSITIVE", f64::MIN_POSITIVE),
            ("EPSILON", f64::EPSILON),
        ] {
            assert_eq!(bits(F64, name), u128::from(host.to_bits()), "{name}");
        }
    }

    /// `f16` and `f128`, which the host reads only on nightly: patterns
    /// IEEE 754's binary16 and binary128 give.
    #[test]
    fn other_formats_round_alike() {
        for (text, pattern) in [
            ("1", 0x3c00),
            ("65504", 0x7bff),
            ("65519", 0x7bff),
            ("65520", 0x7c00),
            ("6.1035156E-5", 0x0400),
            ("5.9604645E-8", 0x0001),
            ("2.9802322E-8", 0x0000),
            ("2.9802323E-8", 0x0001),
            ("0.1", 0x2e66),
            ("MAX", 0x7bff),
            ("EPSILON", 0x1400),
            ("NAN", 0x7e00),
        ] {
            assert_eq!(bits(F16, text), pattern, "{text}");
        }
        assert_eq!(bits(F128, "1"), 0x3fff << 112);
        assert_eq!(bits(F128, "-2"), (0xc000 << 112));
        assert_eq!(bits(F128, "MIN_POSITIVE"), 1 << 112);
        assert_eq!(bits(F128, "1.0E+4933"), 0x7fff << 112);
    }
}
