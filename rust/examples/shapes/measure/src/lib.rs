//! A trait, and generics over any type: the crate the others build on.
#![no_std]

/// Something with a size.
pub trait Measure {
    fn measure(&self) -> u32;
}

/// `a` when `first`, else `b`, whatever their type.
pub fn pick<T>(first: bool, a: T, b: T) -> T {
    if first { a } else { b }
}

/// Two values of one type.
pub struct Pair<T> {
    pub a: T,
    pub b: T,
}

impl<T> Pair<T> {
    /// The pair the other way round.
    pub fn swap(self) -> Pair<T> {
        Pair { a: self.b, b: self.a }
    }
}

/// A pair measures as its two sizes together: the trait called at the generic type, in a generic impl of the trait.
impl<T: Measure> Measure for Pair<T> {
    fn measure(&self) -> u32 {
        self.a.measure() + self.b.measure()
    }
}

/// A size shared in `parts`: panics when there are none.
pub fn share(size: u32, parts: u32) -> u32 {
    size / parts
}

/// A value's size counted `times` over, whatever its type: the trait called at the generic type, panicking when the
/// total overflows a u32.
pub fn times<T: Measure>(value: &T, times: u32) -> u32 {
    value.measure() * times
}

/// The larger size of two values, whatever their type: through `times`, so the generic type reaches the trait call
/// through another generic body.
pub fn larger<T: Measure>(a: &T, b: &T) -> u32 {
    let (x, y) = (times(a, UNIT), times(b, UNIT));
    pick(x >= y, x, y)
}

/// The count one item is: a static of this crate.
pub static UNIT: u32 = 1;
