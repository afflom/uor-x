//! core's and alloc's library code for the lowering's width-1 check (rust/intake/tests/packages.rs). Every test
//! checks its result with [`check`], which divides by zero on a wrong answer, so a test passes, or panics, through
//! MIR alone.
#![cfg_attr(not(test), no_std)]

extern crate alloc;

/// Panics (an `Assert` on division by zero) unless `ok`.
pub fn check(ok: bool) {
    if !ok {
        fail(0);
    }
}

fn fail(zero: u32) -> u32 {
    1 / zero
}

/// A `fmt::Write` into a fixed buffer.
pub struct Buffer {
    bytes: [u8; 128],
    len: usize,
}

impl Buffer {
    pub fn new() -> Self {
        Buffer { bytes: [0; 128], len: 0 }
    }

    pub fn as_str(&self) -> &str {
        core::str::from_utf8(&self.bytes[..self.len]).unwrap_or("")
    }
}

impl core::fmt::Write for Buffer {
    fn write_str(&mut self, s: &str) -> core::fmt::Result {
        let end = self.len + s.len();
        if end > self.bytes.len() {
            return Err(core::fmt::Error);
        }
        self.bytes[self.len..end].copy_from_slice(s.as_bytes());
        self.len = end;
        Ok(())
    }
}

#[cfg(test)]
mod iterators {
    use super::*;
    use core::hint::black_box;

    #[test]
    fn adapters() {
        let xs = black_box([3u32, 1, 4, 1, 5, 9, 2, 6]);
        let evens: u32 = xs.iter().filter(|x| *x % 2 == 0).map(|x| x * 10).sum();
        check(evens == 120);
        let pairs = xs.iter().zip(xs.iter().skip(1)).filter(|(a, b)| a < b).count();
        check(pairs == 4);
        check(xs.iter().rev().position(|&x| x == 1) == Some(4));
        check(xs.iter().copied().max() == Some(9) && xs.iter().copied().min() == Some(1));
        check(xs.iter().enumerate().fold(0, |acc, (i, x)| acc + i as u32 * x) == 131);
        check((1..=4).chain(7..9).product::<u32>() == 24 * 56);
        check(xs.windows(2).all(|w| w[0] != w[1]));
        check(xs.chunks(3).map(|c| c.len()).eq([3, 3, 2]));
        let mut it = (0..10).step_by(3).peekable();
        check(it.peek() == Some(&0) && it.nth(2) == Some(6) && it.next() == Some(9) && it.next().is_none());
        check("a,bb,,ccc".split(',').map(str::len).eq([1, 2, 0, 3]));
        check("héllo".chars().rev().eq("olléh".chars()));
    }

    #[test]
    fn sorting() {
        let mut xs = black_box([5i32, -3, 8, 0, -3, 7, 2, 1, 9, -6, 4]);
        xs.sort_unstable();
        check(xs == [-6, -3, -3, 0, 1, 2, 4, 5, 7, 8, 9]);
        xs.sort_by(|a, b| b.cmp(a));
        check(xs[0] == 9 && xs[10] == -6);
        check(xs.binary_search_by(|x| 4.cmp(x)) == Ok(4));
    }
}

#[cfg(test)]
mod formatting {
    use super::*;
    use core::fmt::Write;
    use core::hint::black_box;

    /// Its fields are read only by its `Debug`.
    #[derive(Debug)]
    #[allow(dead_code)]
    struct Point {
        x: i32,
        y: Option<u8>,
    }

    fn written(args: core::fmt::Arguments) -> Buffer {
        let mut b = Buffer::new();
        check(b.write_fmt(args).is_ok());
        b
    }

    #[test]
    fn integers() {
        let n = black_box(-1234i32);
        check(written(format_args!("{n}")).as_str() == "-1234");
        check(written(format_args!("{:x} {:#X} {:o} {:b}", 255u32, 255u8, 8u8, 5u8)).as_str() == "ff 0xFF 10 101");
        check(written(format_args!("[{:>6}] [{:<4}] [{:^5}] [{:06}]", 42, 7, 1, -5)).as_str() == "[    42] [7   ] [  1  ] [-00005]");
        check(written(format_args!("{}", u128::MAX)).as_str() == "340282366920938463463374607431768211455");
        check(written(format_args!("{}", i64::MIN)).as_str() == "-9223372036854775808");
    }

    #[test]
    fn floats() {
        let x = black_box(3.25f64);
        check(written(format_args!("{x}")).as_str() == "3.25");
        check(written(format_args!("{:.3}", 2.0f32 / 3.0)).as_str() == "0.667");
        check(written(format_args!("{}", 0.1f64 + 0.2)).as_str() == "0.30000000000000004");
        check(written(format_args!("{:e}", 1500.0f64)).as_str() == "1.5e3");
        check(written(format_args!("{} {} {}", f64::NAN, f32::INFINITY, -0.0f64)).as_str() == "NaN inf -0");
        check(written(format_args!("{}", 1e21f64)).as_str() == "1000000000000000000000");
    }

    #[test]
    fn debug() {
        let p = Point { x: black_box(-1), y: Some(2) };
        check(written(format_args!("{p:?}")).as_str() == "Point { x: -1, y: Some(2) }");
        check(written(format_args!("{:?}", ("a\n", 'é', [1u8, 2]))).as_str() == "(\"a\\n\", 'é', [1, 2])");
        check(written(format_args!("{:#?}", Some(1))).as_str() == "Some(\n    1,\n)");
    }

    #[test]
    fn overflowing_buffer() {
        let mut b = Buffer::new();
        let long = black_box([7u8; 200]);
        check(write!(b, "{long:?}").is_err());
    }
}

#[cfg(test)]
mod collections {
    use super::*;
    use alloc::boxed::Box;
    use alloc::collections::BTreeMap;
    use alloc::format;
    use alloc::rc::Rc;
    use alloc::string::{String, ToString};
    use alloc::vec::Vec;
    use core::hint::black_box;

    #[test]
    fn vectors() {
        let mut v: Vec<u32> = Vec::new();
        for i in 0..black_box(100) {
            v.push(i * i);
        }
        check(v.len() == 100 && v[99] == 9801);
        v.retain(|x| x % 3 == 0);
        check(v.len() == 34);
        v.truncate(3);
        v.extend_from_slice(&[1, 2]);
        v.insert(1, 7);
        check(v == [0, 7, 9, 36, 1, 2]);
        check(v.pop() == Some(2) && v.remove(0) == 0);
        let w: Vec<u32> = v.iter().map(|x| x + 1).collect();
        check(w == [8, 10, 37, 2]);
        let mut sorted = w.clone();
        sorted.sort();
        check(sorted == [2, 8, 10, 37]);
        let nested = alloc::vec![alloc::vec![1u8; 3]; 2];
        check(nested.concat() == [1u8; 6]);
    }

    #[test]
    fn strings() {
        let mut s = String::from("lane");
        s.push('s');
        s.push_str(" at width ");
        s += &black_box(1u32).to_string();
        check(s == "lanes at width 1");
        check(s.to_uppercase() == "LANES AT WIDTH 1");
        let words: Vec<&str> = s.split_whitespace().collect();
        check(words.len() == 4 && words[3] == "1");
        let f = format!("{}-{:03}-{:?}", "x", black_box(7), 'y');
        check(f == "x-007-'y'");
        check(alloc::vec!["a", "b", "c"].join("/") == "a/b/c");
        check(s.replace("width", "w") == "lanes at w 1");
    }

    #[test]
    fn maps() {
        let mut m = BTreeMap::new();
        for (i, w) in ["delta", "alpha", "charlie", "bravo", "echo"].iter().enumerate() {
            m.insert(*w, black_box(i));
        }
        check(m.len() == 5 && m["charlie"] == 2);
        check(m.keys().copied().eq(["alpha", "bravo", "charlie", "delta", "echo"]));
        check(m.remove("bravo") == Some(3) && !m.contains_key("bravo"));
        *m.entry("alpha").or_insert(0) += 10;
        check(m["alpha"] == 11);
        let mut big = BTreeMap::new();
        for i in 0..black_box(200u32) {
            big.insert((i * 37) % 200, i);
        }
        check(big.len() == 200 && big.range(10..15).count() == 5);
        check(big.first_key_value().map(|(k, _)| *k) == Some(0));
    }

    #[test]
    fn boxes() {
        let b: Box<dyn Fn(u32) -> u32> = Box::new(move |x| x + black_box(1));
        check(b(2) == 3);
        let r = Rc::new(black_box(String::from("shared")));
        let r2 = Rc::clone(&r);
        check(Rc::strong_count(&r) == 2 && *r2 == "shared");
        drop(r);
        check(Rc::strong_count(&r2) == 1);
        let list: Box<[u16]> = alloc::vec![1, 2, 3].into_boxed_slice();
        check(list.iter().sum::<u16>() == 6);
    }
}
