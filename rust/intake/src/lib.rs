//! uorx-intake: a Rust package to lane rules and columns from rustc's own output (docs/completeness.md C3, C4, C10, C11).
//!
//! * [`intake`]: the data `uorx-intake` (the rustc driver in `src/driver`) writes per compiled target: every
//!   monomorphic instance reachable from the entry points, with rustc_public's MIR body, resolved calls, types with
//!   rustc's layouts, and the global allocations constants point into.
//! * [`columns`]: the compiler's column layout (C11), each type's columns derived from rustc's layout in an intake.
//! * [`rule`]: the lane rule language's data (`UorXLanes.Rule`, lanes/INTERFACE.md) and its canonical JSON.
//! * [`lower`]: an intake to one `Rule::Kernel` for the package and the `Rule::Rule` that starts it, with the
//!   register rows each lowered construct reached (rust/REGISTER.md).
//! * [`imports`]: the import register (rust/intake/IMPORTS.md, C10): every foreign item the target's `std` reaches,
//!   each met by the lane's own statements, a host answer, an end, or a typed refusal.

pub mod columns;
pub mod imports;
pub mod intake;
pub mod lower;
pub mod rule;
