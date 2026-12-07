//! A Cargo package's `Structure` (core's `UorXCore.Structure::Structure`)
//! as JSON: the package and every package it depends on, in `cargo
//! metadata`'s resolve order with the root first, its targets, and the
//! checksums Cargo.lock records. Modules, effects and tests are filled in
//! later (from the embedding, the lowered program and `tests.json`).

use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::dump::{Test, TOOLCHAIN};
use crate::UorustError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Checksum {
    /// `none`, `sha1`, `sha256` or `sha512`, as core's `Checksum`.
    pub kind: String,
    /// Lower-case hex of the digest; empty for `none`.
    pub hex: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Package {
    pub name: String,
    pub version: String,
    pub ecosystem: String,
    pub source: String,
    pub checksum: Checksum,
    pub license: String,
    /// Indices into the structure's `packages`.
    pub dependencies: Vec<usize>,
    pub local: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Setting {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Target {
    pub name: String,
    pub kind: String,
    /// Paths relative to the package's directory.
    pub roots: Vec<String>,
    pub settings: Vec<Setting>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Module {
    pub path: String,
    pub package: usize,
    pub target: usize,
    pub bodies: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Structure {
    pub name: String,
    pub version: String,
    pub namespace: String,
    pub created: String,
    pub root: usize,
    pub packages: Vec<Package>,
    pub targets: Vec<Target>,
    pub modules: Vec<Module>,
    pub tests: Vec<Test>,
}

/// The fixed creation time: a structure is a function of its inputs, so it
/// carries no clock.
pub const CREATED: &str = "1970-01-01T00:00:00Z";

fn fail(reason: impl std::fmt::Display) -> UorustError {
    UorustError::Tool(format!("structure: {reason}"))
}

fn text(v: &serde_json::Value, key: &str) -> String {
    v.get(key).and_then(serde_json::Value::as_str).unwrap_or_default().to_string()
}

/// The checksums Cargo.lock records, by `name version`.
fn lock_checksums(dir: &Path) -> std::collections::BTreeMap<String, String> {
    let mut sums = std::collections::BTreeMap::new();
    let Ok(lock) = std::fs::read_to_string(dir.join("Cargo.lock")) else {
        return sums;
    };
    let Ok(lock) = lock.parse::<toml::Table>() else {
        return sums;
    };
    for p in lock.get("package").and_then(toml::Value::as_array).into_iter().flatten() {
        let field = |k: &str| p.get(k).and_then(toml::Value::as_str).unwrap_or_default().to_string();
        let sum = field("checksum");
        if !sum.is_empty() {
            sums.insert(format!("{} {}", field("name"), field("version")), sum);
        }
    }
    sums
}

/// The structure of `cargo metadata`'s output for the package in `dir`
/// (`metadata` is that output; `dir` is where Cargo.lock is looked for).
pub fn from_metadata(metadata: &serde_json::Value, dir: &Path) -> Result<Structure, UorustError> {
    let packages = metadata.get("packages").and_then(serde_json::Value::as_array).ok_or_else(|| fail("no packages"))?;
    let root_id = metadata
        .pointer("/resolve/root")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
        .or_else(|| {
            metadata
                .get("workspace_members")
                .and_then(serde_json::Value::as_array)
                .and_then(|m| m.first())
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        })
        .ok_or_else(|| fail("no root package"))?;
    // The root first, then the rest by id: indices are stable for a lock.
    let mut ordered: Vec<&serde_json::Value> = packages.iter().collect();
    ordered.sort_by_key(|p| (text(p, "id") != root_id, text(p, "id")));
    let index: std::collections::BTreeMap<String, usize> =
        ordered.iter().enumerate().map(|(i, p)| (text(p, "id"), i)).collect();
    let mut edges: std::collections::BTreeMap<String, Vec<usize>> = std::collections::BTreeMap::new();
    for node in metadata.pointer("/resolve/nodes").and_then(serde_json::Value::as_array).into_iter().flatten() {
        let mut deps: Vec<usize> = node
            .get("dependencies")
            .and_then(serde_json::Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(serde_json::Value::as_str)
            .filter_map(|d| index.get(d).copied())
            .collect();
        deps.sort_unstable();
        deps.dedup();
        edges.insert(text(node, "id"), deps);
    }
    let sums = lock_checksums(dir);
    let root = ordered.first().ok_or_else(|| fail("no packages"))?;
    let root_dir = Path::new(&text(root, "manifest_path")).parent().map(Path::to_path_buf).unwrap_or_default();
    let mut out = Vec::new();
    for p in &ordered {
        let (name, version) = (text(p, "name"), text(p, "version"));
        let source = text(p, "source");
        let local = source.is_empty();
        let checksum = match sums.get(&format!("{name} {version}")) {
            Some(hex) => Checksum { kind: "sha256".into(), hex: hex.clone() },
            None => Checksum { kind: "none".into(), hex: String::new() },
        };
        out.push(Package {
            name,
            version,
            ecosystem: "cargo".into(),
            source: if local { "path+.".into() } else { source },
            checksum,
            license: text(p, "license"),
            dependencies: edges.get(&text(p, "id")).cloned().unwrap_or_default(),
            local,
        });
    }
    let mut targets = Vec::new();
    for t in root.get("targets").and_then(serde_json::Value::as_array).into_iter().flatten() {
        let kinds: Vec<String> = t
            .get("kind")
            .and_then(serde_json::Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(serde_json::Value::as_str)
            .map(str::to_string)
            .collect();
        let src = text(t, "src_path");
        let rel = Path::new(&src).strip_prefix(&root_dir).map(|r| r.to_string_lossy().into_owned()).unwrap_or(src);
        let mut settings = vec![Setting { key: "edition".into(), value: text(t, "edition") }];
        for ct in t.get("crate_types").and_then(serde_json::Value::as_array).into_iter().flatten().filter_map(serde_json::Value::as_str) {
            settings.push(Setting { key: "crate-type".into(), value: ct.into() });
        }
        targets.push(Target { name: text(t, "name"), kind: kinds.join(","), roots: vec![rel], settings });
    }
    // The library first: the bodies the embedding reads are the library's.
    targets.sort_by_key(|t| (t.kind != "lib", t.name.clone()));
    Ok(Structure {
        name: out[0].name.clone(),
        version: out[0].version.clone(),
        namespace: "cargo".into(),
        created: CREATED.into(),
        root: 0,
        packages: out,
        targets,
        modules: Vec::new(),
        tests: Vec::new(),
    })
}

/// The structure of the package in `dir`, from `cargo metadata` run with the
/// pinned toolchain.
pub fn structure(dir: &Path) -> Result<Structure, UorustError> {
    let out = Command::new("cargo")
        .args([format!("+{TOOLCHAIN}").as_str(), "metadata", "--format-version", "1"])
        .current_dir(dir)
        // A sysroot crate's workspace uses unstable manifest keys.
        .env("RUSTC_BOOTSTRAP", "1")
        .output()
        .map_err(fail)?;
    if !out.status.success() {
        return Err(fail(String::from_utf8_lossy(&out.stderr)));
    }
    let metadata: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(fail)?;
    from_metadata(&metadata, dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_root_comes_first_and_edges_are_indices() {
        let metadata = serde_json::json!({
            "packages": [
                {"id": "registry+x#dep@1.0.0", "name": "dep", "version": "1.0.0", "source": "registry+x", "license": "MIT", "manifest_path": "/r/dep/Cargo.toml", "targets": []},
                {"id": "path+file:///p#app@0.1.0", "name": "app", "version": "0.1.0", "source": null, "license": null, "manifest_path": "/p/Cargo.toml",
                 "targets": [{"name": "app", "kind": ["lib"], "crate_types": ["lib"], "src_path": "/p/src/lib.rs", "edition": "2021"}]}
            ],
            "resolve": {"root": "path+file:///p#app@0.1.0", "nodes": [
                {"id": "path+file:///p#app@0.1.0", "dependencies": ["registry+x#dep@1.0.0"]},
                {"id": "registry+x#dep@1.0.0", "dependencies": []}
            ]}
        });
        let s = from_metadata(&metadata, Path::new("/nonexistent")).unwrap();
        assert_eq!(s.name, "app");
        assert_eq!(s.packages[0].dependencies, vec![1]);
        assert!(s.packages[0].local && !s.packages[1].local);
        assert_eq!(s.packages[1].source, "registry+x");
        assert_eq!(s.targets[0].roots, vec!["src/lib.rs".to_string()]);
    }
}
