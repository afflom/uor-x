//! uorx-mir: UORust's MIR front end, the deep embedding, ported for uor-x.
//!
//! rustc's MIR dumps (`-Zdump-mir=ElaborateBoxDerefs`) are read, linked and
//! written as LexLean values of the datatype of module `UorXRust.Mir`
//! ([`embed::embed`]), exactly as UORust's `uorust embed` writes them but
//! for the module the datatype and the prelude are imported from. See
//! `NOTICE` for the UORust source of each file.

#![forbid(unsafe_code)]

pub mod dump;
pub mod embed;
mod error;
mod expand;
mod layouts;
mod lex;
mod lift;
mod mir;
mod project;
pub mod structure;
pub mod vectors;

pub use error::UorustError;
