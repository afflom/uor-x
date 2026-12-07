//! The items of UORust's `src/lift.rs` (the shallow lift) the embedding
//! reads: the prelude's module name and source.

/// The prelude module's name.
pub(crate) const PRELUDE: &str = "Prelude";

#[cfg_attr(not(test), allow(dead_code))]
/// The prelude's source, whose float definitions the evaluator's floats are.
pub(crate) const PRELUDE_SOURCE: &str = include_str!("../assets/project/src/Prelude.lex.tex");

/// A refusal of the lift; of those, the embedding meets only a data
/// layout's (`crate::mir::layout`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Residue {
    /// A data layout's refusal.
    Layout(crate::mir::layout::Refusal),
}
