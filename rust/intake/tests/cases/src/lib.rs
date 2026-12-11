//! MIR constructs for the lowering's width-1 check (rust/intake/tests/packages.rs). Every test checks its result
//! with [`check`], which divides by zero on a wrong answer, so a test passes, or panics, through MIR alone.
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

/// A loop over a slice through core's iterator.
pub fn sum(xs: &[u32]) -> u32 {
    let mut total = 0;
    for x in xs {
        total += *x;
    }
    total
}

/// An index with its bounds check.
pub fn at(xs: &[u8; 4], i: usize) -> u8 {
    xs[i]
}

/// A slice's element by a runtime index (bounds check on the slice's length).
pub fn nth(xs: &[u16], i: usize) -> u16 {
    xs[i]
}

/// `Option<&u32>`: `None` is the null niche.
pub fn deref_or_zero(v: Option<&u32>) -> u32 {
    match v {
        Some(x) => *x,
        None => 0,
    }
}

/// `Option<char>`: a niche past the last scalar value.
pub fn char_or(v: Option<char>, d: char) -> char {
    match v {
        Some(c) => c,
        None => d,
    }
}

/// An enum with a direct tag and fields of several types.
pub enum Shape {
    Dot,
    Line(u8),
    Box { w: u16, h: u32 },
}

pub fn size(s: &Shape) -> u32 {
    match s {
        Shape::Dot => 1,
        Shape::Line(n) => *n as u32,
        Shape::Box { w, h } => *w as u32 * *h,
    }
}

pub trait Area {
    fn area(&self) -> u32;
}

pub struct Square(pub u32);
pub struct Rect(pub u32, pub u32);

impl Area for Square {
    fn area(&self) -> u32 {
        self.0 * self.0
    }
}

impl Area for Rect {
    fn area(&self) -> u32 {
        self.0 * self.1
    }
}

/// Calls through vtables.
pub fn total(shapes: &[&dyn Area]) -> u32 {
    let mut t = 0;
    for s in shapes {
        t += s.area();
    }
    t
}

pub fn double(x: u32) -> u32 {
    x * 2
}

pub fn square(x: u32) -> u32 {
    x * x
}

/// A call through a function pointer.
pub fn apply(f: fn(u32) -> u32, x: u32) -> u32 {
    f(x)
}

/// A closure called twice (rust-call, its captures in its environment).
pub fn twice<F: Fn(u32) -> u32>(f: F, x: u32) -> u32 {
    f(f(x))
}

static mut COUNTER: u32 = 0;

/// A mutable static: one per run.
pub fn bump() -> u32 {
    unsafe {
        COUNTER += 1;
        COUNTER
    }
}

pub static TABLE: [u16; 4] = [10, 20, 30, 40];
pub static GREETING: &str = "hi";

/// A static array, and a static holding a pointer to a string literal.
pub fn table(i: usize) -> u16 {
    TABLE[i] + GREETING.len() as u16
}

/// A repeated array.
pub fn sevens() -> [u32; 5] {
    [7; 5]
}

/// Signed division: overflows on `MIN / -1`.
pub fn quotient(a: i32, b: i32) -> i32 {
    a / b
}

/// A shift: overflows when the amount is the width or more.
pub fn shifted(a: u32, s: u32) -> u32 {
    a << s
}

/// Floats: IEEE 754 binary64 arithmetic and a conversion.
pub fn scaled(a: f64, b: f64) -> u32 {
    (a * b + 0.5) as u32
}

/// Integer conversions, wrapping and sign-extending.
pub fn widen(a: i8) -> i64 {
    a as i64
}

pub fn narrow(a: u32) -> u8 {
    a as u8
}

/// A value with a destructor: dropping adds to the count it borrows.
pub struct Guard<'a>(pub &'a mut u32);

impl Drop for Guard<'_> {
    fn drop(&mut self) {
        *self.0 += 1;
    }
}

pub fn guarded(count: &mut u32) {
    let _a = Guard(count);
}

/// Tuples and structs moved and returned.
pub fn swap(p: (u32, u64)) -> (u64, u32) {
    (p.1, p.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sums() {
        check(sum(&[1, 2, 3, 4]) == 10);
        check(sum(&[]) == 0);
    }

    #[test]
    fn indexes() {
        check(at(&[5, 6, 7, 8], 2) == 7);
        check(nth(&[1, 2, 3], 1) == 2);
    }

    #[test]
    #[should_panic]
    fn index_out_of_bounds() {
        at(&[5, 6, 7, 8], 4);
    }

    #[test]
    #[should_panic]
    fn slice_out_of_bounds() {
        nth(&[1, 2, 3], 3);
    }

    #[test]
    fn niches() {
        let x = 9;
        check(deref_or_zero(Some(&x)) == 9);
        check(deref_or_zero(None) == 0);
        check(char_or(Some('a'), 'b') == 'a');
        check(char_or(None, 'b') == 'b');
    }

    #[test]
    fn enums() {
        check(size(&Shape::Dot) == 1);
        check(size(&Shape::Line(4)) == 4);
        check(size(&Shape::Box { w: 3, h: 5 }) == 15);
    }

    #[test]
    fn trait_objects() {
        check(total(&[&Square(3), &Rect(2, 5)]) == 19);
    }

    #[test]
    fn function_pointers() {
        check(apply(double, 4) == 8);
        check(apply(square, 4) == 16);
    }

    #[test]
    fn closures() {
        let k = 3;
        check(twice(|x| x + k, 1) == 7);
    }

    #[test]
    fn statics() {
        check(bump() == 1);
        check(bump() == 2);
        check(table(2) == 32);
    }

    #[test]
    fn repeats() {
        let a = sevens();
        check(a[0] + a[4] == 14);
    }

    #[test]
    #[should_panic]
    fn signed_overflow() {
        quotient(i32::MIN, -1);
    }

    #[test]
    fn signed_division() {
        check(quotient(-7, 2) == -3);
    }

    #[test]
    #[should_panic]
    fn shift_overflow() {
        shifted(1, 32);
    }

    #[test]
    fn floats() {
        check(scaled(1.5, 3.0) == 5);
    }

    #[test]
    fn conversions() {
        check(widen(-3) == -3);
        check(narrow(300) == 44);
    }

    #[test]
    fn drops() {
        let mut n = 0;
        guarded(&mut n);
        guarded(&mut n);
        check(n == 2);
    }

    #[test]
    fn tuples() {
        let (a, b) = swap((1, 2));
        check(a == 2 && b == 1);
    }
}
