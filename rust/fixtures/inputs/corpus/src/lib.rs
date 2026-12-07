//! Scalar functions for the core + rust identity corpus: each takes only
//! integers, bools or chars, so the front end draws inputs for it, and calls
//! nothing outside the crate, so every body links.

pub fn add(a: u32, b: u32) -> u32 { a + b }
pub fn sub_i8(a: i8, b: i8) -> i8 { a - b }
pub fn div(a: i32, b: i32) -> i32 { a / b }
pub fn rem(a: u16, b: u16) -> u16 { a % b }
pub fn neg(x: i64) -> i64 { -x }
pub fn not_bits(x: u8) -> u8 { !x }
pub fn shifts(x: u32, s: u32) -> u32 { (x << (s & 31)) ^ (x >> 3) }
pub fn mul_wide(a: u16, b: u16) -> u32 { a as u32 * b as u32 }
pub fn as_byte(x: i32) -> u8 { x as u8 }
pub fn widen(x: i8) -> i64 { x as i64 }
pub fn bool_ops(a: bool, b: bool) -> bool { (a && !b) || (b ^ a) }
pub fn pick(b: bool, x: u16, y: u16) -> u16 { if b { x } else { y } }
pub fn max3(a: u8, b: u8, c: u8) -> u8 { let mut m = a; if b > m { m = b } if c > m { m = c } m }
pub fn classify(x: i16) -> u8 { match x { i16::MIN..=-1 => 0, 0 => 1, 1..=9 => 2, _ => 3 } }
pub fn char_next(c: char) -> u32 { c as u32 + 1 }
pub fn is_digit(c: char) -> bool { matches!(c, '0'..='9') }

pub fn triangle(n: u8) -> u32 {
    let mut total = 0u32;
    let mut i = 0u8;
    while i < n { i += 1; total += i as u32; }
    total
}

pub fn fact(n: u8) -> u64 {
    let mut r = 1u64;
    let mut i = 1u64;
    while i <= n as u64 { r *= i; i += 1; }
    r
}

pub fn gcd(a: u32, b: u32) -> u32 { if b == 0 { a } else { gcd(b, a % b) } }

pub fn at(i: usize) -> u8 { let a = [10u8, 20, 30, 40]; a[i] }

pub fn tuple_swap(a: u8, b: u8) -> u16 { let (p, q) = (b, a); (p as u16) * 256 + q as u16 }

pub struct Point { x: i32, y: i32 }
pub fn manhattan(a: i32, b: i32) -> i64 { let p = Point { x: a, y: b }; (p.x as i64).abs_diff(0) as i64 + if p.y < 0 { -(p.y as i64) } else { p.y as i64 } }

pub enum Sign { Negative, Zero, Positive }
fn sign_of(x: i32) -> Sign { if x < 0 { Sign::Negative } else if x == 0 { Sign::Zero } else { Sign::Positive } }
pub fn sign(x: i32) -> i8 { match sign_of(x) { Sign::Negative => -1, Sign::Zero => 0, Sign::Positive => 1 } }

fn id<T: Copy>(x: T) -> T { x }
pub fn generic(a: u64, b: bool) -> u64 { if id(b) { id(a) } else { 0 } }

pub fn closure(a: u32) -> u32 { let k = 3u32; let f = |x: u32| x * k; f(a) }

pub static TABLE: [u8; 3] = [7, 8, 9];
pub fn table(i: usize) -> u8 { TABLE[i % 3] }

pub fn bytes(x: u32) -> u8 { let b: [u8; 4] = unsafe { core::mem::transmute(x) }; b[0] }
pub fn to_float_and_back(a: u32) -> u32 { (a as f64 * 1.5) as u32 }
pub fn float_cmp(a: i32, b: i32) -> bool { (a as f32) < (b as f32) }
