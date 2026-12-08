//! Shapes, measured by their area: measure's trait implemented here, its generics called from here.
#![no_std]

use measure::Measure;

pub struct Rect {
    pub w: u32,
    pub h: u32,
}

pub struct Square(pub u32);

pub enum Shape {
    Rect(Rect),
    Square(Square),
}

impl Measure for Rect {
    /// Panics when the area overflows a u32.
    fn measure(&self) -> u32 {
        self.w * self.h
    }
}

impl Measure for Square {
    fn measure(&self) -> u32 {
        self.0 * self.0
    }
}

impl Measure for Shape {
    fn measure(&self) -> u32 {
        match self {
            Shape::Rect(r) => r.measure(),
            Shape::Square(s) => s.measure(),
        }
    }
}

/// The larger area of two rectangles, picked by measure's generic function.
pub fn larger_rect(a: Rect, b: Rect) -> u32 {
    let (x, y) = (a.measure(), b.measure());
    measure::pick(x > y, x, y)
}

/// A square's area shared among `parts`: panics, in measure, when there are none.
pub fn tile(side: u32, parts: u32) -> u32 {
    measure::share(Square(side).measure(), parts)
}

/// How many sides a square has: a static of this crate, beside measure's.
pub static SIDES: u32 = 4;

/// A square's perimeter, counted by measure's generic `times` at this crate's static.
pub fn perimeter(side: u32) -> u32 {
    measure::times(&Square(side), SIDES) / side
}
