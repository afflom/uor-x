//! The corpus programs' code blocks as threaded code (build.rs writes them): `programs::<name>::threaded()` gives
//! a program's blocks for Boa's `Context::run` hook ([`boa_engine::vm::threaded`]).

include!(concat!(env!("OUT_DIR"), "/threaded.rs"));
