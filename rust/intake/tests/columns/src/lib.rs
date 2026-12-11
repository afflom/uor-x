//! Values of each shape the column plan covers (rust/intake/src/columns.rs). The tests only reach the types, so the
//! intake records their layouts; each checks a value with `assert!` (not `assert_eq!`, whose `Debug` formatting would
//! bring core::fmt's types into the intake) so cargo test has an outcome to give.
#![cfg_attr(not(test), no_std)]

extern crate alloc;

use alloc::boxed::Box;
use alloc::string::String;
use alloc::vec::Vec;
use core::cmp::Ordering;
use core::num::NonZeroU32;

/// A struct of two scalars.
#[derive(Clone, Copy, PartialEq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

/// A struct of a struct, a float, a bool and a char: rustc reorders its fields, and the plan follows its offsets.
#[derive(Clone, Copy, PartialEq)]
pub struct Particle {
    pub at: Point,
    pub mass: f32,
    pub alive: bool,
    pub mark: char,
}

/// An enum whose tag is direct, with payloads of different shapes.
#[derive(Clone, Copy, PartialEq)]
pub enum Shape {
    Circle { r: f32 },
    Rect { w: u16, h: u16 },
    Dot,
}

/// Explicit discriminants, negative and wider than a byte: the tag holds them, not the variant indices.
#[derive(Clone, Copy, PartialEq)]
#[repr(i16)]
pub enum Level {
    Low = -5,
    Mid = 7,
    High = 300,
}

/// A niche shared by a range of variants: the bool's invalid values hold `Empty`, `Full` and `Gone`.
#[derive(Clone, Copy, PartialEq)]
pub enum Slot {
    Held(bool),
    Empty,
    Full,
    Gone,
}

/// A union: its fields overlap, so it stays one byte column with a view of each field.
#[repr(C)]
#[derive(Clone, Copy)]
pub union Bits {
    pub word: u32,
    pub float: f32,
    pub bytes: [u8; 4],
}

/// An array of structs and an enum whose tag is a niche of the one inside.
#[derive(Clone, Copy, PartialEq)]
pub struct Cloud {
    pub points: [Point; 3],
    pub shape: Option<Shape>,
}

/// Something with an area, for a trait object.
pub trait Area {
    fn area(&self) -> f32;
}

impl Area for Shape {
    fn area(&self) -> f32 {
        match *self {
            Shape::Circle { r } => r * r,
            Shape::Rect { w, h } => f32::from(w) * f32::from(h),
            Shape::Dot => 0.0,
        }
    }
}

/// The mean of a cloud's points.
pub fn centroid(c: &Cloud) -> Point {
    let mut x = 0;
    let mut y = 0;
    for p in &c.points {
        x += p.x;
        y += p.y;
    }
    let n = c.points.len() as i32;
    Point { x: x / n, y: y / n }
}

/// The total mass of the live particles of a slice.
pub fn live_mass(ps: &[Particle]) -> f32 {
    ps.iter().filter(|p| p.alive).map(|p| p.mass).sum()
}

/// A record whose last field is unsized: a length and a run of bytes laid out after it.
pub struct Tail<T: ?Sized> {
    pub len: u32,
    pub data: T,
}

/// The run of an unsized record, as long as its length says.
pub fn tail_sum(t: &Tail<[u8]>) -> u32 {
    t.data.iter().take(t.len as usize).map(|b| u32::from(*b)).sum()
}

/// A union read as its word.
pub fn word(b: Bits) -> u32 {
    // SAFETY: every bit pattern is a `u32`.
    unsafe { b.word }
}

/// The sum of the areas of trait objects.
pub fn total_area(shapes: &[&dyn Area]) -> f32 {
    shapes.iter().map(|s| s.area()).sum()
}

/// How two levels compare, through their discriminants.
pub fn compare(a: Level, b: Level) -> Ordering {
    (a as i16).cmp(&(b as i16))
}

/// A level's value, if it is high enough.
pub fn above(l: Level, floor: i16) -> Result<i16, Level> {
    if l as i16 >= floor {
        Ok(l as i16)
    } else {
        Err(l)
    }
}

/// Whether a slot holds a live value; a nested option's depth.
pub fn live(s: Slot, o: Option<Option<bool>>) -> (bool, u8) {
    let held = matches!(s, Slot::Held(true));
    let depth = match o {
        None => 0,
        Some(None) => 1,
        Some(Some(_)) => 2,
    };
    (held, depth)
}

/// A count that is never zero, if it is one.
pub fn count(n: u32) -> Option<NonZeroU32> {
    NonZeroU32::new(n)
}

/// Owned runs: particles in a vector, a name, and a boxed run of samples.
pub struct Log {
    pub particles: Vec<Particle>,
    pub name: String,
    pub samples: Box<[u16]>,
}

/// A log's runs' lengths and a text's.
pub fn tally(log: Log, text: &str) -> (usize, usize, usize, usize) {
    (log.particles.len(), log.name.len(), log.samples.len(), text.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: Point = Point { x: 0, y: 0 };

    #[test]
    fn centroid_of_a_cloud() {
        let c = Cloud { points: [ORIGIN, Point { x: 3, y: 6 }, Point { x: 6, y: 3 }], shape: Some(Shape::Dot) };
        assert!(centroid(&c) == Point { x: 3, y: 3 });
    }

    #[test]
    fn mass_of_the_live() {
        let ps = [
            Particle { at: ORIGIN, mass: 2.0, alive: true, mark: 'a' },
            Particle { at: ORIGIN, mass: 5.0, alive: false, mark: 'b' },
        ];
        assert!(live_mass(&ps) == 2.0);
    }

    #[test]
    fn an_unsized_tail() {
        let t: &Tail<[u8]> = &Tail { len: 2, data: [1, 2, 3] };
        assert!(tail_sum(t) == 3);
    }

    #[test]
    fn a_union_as_its_word() {
        assert!(word(Bits { bytes: [1, 0, 0, 0] }) == u32::from_le_bytes([1, 0, 0, 0]));
    }

    #[test]
    fn areas_through_trait_objects() {
        let (a, b) = (Shape::Rect { w: 2, h: 3 }, Shape::Circle { r: 1.0 });
        assert!(total_area(&[&a, &b]) == 7.0);
    }

    #[test]
    fn levels_compare_by_discriminant() {
        assert!(compare(Level::Low, Level::High) == Ordering::Less);
        assert!(compare(Level::High, Level::Mid) == Ordering::Greater);
        assert!(above(Level::Mid, 0) == Ok(7));
        assert!(above(Level::Low, 0) == Err(Level::Low));
    }

    #[test]
    fn slots_and_nested_options() {
        assert!(live(Slot::Held(true), Some(None)) == (true, 1));
        assert!(live(Slot::Gone, Some(Some(false))) == (false, 2));
        assert!(live(Slot::Empty, None) == (false, 0));
        assert!(!matches!(Slot::Full, Slot::Held(_)));
    }

    #[test]
    fn counts_that_are_never_zero() {
        assert!(count(0).is_none());
        assert!(count(4).map(NonZeroU32::get) == Some(4));
    }

    #[test]
    fn owned_runs() {
        let particles = Vec::from([Particle { at: ORIGIN, mass: 1.0, alive: true, mark: 'x' }]);
        let log = Log { particles, name: String::from("name"), samples: Box::new([1, 2, 3]) };
        assert!(tally(log, "text") == (1, 4, 3, 4));
    }
}
