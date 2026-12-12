//! core's atomics for the lowering's width-1 check (rust/intake/tests/packages.rs). Every test checks its result with
//! [`check`], which divides by zero on a wrong answer, so a test passes, or panics, through MIR alone.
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

#[cfg(test)]
mod tests {
    use super::*;
    use core::hint::black_box;
    use core::sync::atomic::{
        AtomicBool, AtomicI8, AtomicI32, AtomicI64, AtomicPtr, AtomicU16, AtomicU32, AtomicUsize, Ordering, compiler_fence,
        fence,
    };

    #[test]
    fn loads_stores_swaps() {
        let a = AtomicU32::new(black_box(5));
        check(a.load(Ordering::Relaxed) == 5);
        a.store(7, Ordering::Release);
        check(a.load(Ordering::Acquire) == 7);
        check(a.swap(9, Ordering::AcqRel) == 7);
        check(a.load(Ordering::SeqCst) == 9);
        let b = AtomicBool::new(black_box(false));
        check(!b.swap(true, Ordering::SeqCst) && b.load(Ordering::SeqCst));
        fence(Ordering::SeqCst);
        compiler_fence(Ordering::SeqCst);
    }

    #[test]
    fn compare_exchanges() {
        let a = AtomicI64::new(black_box(-3));
        check(a.compare_exchange(-3, 4, Ordering::SeqCst, Ordering::Relaxed) == Ok(-3));
        check(a.compare_exchange(-3, 5, Ordering::SeqCst, Ordering::Relaxed) == Err(4));
        // A weak exchange may fail spuriously, so it is retried, as callers do.
        let mut current = a.load(Ordering::Relaxed);
        loop {
            match a.compare_exchange_weak(current, current * 10, Ordering::AcqRel, Ordering::Acquire) {
                Ok(_) => break,
                Err(seen) => current = seen,
            }
        }
        check(a.load(Ordering::Relaxed) == 40);
        let f = AtomicU16::new(black_box(1));
        check(f.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |x| Some(x + 1)) == Ok(1));
        check(f.load(Ordering::SeqCst) == 2);
    }

    #[test]
    fn read_modify_writes() {
        let a = AtomicU32::new(black_box(0b1100));
        check(a.fetch_add(1, Ordering::SeqCst) == 0b1100);
        check(a.fetch_sub(2, Ordering::SeqCst) == 0b1101);
        check(a.fetch_and(0b1010, Ordering::SeqCst) == 0b1011);
        check(a.fetch_nand(0b0011, Ordering::SeqCst) == 0b1010);
        check(a.load(Ordering::SeqCst) == !0b0010);
        check(a.fetch_or(0b0010, Ordering::SeqCst) == !0b0010);
        check(a.fetch_xor(u32::MAX, Ordering::SeqCst) == u32::MAX);
        check(a.load(Ordering::SeqCst) == 0);
        // Wrapping, as every atomic add does.
        check(a.fetch_sub(1, Ordering::SeqCst) == 0 && a.load(Ordering::SeqCst) == u32::MAX);
        // Unsigned max and min: `umax`, `umin`.
        check(a.fetch_min(3, Ordering::SeqCst) == u32::MAX);
        check(a.fetch_max(8, Ordering::SeqCst) == 3 && a.load(Ordering::SeqCst) == 8);
        // Signed max and min: `max`, `min`.
        let s = AtomicI8::new(black_box(-5));
        check(s.fetch_max(-7, Ordering::SeqCst) == -5 && s.load(Ordering::SeqCst) == -5);
        check(s.fetch_min(-7, Ordering::SeqCst) == -5 && s.load(Ordering::SeqCst) == -7);
        check(s.fetch_max(100, Ordering::SeqCst) == -7 && s.load(Ordering::SeqCst) == 100);
        let w = AtomicI32::new(black_box(i32::MAX));
        check(w.fetch_add(1, Ordering::SeqCst) == i32::MAX && w.load(Ordering::SeqCst) == i32::MIN);
        let b = AtomicBool::new(black_box(true));
        check(b.fetch_and(false, Ordering::SeqCst) && !b.load(Ordering::SeqCst));
        check(!b.fetch_or(true, Ordering::SeqCst) && b.load(Ordering::SeqCst));
        check(b.fetch_xor(true, Ordering::SeqCst) && !b.load(Ordering::SeqCst));
        check(!b.fetch_nand(true, Ordering::SeqCst) && b.load(Ordering::SeqCst));
    }

    #[test]
    fn pointers() {
        let mut xs = black_box([1u32, 2, 3, 4]);
        let base = xs.as_mut_ptr();
        let p = AtomicPtr::new(base);
        check(unsafe { *p.load(Ordering::SeqCst) } == 1);
        let q = unsafe { base.add(2) };
        check(p.swap(q, Ordering::SeqCst) == base);
        check(unsafe { *p.load(Ordering::SeqCst) } == 3);
        check(p.compare_exchange(q, base, Ordering::SeqCst, Ordering::SeqCst) == Ok(q));
        check(p.compare_exchange(q, base, Ordering::SeqCst, Ordering::SeqCst) == Err(base));
        // Pointer arithmetic in elements and bytes, keeping provenance.
        check(p.fetch_ptr_add(3, Ordering::SeqCst) == base);
        check(unsafe { *p.load(Ordering::SeqCst) } == 4);
        check(p.fetch_byte_sub(4, Ordering::SeqCst) == unsafe { base.add(3) });
        check(unsafe { *p.load(Ordering::SeqCst) } == 3);
        let n = AtomicUsize::new(black_box(10));
        check(n.fetch_add(5, Ordering::Relaxed) == 10 && n.load(Ordering::Relaxed) == 15);
    }
}
