//! Imports for the lowering's width-1 check (rust/intake/tests/packages.rs): every test reaches the platform through
//! the `libc` crate's declarations and constants for the target (wasm32-wasip1's wasi-libc, or Linux's), and checks
//! its answers with [`check`].
#![cfg_attr(not(test), no_std)]

extern crate alloc;

use core::alloc::Layout;
use core::ffi::c_void;

/// Panics (an `Assert` on division by zero) unless `ok`.
pub fn check(ok: bool) {
    if !ok {
        fail(0);
    }
}

fn fail(zero: u32) -> u32 {
    1 / zero
}

/// Write `bytes` to standard output; whether all of them were written.
pub fn say(bytes: &[u8]) -> bool {
    unsafe { libc::write(libc::STDOUT_FILENO, bytes.as_ptr().cast(), bytes.len()) == bytes.len() as isize }
}

/// A `malloc`ed buffer grown by `realloc`, its bytes kept; a zeroed `calloc`; an aligned `posix_memalign`.
pub fn c_allocator() -> bool {
    unsafe {
        let p = libc::malloc(4) as *mut u8;
        for i in 0..4 {
            *p.add(i) = i as u8 + 1;
        }
        let q = libc::realloc(p.cast(), 64) as *mut u8;
        let kept = (0..4).all(|i| *q.add(i) == i as u8 + 1);
        let z = libc::calloc(8, 4) as *mut u32;
        let zeroed = (0..8).all(|i| *z.add(i) == 0);
        let mut aligned: *mut c_void = core::ptr::null_mut();
        let status = libc::posix_memalign(&mut aligned, 64, 100);
        let at = aligned as usize % 64 == 0;
        libc::free(q.cast());
        libc::free(z.cast());
        libc::free(aligned);
        libc::free(core::ptr::null_mut());
        kept && zeroed && status == 0 && at
    }
}

/// The monotonic clock read twice: both succeed, and it does not go back.
pub fn monotonic() -> bool {
    let mut a = libc::timespec { tv_sec: -1, tv_nsec: -1 };
    let mut b = libc::timespec { tv_sec: -1, tv_nsec: -1 };
    unsafe {
        let ok = libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut a) == 0
            && libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut b) == 0;
        ok && a.tv_sec >= 0 && (b.tv_sec, b.tv_nsec) >= (a.tv_sec, a.tv_nsec) && a.tv_nsec < 1_000_000_000
    }
}

/// The C library's randomness fills a whole buffer: Linux's `getrandom`, wasi-libc's `getentropy`.
pub fn random() -> bool {
    let mut bytes = [0u8; 20];
    #[cfg(target_os = "linux")]
    let filled = unsafe { libc::getrandom(bytes.as_mut_ptr().cast(), bytes.len(), 0) == bytes.len() as isize };
    #[cfg(target_os = "wasi")]
    let filled = unsafe { libc::getentropy(bytes.as_mut_ptr().cast(), bytes.len()) == 0 };
    filled
}

/// `getrandom` through `syscall`, by its number, fills a whole buffer (Linux).
#[cfg(target_os = "linux")]
pub fn random_by_number() -> bool {
    let mut bytes = [0u8; 12];
    unsafe { libc::syscall(libc::SYS_getrandom, bytes.as_mut_ptr(), bytes.len(), 0) == bytes.len() as libc::c_long }
}

/// 1,700,000,000 seconds after the epoch in the local time zone, which the run gives as UTC (cargo's run under
/// `TZ=UTC0`, the lanes' from the request's offset of zero): 22:13:20 on Tuesday 14 November 2023.
pub fn local_time() -> bool {
    let time: libc::time_t = 1_700_000_000;
    let mut out = core::mem::MaybeUninit::<libc::tm>::uninit();
    let back = unsafe { libc::localtime_r(&time, out.as_mut_ptr()) };
    if back != out.as_mut_ptr() {
        return false;
    }
    // SAFETY: `localtime_r` filled the structure it returned.
    let tm = unsafe { &*back };
    let clock = tm.tm_hour == 22 && tm.tm_min == 13 && tm.tm_sec == 20;
    let date = tm.tm_year == 2023 - 1900 && tm.tm_mon == 10 && tm.tm_mday == 14;
    let week = tm.tm_wday == 2 && tm.tm_yday == 317;
    #[cfg(target_os = "linux")]
    let offset = tm.tm_gmtoff;
    #[cfg(target_os = "wasi")]
    let offset = tm.__tm_gmtoff;
    clock && date && week && tm.tm_isdst == 0 && offset == 0
}

/// `strlen`, `memcpy` and the errno cell.
pub fn strings() -> bool {
    let text = b"lanes\0";
    let mut copy = [0u8; 6];
    unsafe {
        let n = libc::strlen(text.as_ptr().cast());
        let back = libc::memcpy(copy.as_mut_ptr().cast(), text.as_ptr().cast(), text.len());
        let errno = libc::__errno_location();
        *errno = 7;
        let mut same = true;
        let mut i = 0;
        while i < text.len() {
            same &= copy[i] == text[i];
            i += 1;
        }
        n == 5 && same && back == copy.as_mut_ptr().cast() && *libc::__errno_location() == 7
    }
}

/// Four words, the layout Rust's allocator is asked for, and eight, the layout it is grown to.
const WORDS: Layout = Layout::new::<[u64; 4]>();
const DOUBLE: Layout = Layout::new::<[u64; 8]>();

/// Rust's allocator (`alloc`, `alloc_zeroed`, `realloc`, `dealloc`): zeroed memory is zero, and a reallocation keeps
/// the bytes it had.
pub fn rust_allocator() -> bool {
    unsafe {
        let z = alloc::alloc::alloc_zeroed(WORDS) as *mut u64;
        let zeroed = *z == 0 && *z.add(3) == 0;
        let p = alloc::alloc::alloc(WORDS) as *mut u64;
        *p = 11;
        *p.add(3) = 44;
        let q = alloc::alloc::realloc(p.cast(), WORDS, DOUBLE.size()) as *mut u64;
        let kept = *q == 11 && *q.add(3) == 44;
        *q.add(7) = 88;
        let grown = *q.add(7) == 88;
        alloc::alloc::dealloc(z.cast(), WORDS);
        alloc::alloc::dealloc(q.cast(), DOUBLE);
        zeroed && kept && grown
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_stdout() {
        check(say(b"hello from a lane\n"));
        check(say(b"and a second line\n"));
    }

    #[test]
    fn c_allocator_keeps_bytes() {
        check(c_allocator());
    }

    #[test]
    fn clock_is_monotonic() {
        check(monotonic());
    }

    #[test]
    fn randomness_fills() {
        check(random());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn randomness_by_number() {
        check(random_by_number());
    }

    #[test]
    fn local_time_is_the_requests() {
        check(local_time());
    }

    #[test]
    fn strings_and_errno() {
        check(strings());
    }

    #[test]
    fn rust_allocator_keeps_bytes() {
        check(rust_allocator());
    }

    #[test]
    #[should_panic]
    fn a_failed_check_panics() {
        check(say(b"") && false);
    }
}
