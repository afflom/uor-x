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

/// A size shared in `parts`: panics when there are none.
pub fn share(size: u32, parts: u32) -> u32 {
    size / parts
}
