//! The JS register's handlers: each row of js/register/ecma262.json mapped to the function that implements it
//! (docs/js-lowering.md, "The register, held by js/register/check.mjs").
//!
//! The map is derived from the code, not written by hand. A function says which clause of ECMA-262 it implements by
//! linking to it, `https://tc39.es/ecma262/#<id>`, in its doc comment: Boa does so throughout (`boa_engine`,
//! `boa_ast`), and so does the C7 runtime (`uorx-js-lower`), whose builders link each production they build
//! (`#prod-<Nonterminal>`). [`citations`] reads those links from rustdoc's JSON output with a Markdown parser
//! (`pulldown-cmark`) and a URL parser (`url`), never by scanning text, and [`Handlers::derive`] matches them to the
//! register's rows.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::Command;

use pulldown_cmark::{Event, Parser, Tag};
use serde_json::Value;

/// The host of the specification's links.
pub const SPEC_HOST: &str = "tc39.es";
/// The first path segment of the specification's links (the living standard, whose ids the register's edition
/// keeps).
pub const SPEC_PATH: &str = "ecma262";
/// The prefix of a grammar production's id: `prod-<Nonterminal>`.
pub const PRODUCTION_PREFIX: &str = "prod-";
/// The rustdoc JSON format this reads (rustdoc-types' FORMAT_VERSION for the pinned toolchain).
pub const FORMAT_VERSION: u64 = 57;

/// A doc link from one item to one clause or production of ECMA-262.
#[derive(Clone, Debug)]
pub struct Citation {
    /// The clause or production id the link names (its URL fragment).
    pub id: String,
    /// The citing item's path, `crate::module::Type::function`.
    pub item: String,
    /// Whether the citing item is a function (or method), rather than a type, module or constant.
    pub function: bool,
}

/// Runs `cargo rustdoc` for `package` of the workspace at `manifest`, with private items, into `target_dir`, and
/// gives the path of its JSON output.
pub fn rustdoc(manifest: &Path, package: &str, target_dir: &Path) -> PathBuf {
    let status = Command::new(std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into()))
        .args(["rustdoc", "--lib", "--quiet", "--package", package, "--manifest-path"])
        .arg(manifest)
        .arg("--target-dir")
        .arg(target_dir)
        .args(["--", "-Zunstable-options", "--output-format", "json", "--document-private-items"])
        // rustdoc's JSON output is unstable: the pinned toolchain's format (FORMAT_VERSION) is the one read
        .env("RUSTC_BOOTSTRAP", "1")
        .status()
        .expect("cargo runs");
    assert!(status.success(), "cargo rustdoc --package {package} failed");
    target_dir.join("doc").join(format!("{}.json", package.replace('-', "_")))
}

/// Every link to ECMA-262 in the doc comments of the crate whose rustdoc JSON is `doc`.
pub fn citations(doc: &Value) -> Vec<Citation> {
    assert_eq!(doc["format_version"].as_u64(), Some(FORMAT_VERSION), "rustdoc JSON format");
    let index = doc["index"].as_object().expect("rustdoc JSON has an index");
    let names = Names::new(doc);
    let mut found = Vec::new();
    for (id, item) in index {
        let Some(docs) = item["docs"].as_str() else { continue };
        let function = item["inner"].get("function").is_some();
        for target in links(docs) {
            if let Some(clause) = clause_id(&target) {
                found.push(Citation { id: clause, item: names.of(id), function });
            }
        }
    }
    found
}

/// The destinations of every link in a Markdown text: inline, reference (resolved by the parser) and autolinks.
fn links(markdown: &str) -> Vec<String> {
    Parser::new(markdown)
        .filter_map(|event| match event {
            Event::Start(Tag::Link { dest_url, .. }) => Some(dest_url.into_string()),
            _ => None,
        })
        .collect()
}

/// The clause id a link names, if it links to ECMA-262.
fn clause_id(target: &str) -> Option<String> {
    let url = url::Url::parse(target).ok()?;
    if url.host_str() != Some(SPEC_HOST) || url.path_segments()?.next() != Some(SPEC_PATH) {
        return None;
    }
    let fragment = url.fragment()?;
    Some(percent_encoding::percent_decode_str(fragment).decode_utf8().ok()?.into_owned())
}

/// Item paths: rustdoc's `paths` for the items it lists, `Type::item` for an impl block's items (and the type for the
/// block itself), and the owner's path and the name for a trait's or module's other items.
struct Names<'a> {
    doc: &'a Value,
    /// For an item of an impl block, trait or module, that owner's id.
    owner: HashMap<String, String>,
}

/// The kinds of item that hold other items: an impl block, a trait, a module.
const OWNERS: [&str; 3] = ["impl", "trait", "module"];

impl<'a> Names<'a> {
    fn new(doc: &'a Value) -> Self {
        let mut owner = HashMap::new();
        for (id, item) in doc["index"].as_object().expect("an index") {
            for kind in OWNERS {
                for child in item["inner"][kind]["items"].as_array().into_iter().flatten() {
                    owner.insert(child.to_string(), id.clone());
                }
            }
        }
        Names { doc, owner }
    }

    fn of(&self, id: &str) -> String {
        if let Some(path) = self.doc["paths"][id]["path"].as_array() {
            return path.iter().map(|segment| segment.as_str().expect("a path segment")).collect::<Vec<_>>().join("::");
        }
        let item = &self.doc["index"][id];
        if item["inner"].get("impl").is_some() {
            return self.self_type(id);
        }
        let name = item["name"].as_str().unwrap_or_default();
        match self.owner.get(id) {
            Some(block) if self.doc["index"][block]["inner"].get("impl").is_some() => {
                format!("{}::{name}", self.self_type(block))
            }
            Some(owner) => format!("{}::{name}", self.of(owner)),
            None => name.to_owned(),
        }
    }

    /// The type an impl block is for, by its path where rustdoc resolves one; for a blanket impl of a trait
    /// (`impl<T: Bound> Trait for T`), `<T as Trait>`.
    fn self_type(&self, block: &str) -> String {
        let inner = &self.doc["index"][block]["inner"]["impl"];
        let resolved = |path: &Value| match path["id"].as_u64() {
            Some(id) if self.doc["paths"].get(id.to_string()).is_some() => self.of(&id.to_string()),
            _ => path["path"].as_str().unwrap_or_default().to_owned(),
        };
        match (inner["for"].get("resolved_path"), inner["for"]["generic"].as_str()) {
            (Some(path), _) => resolved(path),
            (None, Some(generic)) => format!("<{generic} as {}>", resolved(&inner["trait"])),
            (None, None) => String::new(),
        }
    }
}

/// A row of the register.
#[derive(Clone, Debug)]
pub struct Row {
    pub id: String,
    pub kind: String,
    /// The clause that holds the row.
    pub clause: String,
    /// A production row's nonterminal.
    pub nonterminal: Option<String>,
}

impl Row {
    /// Whether the row is a production's alternative (syntactic, lexical or numeric string grammar).
    pub fn is_production(&self) -> bool {
        self.nonterminal.is_some()
    }
}

/// The register: its rows, and each holding clause's ancestors.
pub struct Register {
    pub rows: Vec<Row>,
    ancestors: HashMap<String, Vec<String>>,
}

impl Register {
    pub fn read(path: &Path) -> Self {
        let json: Value = serde_json::from_slice(&std::fs::read(path).expect("the register is readable"))
            .expect("the register is JSON");
        let text = |value: &Value| value.as_str().expect("a string").to_owned();
        let rows = json["rows"]
            .as_array()
            .expect("rows")
            .iter()
            .map(|row| Row {
                id: text(&row["id"]),
                kind: text(&row["kind"]),
                clause: text(&row["clause"]),
                nonterminal: row.get("nonterminal").map(text),
            })
            .collect();
        let ancestors = json["clauses"]
            .as_array()
            .expect("clauses")
            .iter()
            .map(|clause| {
                (text(&clause["id"]), clause["ancestors"].as_array().expect("ancestors").iter().map(text).collect())
            })
            .collect();
        Register { rows, ancestors }
    }

    /// Whether the row's clause is `root` or lies within it.
    pub fn within(&self, row: &Row, root: &str) -> bool {
        row.clause == root || self.ancestors.get(&row.clause).is_some_and(|up| up.iter().any(|id| id == root))
    }
}

/// A part of the specification another component implements whole, entered through one function: the rows of the
/// given kinds in the subtree of `root` are handled by the function that cites `entry`.
pub struct Delegation {
    /// The clause whose subtree is delegated.
    pub root: &'static str,
    /// The row kinds delegated (other rows in the subtree are matched on their own).
    pub kinds: &'static [&'static str],
    /// The clause the entry function cites.
    pub entry: &'static str,
    /// Who implements the subtree, and how the entry reaches it.
    pub why: &'static str,
}

/// How a row got its handler.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Source {
    /// A function cites the row's id.
    Cited,
    /// A builder cites the production's `prod-<Nonterminal>`.
    Production,
    /// A [`Delegation`] covers it.
    Delegated,
}

/// The handled set, as check.mjs takes it, and the rows with none.
pub struct Handlers {
    /// Row id to (handler item, how it was found).
    pub handled: BTreeMap<String, (String, Source)>,
    /// Rows with no handler.
    pub unhandled: Vec<Row>,
}

impl Handlers {
    /// Matches citations to rows. A row is handled by an item citing its id (a function before a type, then the
    /// first path in order); a production row by an item of `builders` (the crate that builds the AST) citing
    /// `prod-<Nonterminal>`; otherwise by the entry of a delegation covering it.
    pub fn derive(register: &Register, citations: &[Citation], builders: &str, delegations: &[Delegation]) -> Self {
        let mut by_id: HashMap<&str, Vec<&Citation>> = HashMap::new();
        for citation in citations {
            by_id.entry(&citation.id).or_default().push(citation);
        }
        for cited in by_id.values_mut() {
            cited.sort_by(|a, b| b.function.cmp(&a.function).then_with(|| a.item.cmp(&b.item)));
        }
        let first = |id: &str| by_id.get(id).and_then(|cited| cited.first()).map(|c| c.item.clone());
        let builder_prefix = format!("{builders}::");
        let production = |nonterminal: &str| {
            by_id
                .get(format!("{PRODUCTION_PREFIX}{nonterminal}").as_str())
                .and_then(|cited| cited.iter().find(|c| c.item.starts_with(&builder_prefix)))
                .map(|c| c.item.clone())
        };
        let mut handled = BTreeMap::new();
        let mut unhandled = Vec::new();
        for row in &register.rows {
            let found = if row.is_production() {
                row.nonterminal.as_deref().and_then(production).map(|item| (item, Source::Production))
            } else {
                first(&row.id).map(|item| (item, Source::Cited))
            }
            .or_else(|| {
                delegations
                    .iter()
                    .filter(|d| d.kinds.contains(&row.kind.as_str()) && register.within(row, d.root))
                    .find_map(|d| first(d.entry))
                    .map(|item| (item, Source::Delegated))
            });
            match found {
                Some(found) => {
                    handled.insert(row.id.clone(), found);
                }
                None => unhandled.push(row.clone()),
            }
        }
        Handlers { handled, unhandled }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_inline_reference_and_autolinks() {
        let docs = "Does [X](https://tc39.es/ecma262/#sec-x) and [Y][spec], see <https://tc39.es/ecma262/#prod-Y>.\n\n\
                    [spec]: https://tc39.es/ecma262/#sec-%25throwtypeerror%25\n\n\
                    Not [this](https://example.com/ecma262/#sec-z) or [that](https://tc39.es/ecma402/#sec-w).";
        let ids: Vec<_> = links(docs).iter().filter_map(|link| clause_id(link)).collect();
        assert_eq!(ids, ["sec-x", "sec-%throwtypeerror%", "prod-Y"]);
    }
}
