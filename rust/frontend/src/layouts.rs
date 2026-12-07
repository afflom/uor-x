//! Type layouts as rustc itself computes them (UE-19).
//!
//! `repr(Rust)` layout is unspecified, so the only layout of a struct, an
//! enum or a tuple the embedding may read is the one the pinned compiler
//! chose. The dump step (`scripts/mir/dump-lib.sh`) asks it: [`aliases`]
//! writes, into a copy of the library's sources, a type alias
//! `#[rustc_dump_layout(debug)] type __L_k = T;` for every type `T` of an
//! aggregate the dumps print, and for every field of one, in the module that
//! declares its head (where its private items are seen); the crate is
//! checked once more, and [`read`] parses each `layout_of(T) = Layout {..}`
//! the compiler prints into `layouts.json` beside the dumps, keyed by the
//! type as rustc prints it. An alias rustc refuses (a private item of
//! another module, a type parameter) is dropped and the crate checked
//! again, so no refusal is ever a layout.
//!
//! Ported from UORust `src/layouts.rs`, trimmed to reading `layouts.json`
//! (the index of kept layouts) and the library's root file; the probe that
//! writes `layouts.json` (`uorust layouts`, `aliases`, `read`) is not ported.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::UorustError;

/// A scalar's primitive, as rustc's `Primitive` prints it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum Prim {
    /// `Int(I8, false)`: its bytes and whether it is signed.
    Int { bytes: u64, signed: bool },
    /// `Float(F32)`: its bits.
    Float { bits: u64 },
    /// `Pointer(AddressSpace(0))`.
    Pointer,
}

/// A scalar of a layout: its primitive and its valid range (`valid_range`,
/// which wraps past the last value where its start is above its end).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Scalar {
    pub prim: Prim,
    pub start: u128,
    pub end: u128,
}

/// How an enum's variant is stored in its tag (`TagEncoding`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum Encoding {
    /// The tag holds the discriminant.
    Direct,
    /// The variants `first..=last` are stored as `start + (v - first)` in
    /// the niche; `untagged` is every other value.
    Niche {
        untagged: usize,
        first: usize,
        last: usize,
        start: u128,
    },
}

/// One variant of an enum laid out with a tag: its size and its fields'
/// offsets, in declaration order.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Variant {
    pub size: u64,
    pub offsets: Vec<u64>,
}

/// The tag of an enum of several variants (`Variants::Multiple`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Tag {
    pub scalar: Scalar,
    /// The field of the enum's own layout the tag is: its offset is that
    /// field's.
    pub field: usize,
    pub encoding: Encoding,
    pub variants: Vec<Variant>,
}

/// A type's layout as rustc prints it: its size and alignment in bytes,
/// its scalar where it is one, its fields' offsets in declaration order,
/// and, for an enum of several variants, its tag; `single` is the variant
/// of an enum laid out as one (`Variants::Single`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct TypeLayout {
    pub size: u64,
    pub align: u64,
    pub scalar: Option<Scalar>,
    pub offsets: Vec<u64>,
    pub single: Option<usize>,
    pub tag: Option<Tag>,
    /// The type of each field, as rustc prints it, where it was asked: a
    /// struct's or a tuple's fields, or each variant's of an enum.
    #[serde(default)]
    pub fields: Vec<Vec<Option<String>>>,
    /// Whether rustc finds the type uninhabited (`uninhabited: true`): no
    /// value is of it.
    #[serde(default)]
    pub uninhabited: bool,
}

/// What the dump step keeps: each layout by the type as rustc prints it,
/// and each type it asked for by another text (a trimmed path) by the
/// type rustc printed for it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct Kept {
    pub layouts: Layouts,
    pub names: BTreeMap<String, String>,
}

/// The layouts of a dump, by the type as rustc prints it.
pub(crate) type Layouts = BTreeMap<String, TypeLayout>;

/// The layouts of a dump, with each type found by its path's last segment
/// too: a field's type, as its declaration writes it (`UnsafeCell<u8>`),
/// is found by the one printed type it names (`cell::UnsafeCell<u8>`).
#[derive(Default)]
pub(crate) struct Index {
    kept: Kept,
    by_last: BTreeMap<String, Vec<String>>,
}

impl Index {
    pub(crate) fn new(kept: Kept) -> Self {
        let mut by_last: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for ty in kept.layouts.keys() {
            by_last.entry(last(ty)).or_default().push(ty.clone());
        }
        Self { kept, by_last }
    }

    /// The layout of `ty`, as MIR or a declaration prints it, with the
    /// type as rustc printed it.
    pub(crate) fn get(&self, ty: &str) -> Option<(&str, &TypeLayout)> {
        let ty = ty.trim();
        let ty = self.kept.names.get(ty).map_or(ty, String::as_str);
        if let Some((k, l)) = self.kept.layouts.get_key_value(ty) {
            return Some((k, l));
        }
        let found: Vec<&String> = self
            .by_last
            .get(&last(ty))?
            .iter()
            .filter(|k| same_type(k, ty))
            .collect();
        match found.as_slice() {
            [one] => self
                .kept
                .layouts
                .get_key_value(*one)
                .map(|(k, l)| (k.as_str(), l)),
            _ => None,
        }
    }
}

/// The last segment of a type's head, its arguments erased: a tuple's is
/// empty.
fn last(ty: &str) -> String {
    let (head, _) = crate::embed::generic_parts(ty.trim());
    crate::mir::parse::split_path(head)
        .last()
        .copied()
        .unwrap_or(head)
        .to_string()
}

/// Whether two types name the same: their heads the same item, their
/// arguments the same types, lifetimes aside.
fn same_type(a: &str, b: &str) -> bool {
    let strip = |t: &str| -> String {
        let t = t.trim();
        let t = t.strip_prefix("crate::").unwrap_or(t);
        t.split_whitespace().collect::<Vec<_>>().join(" ")
    };
    let (a, b) = (strip(a), strip(b));
    if a == b {
        return true;
    }
    if a.starts_with('\'') && b.starts_with('\'') {
        return true;
    }
    let ((ha, aa), (hb, ab)) = (
        crate::embed::generic_parts(&a),
        crate::embed::generic_parts(&b),
    );
    if aa.is_empty() && ab.is_empty() {
        return ha
            .chars()
            .all(|c| c.is_alphanumeric() || c == '_' || c == ':')
            && hb
                .chars()
                .all(|c| c.is_alphanumeric() || c == '_' || c == ':')
            && crate::embed::same_item(ha, hb);
    }
    aa.len() == ab.len()
        && crate::embed::same_item(ha, hb)
        && aa.iter().zip(&ab).all(|(x, y)| same_type(x, y))
}

/// The file beside the dumps the layouts are kept in.
pub(crate) const FILE: &str = "layouts.json";

/// The layouts beside `dumps`, none where the dump step wrote none.
pub(crate) fn load(dumps: &Path) -> Result<Kept, UorustError> {
    let file = dumps.join(FILE);
    if !file.exists() {
        return Ok(Kept::default());
    }
    let text = crate::embed::read_text(&file)?;
    serde_json::from_str(&text).map_err(|e| crate::error::io(&file, std::io::Error::other(e)))
}

/// The root file of the library of the package at `package`, from the
/// package: its lib target's `src_path`, as `cargo metadata` reads the
/// manifest (which may name it, fnv's `lib.rs`). A directory of no
/// manifest is no package, and its root is cargo's default, `src/lib.rs`.
pub(crate) fn library_file(package: &Path) -> Result<PathBuf, UorustError> {
    static READ: std::sync::Mutex<BTreeMap<PathBuf, PathBuf>> =
        std::sync::Mutex::new(BTreeMap::new());
    let manifest = package.join("Cargo.toml");
    if !manifest.is_file() {
        return Ok(PathBuf::from("src").join("lib.rs"));
    }
    let tool = |reason: String| {
        UorustError::Tool(format!(
            "cargo metadata of {}: {reason}",
            manifest.display()
        ))
    };
    let at = std::fs::canonicalize(&manifest).map_err(|e| tool(e.to_string()))?;
    if let Some(found) = READ.lock().ok().and_then(|r| r.get(&at).cloned()) {
        return Ok(found);
    }
    let out = std::process::Command::new("cargo")
        .args([
            "metadata",
            "-q",
            "--no-deps",
            "--offline",
            "--format-version",
            "1",
        ])
        .arg("--manifest-path")
        .arg(&at)
        .current_dir(package)
        // The standard library's workspace sets nightly features.
        .env("RUSTC_BOOTSTRAP", "1")
        .output()
        .map_err(|e| tool(e.to_string()))?;
    if !out.status.success() {
        return Err(tool(
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        ));
    }
    let meta: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|e| tool(e.to_string()))?;
    let library = ["lib", "rlib", "dylib", "proc-macro"];
    let src = meta
        .get("packages")
        .and_then(|p| p.as_array())
        .into_iter()
        .flatten()
        .filter(|p| {
            p.get("manifest_path")
                .and_then(|m| m.as_str())
                .and_then(|m| std::fs::canonicalize(m).ok())
                .is_some_and(|m| m == at)
        })
        .flat_map(|p| {
            p.get("targets")
                .and_then(|t| t.as_array())
                .into_iter()
                .flatten()
        })
        .find(|t| {
            t.get("kind").and_then(|k| k.as_array()).is_some_and(|k| {
                k.iter()
                    .any(|k| k.as_str().is_some_and(|k| library.contains(&k)))
            })
        })
        .and_then(|t| t.get("src_path")?.as_str().map(PathBuf::from))
        .ok_or_else(|| tool("no library target".into()))?;
    let root = at.parent().unwrap_or(&at).to_path_buf();
    let src = std::fs::canonicalize(&src).unwrap_or(src);
    let found = src
        .strip_prefix(&root)
        .map(Path::to_path_buf)
        .map_err(|_| tool(format!("a library outside the package, {}", src.display())))?;
    if let Ok(mut r) = READ.lock() {
        r.insert(at, found.clone());
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A manifest that names its library's root at `lib.rs`, as fnv's
    /// does, is read so, and a module beside it is found there.
    #[test]
    fn a_librarys_root_is_the_one_its_manifest_names() {
        let dir = std::env::temp_dir().join(format!("uorust-lib-path-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("Cargo.toml"),
            "[package]\nname = \"rooted\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[lib]\npath = \"lib.rs\"\n\n[workspace]\n",
        )
        .unwrap();
        std::fs::write(dir.join("lib.rs"), "mod inner;\n").unwrap();
        std::fs::write(dir.join("inner.rs"), "").unwrap();
        let lib = library_file(&dir).unwrap();
        assert_eq!(lib, PathBuf::from("lib.rs"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The committed `tests/fixtures/layouts/sample.json`, as the dump
    /// step keeps it beside the dumps, reads back to the layouts it holds,
    /// and writes back, as `run` writes it, to its own bytes.
    #[test]
    fn a_kept_layout_file_round_trips_byte_for_byte() {
        let sample = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/layouts/sample.json");
        let text = std::fs::read_to_string(&sample).expect("the sample");
        let dir = std::env::temp_dir().join(format!("uorust-layouts-trip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dir");
        std::fs::write(dir.join(FILE), &text).expect("kept");
        let kept = load(&dir).expect("the sample loads");
        let json = serde_json::to_string(&kept).expect("written");
        assert_eq!(json, text.trim_end());
        std::fs::write(dir.join(FILE), &json).expect("written again");
        let again = load(&dir).expect("reads again");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(again.layouts, kept.layouts);
        assert_eq!(again.names, kept.names);
        let index = Index::new(kept);
        let (ty, option) = index.get("Option<bool>").expect("by its trimmed name");
        assert_eq!(ty, "option::Option<bool>");
        assert_eq!(
            option.tag.as_ref().map(|t| t.encoding.clone()),
            Some(Encoding::Niche {
                untagged: 1,
                first: 0,
                last: 0,
                start: 2,
            })
        );
        assert_eq!(
            index.get("&u8").and_then(|(_, l)| l.scalar.clone()),
            Some(Scalar {
                prim: Prim::Pointer,
                start: 1,
                end: u128::from(u64::MAX),
            })
        );
        assert!(index
            .get("convert::Infallible")
            .is_some_and(|(_, l)| l.uninhabited));
    }
}
