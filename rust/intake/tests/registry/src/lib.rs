//! Registry crates for the lowering's width-1 check (rust/intake/tests/packages.rs): each test uses a crate from
//! crates.io the way a program would, and checks its result with [`check`], which divides by zero on a wrong answer.
#![cfg_attr(not(test), no_std)]

/// Panics (an `Assert` on division by zero) unless `ok`.
pub fn check(ok: bool) {
    if !ok {
        fail(0);
    }
}

fn fail(zero: u32) -> u32 {
    1 / zero
}

/// `itoa`: an integer's decimal digits, written into a stack buffer.
pub fn decimal(n: i64, expected: &[u8]) -> bool {
    let mut buffer = itoa::Buffer::new();
    let text = buffer.format(n).as_bytes();
    let mut same = text.len() == expected.len();
    let mut i = 0;
    while same && i < text.len() {
        same = text[i] == expected[i];
        i += 1;
    }
    same
}

#[cfg(test)]
mod tests {
    use super::*;
    use smallvec::SmallVec;

    #[test]
    fn itoa_formats() {
        check(decimal(0, b"0"));
        check(decimal(-9_007_199_254_740_993, b"-9007199254740993"));
        check(decimal(i64::MAX, b"9223372036854775807"));
    }

    #[test]
    fn smallvec_inline_then_heap() {
        let mut v: SmallVec<[u32; 4]> = SmallVec::new();
        for i in 0..4 {
            v.push(i * 3);
        }
        check(!v.spilled());
        v.push(12);
        check(v.spilled() && v.len() == 5 && v[4] == 12 && v[1] == 3);
    }

    #[test]
    fn hashbrown_counts() {
        let mut counts: hashbrown::HashMap<u32, u32> = hashbrown::HashMap::new();
        for x in [3u32, 1, 3, 2, 3, 1] {
            *counts.entry(x).or_insert(0) += 1;
        }
        check(counts.len() == 3 && counts[&3] == 3 && counts[&1] == 2 && counts[&2] == 1);
    }

    #[test]
    fn regex_matches() {
        let re = regex::Regex::new(r"^(\w+)@(\w+)\.org$").unwrap();
        let caps = re.captures("lanes@uor.org").unwrap();
        check(&caps[1] == "lanes" && &caps[2] == "uor");
        check(!re.is_match("not an address"));
    }

    #[test]
    #[should_panic]
    fn smallvec_out_of_bounds_panics() {
        let v: SmallVec<[u8; 2]> = SmallVec::from_slice(&[1, 2]);
        check(v[2] == 0);
    }
}
