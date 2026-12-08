//! The program: it uses shapes and measure, and implements measure's trait for a type of its own. Its tests call
//! across all three crates: measure's generics at shapes' types, shapes' implementations of measure's trait, and
//! panics raised in another crate than the test's.
#![cfg_attr(not(test), no_std)]

use measure::{Measure, Pair, UNIT};
use shapes::{Rect, Shape, Square};

/// A length, measured by itself.
pub struct Line(pub u32);

impl Measure for Line {
    fn measure(&self) -> u32 {
        self.0
    }
}

/// A rectangle's and a square's areas together: panics when they overflow a u32.
pub fn floor(w: u32, h: u32, side: u32) -> u32 {
    Shape::Rect(Rect { w, h }).measure() + Shape::Square(Square(side)).measure()
}

/// The longer of two lines.
pub fn longest(a: u32, b: u32) -> u32 {
    let (x, y) = (Line(a).measure(), Line(b).measure());
    measure::pick(x >= y, x, y)
}

/// The area of the rectangle measure's generic `pick` picks.
pub fn picked(first: bool, w: u32, h: u32) -> u32 {
    measure::pick(first, Rect { w, h }, Rect { w: h, h }).measure()
}

/// The first area of a pair of rectangles swapped by measure's generic method.
pub fn swapped(w: u32, h: u32) -> u32 {
    let pair = Pair { a: Rect { w, h: 1 }, b: Rect { w: h, h: 1 } };
    pair.swap().a.measure()
}

/// The larger of a rectangle's and a square's areas, by measure's generic `larger` at shapes' type.
pub fn larger_shape(w: u32, h: u32, side: u32) -> u32 {
    measure::larger(&Shape::Rect(Rect { w, h }), &Shape::Square(Square(side)))
}

/// A pair of rectangles' areas together, `times` over: measure's generic impl of its trait, reached through its
/// generic `times`.
pub fn pair_area(w: u32, h: u32, times: u32) -> u32 {
    measure::times(&Pair { a: Rect { w, h }, b: Rect { w: h, h: w } }, times)
}

/// A line's length in units, by measure's generic `times` at this crate's type and measure's static.
pub fn units(length: u32) -> u32 {
    measure::times(&Line(length), UNIT)
}

/// How many statics: one of each crate, read in this one.
pub static CRATES: u32 = 3;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn floors_add() {
        let _ = floor(2, 3, 4) - 22;
    }

    #[test]
    fn longest_wins() {
        let _ = longest(7, 9) - 9;
        let _ = longest(9, 7) - 9;
    }

    #[test]
    fn larger_rect_wins() {
        let _ = shapes::larger_rect(Rect { w: 2, h: 5 }, Rect { w: 3, h: 3 }) - 10;
    }

    #[test]
    fn picks_rects() {
        let _ = picked(true, 2, 3) - 6;
        let _ = picked(false, 2, 3) - 9;
    }

    #[test]
    fn pairs_swap() {
        let _ = swapped(4, 7) - 7;
    }

    #[test]
    fn tiles_share() {
        let _ = shapes::tile(6, 4) - 9;
    }

    #[test]
    #[should_panic]
    fn tiles_by_zero() {
        shapes::tile(6, 0);
    }

    #[test]
    #[should_panic]
    fn rect_overflows() {
        floor(65_536, 65_536, 1);
    }

    #[test]
    #[should_panic]
    fn floor_overflows() {
        floor(65_535, 65_535, 1_000);
    }

    #[test]
    fn shapes_compare() {
        let _ = larger_shape(2, 3, 2) - 6;
        let _ = larger_shape(2, 3, 3) - 9;
    }

    #[test]
    fn pairs_measure() {
        let _ = pair_area(2, 3, 2) - 24;
    }

    #[test]
    #[should_panic]
    fn pairs_overflow() {
        pair_area(65_536, 1, 65_536);
    }

    #[test]
    fn statics_link() {
        let _ = units(5) - 5;
        let _ = shapes::perimeter(3) - 12;
        let _ = CRATES - 3;
    }
}
