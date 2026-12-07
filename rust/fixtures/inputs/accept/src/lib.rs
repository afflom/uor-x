//! A unit with its own #[test]s: the acceptance vectors of uor-x's Rust
//! layer. Its panics are Rust's checked-arithmetic ones, which the MIR
//! carries as `Assert` terminators.

pub fn add(a: u32, b: u32) -> u32 {
    a + b
}

pub fn share(total: u32, parts: u32) -> u32 {
    total / parts
}

pub fn clamp_sub(a: u8, b: u8) -> u8 {
    if b > a { 0 } else { a - b }
}

pub fn fib(n: u32) -> u64 {
    let (mut x, mut y) = (0u64, 1u64);
    let mut i = 0;
    while i < n {
        let z = x + y;
        x = y;
        y = z;
        i += 1;
    }
    x
}

#[test]
fn adds_small() {
    let s = add(2, 3);
    if s != 5 {
        let _ = 1 / (s - s);
    }
}

#[test]
#[should_panic]
fn add_overflows() {
    add(4_000_000_000, 400_000_000);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shares_evenly() {
        let _ = share(12, 4) - 3;
    }

    #[test]
    #[should_panic]
    fn share_by_zero() {
        share(1, 0);
    }

    #[test]
    fn clamps() {
        let _ = clamp_sub(3, 5) + clamp_sub(5, 3) - 2;
    }

    #[test]
    fn fib_ten() {
        let _ = fib(10) - 55;
    }

    #[test]
    #[ignore]
    fn ignored() {}
}
