//! The two items of UORust's `src/project.rs` the embedding reads.

use sha2::{Digest, Sha256};

/// The largest LexLean module UORust's projection writes (`project.rs`): the
/// size its form (`--uorust`) parts a module's bodies by. uor-x's form writes
/// each body as a module of its own.
pub(crate) const MAX_FILE_BYTES: usize = 4_194_304;

/// The SHA-256 of `bytes`, lowercase hex.
pub(crate) fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
