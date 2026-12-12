//! Imports for the lowering's width-1 check (rust/intake/tests/packages.rs): every test reaches the platform through
//! `extern "C"` declarations of libc's own functions, and checks its answers with [`check`].
#![cfg_attr(not(test), no_std)]

extern crate alloc;

use core::alloc::Layout;
use core::ffi::{c_char, c_int, c_long, c_void};

/// libc's `struct timespec` on the target (seconds and nanoseconds).
#[repr(C)]
pub struct Timespec {
    pub tv_sec: i64,
    pub tv_nsec: i64,
}

/// libc's `struct tm` on the target: a broken-down time.
#[repr(C)]
pub struct Tm {
    pub tm_sec: c_int,
    pub tm_min: c_int,
    pub tm_hour: c_int,
    pub tm_mday: c_int,
    pub tm_mon: c_int,
    pub tm_year: c_int,
    pub tm_wday: c_int,
    pub tm_yday: c_int,
    pub tm_isdst: c_int,
    pub tm_gmtoff: c_long,
    pub tm_zone: *const c_char,
}

extern "C" {
    fn write(fd: c_int, buf: *const c_void, count: usize) -> isize;
    fn malloc(size: usize) -> *mut c_void;
    fn calloc(count: usize, size: usize) -> *mut c_void;
    fn realloc(ptr: *mut c_void, size: usize) -> *mut c_void;
    fn free(ptr: *mut c_void);
    fn posix_memalign(out: *mut *mut c_void, align: usize, size: usize) -> c_int;
    fn clock_gettime(clock: c_int, tp: *mut Timespec) -> c_int;
    fn getrandom(buf: *mut c_void, length: usize, flags: u32) -> isize;
    fn strlen(s: *const c_char) -> usize;
    fn memcpy(dst: *mut c_void, src: *const c_void, count: usize) -> *mut c_void;
    fn __errno_location() -> *mut c_int;
    fn localtime_r(time: *const i64, out: *mut Tm) -> *mut Tm;
    fn syscall(number: c_long, ...) -> c_long;
}

/// libc's file descriptor for standard output.
pub const STDOUT: c_int = 1;
/// libc's monotonic clock (`CLOCK_MONOTONIC`).
pub const MONOTONIC: c_int = 1;

/// The system call number of `getrandom` (x86_64 Linux's `SYS_getrandom`).
pub const SYS_GETRANDOM: c_long = 318;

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
    unsafe { write(STDOUT, bytes.as_ptr().cast(), bytes.len()) == bytes.len() as isize }
}

/// A `malloc`ed buffer grown by `realloc`, its bytes kept; a zeroed `calloc`; an aligned `posix_memalign`.
pub fn c_allocator() -> bool {
    unsafe {
        let p = malloc(4) as *mut u8;
        for i in 0..4 {
            *p.add(i) = i as u8 + 1;
        }
        let q = realloc(p.cast(), 64) as *mut u8;
        let kept = (0..4).all(|i| *q.add(i) == i as u8 + 1);
        let z = calloc(8, 4) as *mut u32;
        let zeroed = (0..8).all(|i| *z.add(i) == 0);
        let mut aligned: *mut c_void = core::ptr::null_mut();
        let status = posix_memalign(&mut aligned, 64, 100);
        let at = aligned as usize % 64 == 0;
        free(q.cast());
        free(z.cast());
        free(aligned);
        free(core::ptr::null_mut());
        kept && zeroed && status == 0 && at
    }
}

/// The monotonic clock read twice: both succeed, and it does not go back.
pub fn monotonic() -> bool {
    let mut a = Timespec { tv_sec: -1, tv_nsec: -1 };
    let mut b = Timespec { tv_sec: -1, tv_nsec: -1 };
    unsafe {
        let ok = clock_gettime(MONOTONIC, &mut a) == 0 && clock_gettime(MONOTONIC, &mut b) == 0;
        ok && a.tv_sec >= 0 && (b.tv_sec, b.tv_nsec) >= (a.tv_sec, a.tv_nsec) && a.tv_nsec < 1_000_000_000
    }
}

/// `getrandom` fills a whole buffer.
pub fn random() -> bool {
    let mut bytes = [0u8; 20];
    unsafe { getrandom(bytes.as_mut_ptr().cast(), bytes.len(), 0) == bytes.len() as isize }
}

/// `getrandom` through `syscall`, by its number, fills a whole buffer.
pub fn random_by_number() -> bool {
    let mut bytes = [0u8; 12];
    unsafe { syscall(SYS_GETRANDOM, bytes.as_mut_ptr(), bytes.len(), 0) == bytes.len() as c_long }
}

/// 1,700,000,000 seconds after the epoch in the local time zone, which the run gives as UTC (cargo's run under
/// `TZ=UTC0`, the lanes' from the request's offset of zero): 22:13:20 on Tuesday 14 November 2023.
pub fn local_time() -> bool {
    let time: i64 = 1_700_000_000;
    let mut tm = Tm {
        tm_sec: -1,
        tm_min: -1,
        tm_hour: -1,
        tm_mday: -1,
        tm_mon: -1,
        tm_year: -1,
        tm_wday: -1,
        tm_yday: -1,
        tm_isdst: -1,
        tm_gmtoff: -1,
        tm_zone: core::ptr::null(),
    };
    let back = unsafe { localtime_r(&time, &mut tm) };
    let clock = tm.tm_hour == 22 && tm.tm_min == 13 && tm.tm_sec == 20;
    let date = tm.tm_year == 2023 - 1900 && tm.tm_mon == 10 && tm.tm_mday == 14;
    let week = tm.tm_wday == 2 && tm.tm_yday == 317;
    back == &mut tm as *mut Tm && clock && date && week && tm.tm_isdst == 0 && tm.tm_gmtoff == 0
}

/// `strlen`, `memcpy` and the errno cell.
pub fn strings() -> bool {
    let text = b"lanes\0";
    let mut copy = [0u8; 6];
    unsafe {
        let n = strlen(text.as_ptr().cast());
        let back = memcpy(copy.as_mut_ptr().cast(), text.as_ptr().cast(), text.len());
        let errno = __errno_location();
        *errno = 7;
        let mut same = true;
        let mut i = 0;
        while i < text.len() {
            same &= copy[i] == text[i];
            i += 1;
        }
        n == 5 && same && back == copy.as_mut_ptr().cast() && *__errno_location() == 7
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
