//! The layout of a value in memory, from the target's data layout.
//!
//! rustc gives every target a data layout, the LLVM data layout string its
//! target specification states (`rustc --print target-spec-json`, its
//! `data-layout`). It fixes the byte order, a pointer's size and alignment,
//! and each integer and float width's ABI alignment. A primitive's size is
//! its width in bytes, rounded up to its alignment (the Reference, "Type
//! layout": a value's size is a multiple of its alignment). A specification
//! the string leaves out takes the default LLVM's LangRef documents for it
//! ("Data Layout": `i1:8`, `i8:8`, `i16:16`, `i32:32`, `i64:32:64`,
//! `f16:16`, `f32:32`, `f64:64`, `f128:128`, `p:64:64`). A width neither
//! the string nor the defaults state has no layout here, so nothing about
//! it is assumed.
//!
//! The dumps record the data layout of the target they were built for (see
//! `scripts/mir/dump-lib.sh`); a layout is only used where every target the
//! translation answers for agrees on it.
//!
//! Ported from UORust `src/mir/layout.rs`, trimmed to the data layout's
//! parse, which the embedding reads its byte order from.

use std::collections::BTreeMap;

use crate::lift::Residue;

/// One target's data layout.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DataLayout {
    /// The target triple.
    pub(crate) target: String,
    /// Whether the target is big-endian (`E`) rather than little-endian.
    pub(crate) big_endian: bool,
    /// The pointer of address space 0: its size and ABI alignment, in bits.
    pub(crate) pointer: (u32, u32),
    /// Integer widths' ABI alignments, in bits.
    pub(crate) ints: BTreeMap<u32, u32>,
    /// Float widths' ABI alignments, in bits.
    pub(crate) floats: BTreeMap<u32, u32>,
}

/// Why a data layout, or a layout from it, is not had.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Refusal {
    /// A field of the string that should be a number of bits is not one.
    NotBits { field: String, text: String },
    /// A pointer specification without its size.
    PointerWithoutSize { text: String },
    /// An integer or float specification without its alignment.
    WidthWithoutAlignment { text: String },
    /// A `target.toml` that records a data layout but not its triple.
    WithoutTriple,
}

impl Refusal {
    /// What is not had, in words: the text a residue row records.
    pub(crate) fn text(&self) -> String {
        match self {
            Refusal::NotBits { field, text } => {
                format!("`{field}` is not a number of bits in `{text}`")
            }
            Refusal::PointerWithoutSize { text } => {
                format!("a pointer without a size in `{text}`")
            }
            Refusal::WidthWithoutAlignment { text } => {
                format!("a width without an alignment in `{text}`")
            }
            Refusal::WithoutTriple => "a data layout without its triple".to_string(),
        }
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.text())
    }
}

impl DataLayout {
    /// Parse an LLVM data layout string, the defaults LangRef documents
    /// filled in where it states nothing.
    pub(crate) fn parse(target: &str, text: &str) -> Result<Self, Residue> {
        let mut dl = DataLayout {
            target: target.to_string(),
            big_endian: false,
            pointer: (64, 64),
            ints: BTreeMap::from([(1, 8), (8, 8), (16, 16), (32, 32), (64, 32)]),
            floats: BTreeMap::from([(16, 16), (32, 32), (64, 64), (128, 128)]),
        };
        let bits = |s: &str| -> Result<u32, Residue> {
            s.parse::<u32>().map_err(|_| {
                Residue::Layout(Refusal::NotBits {
                    field: s.to_string(),
                    text: text.to_string(),
                })
            })
        };
        for spec in text.split('-').filter(|s| !s.is_empty()) {
            let (head, rest) = spec.split_at(1);
            let fields: Vec<&str> = rest.split(':').collect();
            match head {
                "e" if rest.is_empty() => dl.big_endian = false,
                "E" if rest.is_empty() => dl.big_endian = true,
                // `p[n]:size:abi[:pref[:idx]]`: only address space 0.
                "p" => {
                    let space = fields[0];
                    if space.is_empty() || space == "0" {
                        let size = bits(fields.get(1).ok_or_else(|| {
                            Residue::Layout(Refusal::PointerWithoutSize {
                                text: text.to_string(),
                            })
                        })?)?;
                        let abi = fields.get(2).map_or(Ok(size), |a| bits(a))?;
                        dl.pointer = (size, abi);
                    }
                }
                "i" | "f" => {
                    let width = bits(fields[0])?;
                    let abi = bits(fields.get(1).ok_or_else(|| {
                        Residue::Layout(Refusal::WidthWithoutAlignment {
                            text: text.to_string(),
                        })
                    })?)?;
                    let table = if head == "i" {
                        &mut dl.ints
                    } else {
                        &mut dl.floats
                    };
                    table.insert(width, abi);
                }
                _ => {}
            }
        }
        Ok(dl)
    }
}

/// The data layouts a `target.toml` beside the dumps records: its
/// `data_layout` for its `triple`, or none when it records none.
pub(crate) fn from_target_toml(doc: &toml::Table) -> Result<Vec<DataLayout>, Residue> {
    let Some(text) = doc.get("data_layout").and_then(toml::Value::as_str) else {
        return Ok(Vec::new());
    };
    let triple = doc
        .get("triple")
        .and_then(toml::Value::as_str)
        .ok_or(Residue::Layout(Refusal::WithoutTriple))?;
    Ok(vec![DataLayout::parse(triple, text)?])
}

