//! uorx-mir: UORust's MIR front end, the deep embedding, ported for uor-x.
//!
//! rustc's MIR dumps (`-Zdump-mir=ElaborateBoxDerefs`) are read, linked and
//! written as LexLean values of the datatype of module `Mir`
//! ([`embed::embed`]), exactly as UORust's `uorust embed` writes them, and
//! as the rust package's fixtures ([`fixture::write`]). See
//! `NOTICE` for the UORust source of each file.

#![forbid(unsafe_code)]

pub mod control;
pub mod dump;
pub mod embed;
mod error;
mod expand;
pub mod fixture;
pub mod graph;
mod layouts;
mod lex;
mod lift;
mod mir;
mod model;
mod project;
pub mod register;
pub mod register_gen;
pub mod structure;
pub mod vectors;

pub use error::UorustError;
