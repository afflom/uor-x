//! MIR forms for the lowering's width-1 check (rust/intake/tests/packages.rs). Every test checks its result with
//! [`check`], which divides by zero on a wrong answer, so a test passes, or panics, through MIR alone.
#![cfg_attr(not(test), no_std)]
// Syntax features are checked as the crate is parsed, before `cfg(test)` is applied.
#![feature(coroutines, unsafe_binders, explicit_tail_calls)]
#![cfg_attr(test, feature(coroutine_trait, stmt_expr_attributes))]
#![allow(incomplete_features)]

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
mod subslices {
    use super::*;
    use core::hint::black_box;

    /// `[first, middle @ .., last]` on an array: `middle` is a `Subslice` projection of the array, itself an array.
    fn ends(xs: [u16; 5]) -> (u16, [u16; 3], u16) {
        let [first, middle @ .., last] = xs;
        (first, middle, last)
    }

    /// The same on a slice: `rest` is a `Subslice` from the end, a slice.
    fn split(xs: &[u8]) -> Option<(u8, &[u8], u8)> {
        match xs {
            [first, rest @ .., last] => Some((*first, rest, *last)),
            _ => None,
        }
    }

    #[test]
    fn arrays() {
        let (a, m, z) = ends(black_box([1, 2, 3, 4, 5]));
        check(a == 1 && m == [2, 3, 4] && z == 5);
        let mut xs = black_box([0u8; 4]);
        let [_, inner @ .., _] = &mut xs;
        inner[0] = 7;
        inner[1] = 8;
        check(xs == [0, 7, 8, 0]);
    }

    #[test]
    fn slices() {
        let xs = black_box([9u8, 8, 7, 6]);
        let Some((a, m, z)) = split(&xs) else { return fail_now() };
        check(a == 9 && m == [8, 7] && z == 6);
        check(split(&xs[..1]).is_none());
        let Some((_, m, _)) = split(&xs[..2]) else { return fail_now() };
        check(m.is_empty());
    }

    fn fail_now() {
        check(false);
    }
}

#[cfg(test)]
mod upcasts {
    use super::*;
    use core::any::{Any, TypeId};
    use core::hint::black_box;

    trait Named {
        fn name(&self) -> u32;
    }
    trait Sized2: Named {
        fn size(&self) -> u32;
    }
    trait Shape: Sized2 + Any {
        fn area(&self) -> u32;
    }
    struct Square(u32);
    impl Named for Square {
        fn name(&self) -> u32 {
            4
        }
    }
    impl Sized2 for Square {
        fn size(&self) -> u32 {
            self.0
        }
    }
    impl Shape for Square {
        fn area(&self) -> u32 {
            self.0 * self.0
        }
    }

    #[test]
    fn trait_upcasting() {
        let s: &dyn Shape = &Square(black_box(3));
        check(s.area() == 9);
        let sized: &dyn Sized2 = s;
        check(sized.size() == 3 && sized.name() == 4);
        let named: &dyn Named = sized;
        check(named.name() == 4);
        let named_directly: &dyn Named = s;
        check(named_directly.name() == 4);
        let any: &dyn Any = s;
        check(any.type_id() == TypeId::of::<Square>());
        check(any.downcast_ref::<Square>().map(|q| q.0) == Some(3));
        check(any.downcast_ref::<u32>().is_none());
    }

    /// A call of a boxed `FnOnce`: `Box<dyn FnOnce>::call_once` moves the unsized closure out of the box, and the
    /// virtual call's receiver is that unsized value.
    #[test]
    fn boxed_fn_once() {
        let k = black_box(5u32);
        let names = black_box([7u8, 8]);
        let f: Box<dyn FnOnce(u32) -> u32> = Box::new(move |x| x + k + names[1] as u32);
        check(f(1) == 14);
    }

    #[test]
    fn type_ids() {
        let ids = black_box([TypeId::of::<u8>(), TypeId::of::<u16>(), TypeId::of::<u8>()]);
        check(ids[0] == ids[2] && ids[0] != ids[1]);
    }
}

#[cfg(test)]
mod binders {
    use super::*;
    use core::hint::black_box;
    use core::unsafe_binder::{unwrap_binder, wrap_binder};

    /// A reference whose lifetime the type no longer names.
    struct Erased {
        inner: unsafe<'a> &'a u32,
    }

    #[test]
    fn wrap_and_unwrap() {
        let x = black_box(41u32);
        let e = Erased { inner: unsafe { wrap_binder!(&x) } };
        let r: &u32 = unsafe { unwrap_binder!(e.inner) };
        check(*r + 1 == 42);
        let pair: unsafe<'a> (&'a u32, u8) = unsafe { wrap_binder!((&x, 1u8)) };
        let (p, n) = unsafe { unwrap_binder!(pair) };
        check(*p == 41 && n == 1);
    }
}

#[cfg(test)]
mod tail_calls {
    use super::*;
    use core::hint::black_box;

    /// Sums `1..=n` by counting down in tail calls, each reusing the caller's frame.
    fn count(n: u64, total: u64) -> u64 {
        if n == 0 {
            return total;
        }
        become count(n - 1, total + n)
    }

    fn even(n: u32) -> bool {
        if n == 0 { true } else { become odd(n - 1) }
    }

    fn odd(n: u32) -> bool {
        if n == 0 { false } else { become even(n - 1) }
    }

    /// A tail call through a function pointer: whether `n` has its own parity, always true.
    fn parity(n: u32) -> bool {
        let f: fn(u32) -> bool = if n % 2 == 0 { even } else { odd };
        become f(n)
    }

    /// A tail call that passes an argument held in memory.
    fn sum_pair(p: (u64, u64, u64), n: u64) -> u64 {
        if n == 0 {
            return p.0 + p.1 + p.2;
        }
        become sum_pair((p.1, p.2, p.0 + 1), n - 1)
    }

    #[test]
    fn become_() {
        check(count(black_box(100), 0) == 5050);
        check(even(black_box(101)) == false && odd(black_box(101)));
        check(sum_pair((1, 2, 3), black_box(3)) == 9);
    }

    #[test]
    fn become_through_a_pointer() {
        check(parity(black_box(10)) && parity(black_box(7)));
    }
}

#[cfg(test)]
mod coroutines {
    use super::*;
    use core::future::Future;
    use core::hint::black_box;
    use core::ops::{Coroutine, CoroutineState};
    use core::pin::{Pin, pin};
    use core::task::{Context, Poll, Waker};

    #[test]
    fn yields() {
        let base = black_box(10u32);
        let mut c = #[coroutine]
        move |start: u32| {
            let mut x = start;
            for i in 0..3 {
                let got: u32 = yield x + base + i;
                x += got;
            }
            x * 2
        };
        let mut c = Pin::new(&mut c);
        check(matches!(c.as_mut().resume(1), CoroutineState::Yielded(11)));
        check(matches!(c.as_mut().resume(5), CoroutineState::Yielded(17)));
        check(matches!(c.as_mut().resume(7), CoroutineState::Yielded(25)));
        check(matches!(c.as_mut().resume(0), CoroutineState::Complete(26)));
    }

    #[test]
    #[should_panic]
    fn resumed_after_return() {
        let mut c = #[coroutine]
        || {
            yield 1u8;
        };
        let mut c = Pin::new(&mut c);
        let _ = c.as_mut().resume(());
        let _ = c.as_mut().resume(());
        let _ = c.as_mut().resume(());
    }

    /// A future that is pending once, then ready: `await` suspends the caller once.
    struct Once(bool);
    impl Future for Once {
        type Output = u32;
        fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<u32> {
            if self.0 {
                Poll::Ready(5)
            } else {
                self.0 = true;
                cx.waker().wake_by_ref();
                Poll::Pending
            }
        }
    }

    async fn add(a: u32) -> u32 {
        let b = Once(false).await;
        a + b
    }

    async fn twice(a: u32) -> u32 {
        let x = add(a).await;
        let y = add(x).await;
        y
    }

    /// Polls a future to completion with a waker that does nothing; returns the value and how many polls it took.
    fn block_on<F: Future>(f: F) -> (F::Output, u32) {
        let mut f = pin!(f);
        let mut cx = Context::from_waker(Waker::noop());
        let mut polls = 0;
        loop {
            polls += 1;
            if let Poll::Ready(v) = f.as_mut().poll(&mut cx) {
                return (v, polls);
            }
        }
    }

    #[test]
    fn async_fns() {
        let (v, polls) = block_on(twice(black_box(1)));
        check(v == 11 && polls == 3);
    }

    #[test]
    fn async_closures() {
        let k = black_box(100u32);
        let f = async move |x: u32| add(x).await + k;
        let (v, _) = block_on(f(1));
        check(v == 106);
        let (w, _) = block_on(async { f(2).await + f(3).await });
        check(w == 215);
    }
}

#[cfg(test)]
mod asserts {
    use super::*;
    use core::hint::black_box;

    #[test]
    #[should_panic(expected = "index out of bounds")]
    fn bounds() {
        let xs = black_box([1u8, 2, 3]);
        let i = black_box(3usize);
        check(xs[i] == 0);
    }

    #[test]
    #[should_panic(expected = "attempt to add with overflow")]
    fn overflow() {
        check(black_box(u8::MAX) + black_box(1) == 0);
    }

    #[test]
    #[should_panic(expected = "attempt to negate with overflow")]
    fn negate() {
        check(-black_box(i8::MIN) == 0);
    }

    #[test]
    #[should_panic(expected = "attempt to calculate the remainder with a divisor of zero")]
    fn remainder() {
        check(black_box(5u8) % black_box(0) == 0);
    }
}
