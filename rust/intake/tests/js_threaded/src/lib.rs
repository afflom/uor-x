//! The JS corpus programs of `UORX_JS_CORPUS` as threaded code: [`observe`] runs a program's C6 intake with its
//! code blocks (js/lower/threaded's `programs::<name>::threaded()`) in place of Boa's interpreter dispatch, and each
//! test (build.rs writes one per program) requires node's outcome.

use std::rc::Rc;

use boa_engine::vm::threaded::Threaded;
use uorx_js_lower::Failure;
use uorx_js_lower::host::Request;

pub use uorx_js_threaded::programs;

/// Program `intake`'s observed outcome (its UTF-16 code units) with `threaded`'s code blocks.
///
/// # Errors
///
/// The intake's refusal, or what the script threw outside the observer.
pub fn observe(intake: &str, threaded: fn() -> Threaded) -> Result<Vec<u16>, Failure> {
    uorx_js_lower::observe_threaded(intake, Request::default(), Some(Rc::new(threaded())))
}

#[cfg(test)]
mod tests {
    use super::{observe, programs};

    /// Program `name` gives node's outcome (`expected`, its UTF-16 code units).
    fn check(name: &str, intake: &str, threaded: fn() -> boa_engine::vm::threaded::Threaded, expected: &[u16]) {
        match observe(intake, threaded) {
            Ok(units) => assert!(
                units == expected,
                "{name}: the threaded code gives\n  {}\nnode gives\n  {}",
                String::from_utf16_lossy(&units),
                String::from_utf16_lossy(expected)
            ),
            Err(failure) => panic!("{name}: {failure}"),
        }
    }

    include!(concat!(env!("OUT_DIR"), "/tests.rs"));
}
