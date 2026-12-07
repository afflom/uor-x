//! The items of UORust's `src/lift.rs` (the shallow lift) the embedding
//! reads: the prelude's module name.

/// The prelude module's name.
pub(crate) const PRELUDE: &str = "Prelude";

/// A refusal of the lift; of those, the embedding meets only a data
/// layout's (`crate::mir::layout`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Residue {
    /// A data layout's refusal.
    Layout(crate::mir::layout::Refusal),
}
