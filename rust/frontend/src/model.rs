//! The evaluator the bodies are embedded for, as LexLean reads it: the
//! semantic snapshot (`lexlean snapshot`, run by `tools/lx.sh`) of the
//! module [`crate::embed::MIR`] of the package this crate is part of, never
//! its source text. What the embedding asks of the evaluator, which
//! intrinsics it defines and which constructs it leaves undefined, is read
//! from the definitions' linked IR, so the model stays the one authority.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

use serde_json::Value;

use crate::UorustError;

/// The evaluator's parameter its table of intrinsics compares a callee's
/// name with (`evalIntrinsic` and the tables it consults).
const INTRINSIC: &str = "name";

/// The evaluator's parameter `floatIntrinsic` compares a float
/// intrinsic's operation with.
const FLOAT_OPERATION: &str = "op";

/// The evaluator's parameter it compares a query of a type argument's
/// layout with (`layoutQuery`).
const LAYOUT_QUERY: &str = "query";

/// The outcome the evaluator answers a construct it does not define with,
/// naming the construct.
const UNDEFINED: &str = "Outcome.undefined";

/// What the embedding reads of the evaluator.
pub(crate) struct Evaluator {
    /// The intrinsics it defines.
    pub(crate) intrinsics: BTreeSet<String>,
    /// The float intrinsics it defines by their operation.
    pub(crate) float_intrinsics: BTreeSet<String>,
    /// The intrinsics of a type argument's layout it defines.
    pub(crate) layout_queries: BTreeSet<String>,
    /// The constructs it answers as undefined.
    pub(crate) undefined: BTreeSet<String>,
}

/// The evaluator, read once.
pub(crate) fn evaluator() -> Result<&'static Evaluator, UorustError> {
    static READ: OnceLock<Result<Evaluator, UorustError>> = OnceLock::new();
    READ.get_or_init(read).as_ref().map_err(Clone::clone)
}

/// This crate's package: the workspace member the crate's directory is in.
fn package() -> PathBuf {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    manifest.parent().unwrap_or(manifest).to_path_buf()
}

/// The entry point of the package's project that is module `name`: under a
/// source root, the file whose name is the module's.
fn entrypoint(package: &Path, name: &str) -> Result<String, UorustError> {
    let path = package.join("lexlean.toml");
    let malformed = |reason: String| UorustError::Malformed {
        path: path.clone(),
        reason,
    };
    let text = std::fs::read_to_string(&path).map_err(|e| UorustError::Io {
        path: path.clone(),
        reason: e.to_string(),
    })?;
    let project: toml::Table = text
        .parse()
        .map_err(|e: toml::de::Error| malformed(e.to_string()))?;
    let strings = |key: &str| -> Vec<String> {
        project
            .get(key)
            .and_then(toml::Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect()
    };
    let roots = strings("source_roots");
    strings("entrypoints")
        .into_iter()
        .find(|entry| {
            let entry = Path::new(entry);
            let module = entry
                .file_name()
                .and_then(|f| f.to_str())
                .and_then(|f| f.split('.').next());
            roots.iter().any(|r| entry.parent() == Some(Path::new(r))) && module == Some(name)
        })
        .ok_or_else(|| malformed(format!("no entry point is module {name}")))
}

fn read() -> Result<Evaluator, UorustError> {
    let package = package();
    let workspace = package.parent().unwrap_or(&package);
    let member = package
        .file_name()
        .and_then(|m| m.to_str())
        .unwrap_or_default();
    let entry = entrypoint(&package, crate::embed::MIR)?;
    let tool = |reason: String| UorustError::Tool(format!("lexlean snapshot {entry}: {reason}"));
    let out = Command::new("sh")
        .arg(workspace.join("tools").join("lx.sh"))
        .args([member, "snapshot", &entry])
        .output()
        .map_err(|e| tool(e.to_string()))?;
    if !out.status.success() {
        return Err(tool(String::from_utf8_lossy(&out.stderr).into_owned()));
    }
    let snapshot: Value = serde_json::from_slice(&out.stdout).map_err(|e| tool(e.to_string()))?;
    let module = snapshot["modules"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|m| m["name"] == crate::embed::MIR)
        .ok_or_else(|| tool(format!("the snapshot has no module {}", crate::embed::MIR)))?;
    let mut read = Read::default();
    for declaration in module["declarations"].as_array().into_iter().flatten() {
        read.walk(&declaration["linked_ir"]);
    }
    let mut take = |parameter: &str| read.compared.remove(parameter).unwrap_or_default();
    Ok(Evaluator {
        intrinsics: take(INTRINSIC),
        float_intrinsics: take(FLOAT_OPERATION),
        layout_queries: take(LAYOUT_QUERY),
        undefined: read.undefined,
    })
}

/// The strings a model's linked IR compares each variable with, and those
/// it answers as undefined.
#[derive(Default)]
struct Read {
    compared: BTreeMap<String, BTreeSet<String>>,
    undefined: BTreeSet<String>,
}

impl Read {
    fn walk(&mut self, node: &Value) {
        match node {
            Value::Object(fields) => {
                match (
                    fields.get("kind").and_then(Value::as_str),
                    fields.get("arguments"),
                ) {
                    (Some("primitive"), Some(Value::Array(args)))
                        if node["operation"] == "equal" =>
                    {
                        if let [var, literal] = args.as_slice() {
                            if let (Some(name), Some(s)) =
                                (leaf(var, "var", "name"), leaf(literal, "string", "value"))
                            {
                                self.compared
                                    .entry(name.to_string())
                                    .or_default()
                                    .insert(s.to_string());
                            }
                        }
                    }
                    (Some("constructor"), Some(Value::Array(args)))
                        if node["constructor"]["name"] == UNDEFINED =>
                    {
                        self.undefined.extend(
                            args.iter()
                                .filter_map(|a| leaf(a, "string", "value"))
                                .map(str::to_string),
                        );
                    }
                    _ => {}
                }
                fields.values().for_each(|v| self.walk(v));
            }
            Value::Array(items) => items.iter().for_each(|v| self.walk(v)),
            _ => {}
        }
    }
}

/// The text of a leaf of the linked IR of kind `kind`, held in `field`: a
/// variable's name, a string literal's value.
fn leaf<'v>(node: &'v Value, kind: &str, field: &str) -> Option<&'v str> {
    (node["kind"] == kind)
        .then(|| node[field].as_str())
        .flatten()
}
