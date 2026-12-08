//! Dump a Cargo package's MIR in the layout [`crate::embed::embed`] reads:
//! one directory of dumps per module, beside the `target.toml` of the host
//! the bodies were built for.
//!
//! Ported from UORust `src/registry.rs`: `dump` (the dump of a crate's
//! library, `-Zdump-mir=ElaborateBoxDerefs` with the debug profile's
//! overflow checks, its paths made relative, sharded by module with
//! `dump_item` and `dump_module`) and the `target.toml` that `embed_crate`
//! writes beside the shards. The compiler is the pinned toolchain's
//! ([`TOOLCHAIN`]), its unstable flags opened with `RUSTC_BOOTSTRAP=1`.

/// The build the MIR is dumped from: the debug profile's overflow checks,
/// without debug assertions (so without rustc's UB checks). `target.toml`
/// records both, and the embedding reads them from there.
pub const OVERFLOW_CHECKS: bool = true;
/// See [`OVERFLOW_CHECKS`].
pub const DEBUG_ASSERTIONS: bool = false;
/// Contract checks (`-Zcontract-checks`), which the dump does not turn on.
pub const CONTRACT_CHECKS: bool = false;

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::UorustError;

/// The toolchain the MIR path is pinned to: the rustc whose MIR the kinds
/// of [`crate::mir::spec`] are.
pub const TOOLCHAIN: &str = crate::mir::spec::TOOLCHAIN;

/// The module of the items at the crate's root.
pub const ROOT_MODULE: &str = "crate";

/// The suffix of each dump the embedding reads.
const DUMPED: &str = ".ElaborateBoxDerefs.before.mir";

fn tool(what: &str, reason: impl std::fmt::Display) -> UorustError {
    UorustError::Tool(format!("{what}: {reason}"))
}

fn run(what: &str, command: &mut Command) -> Result<Vec<u8>, UorustError> {
    let out = command.output().map_err(|e| tool(what, e))?;
    if !out.status.success() {
        return Err(tool(what, String::from_utf8_lossy(&out.stderr)));
    }
    Ok(out.stdout)
}

/// The item path a dump's file name names, its segments joined by `-`:
/// `serde.de-{impl#3}-f.2-0.ElaborateBoxDerefs.before.mir` names
/// `de-{impl#3}-f`.
pub fn dump_item(file: &str) -> Option<&str> {
    file.split_once('.')?.1.split('.').next()
}

/// The module a dumped item is in, given every item the crate's dumps name:
/// its first segment when that is a module's name (snake case, as a type's
/// or an impl's is not) and names no body itself (a function's closures go
/// with the function); [`ROOT_MODULE`] otherwise.
pub fn dump_module(item: &str, items: &std::collections::BTreeSet<&str>) -> String {
    match item.split_once('-') {
        Some((first, _))
            if first.starts_with(|c: char| c.is_ascii_lowercase() || c == '_')
                && !items.contains(first) =>
        {
            first.to_string()
        }
        _ => ROOT_MODULE.to_string(),
    }
}

/// The `--remap-path-prefix` that names a sysroot crate's sources
/// `library/<crate>/...`, for a package whose directory is in a `library`
/// directory; none for any other package.
fn sysroot_remap(dir: &Path) -> Vec<String> {
    let parent = dir.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str());
    let name = dir.file_name().and_then(|n| n.to_str());
    match (parent, name) {
        (Some("library"), Some(name)) => vec![format!("--remap-path-prefix={name}=library/{name}")],
        _ => Vec::new(),
    }
}

/// Dump the MIR of the library of the package at `dir` into `shards`, one
/// directory per module, with the host's `target.toml`; `work` holds the
/// build and the raw dumps.
pub fn dump(dir: &Path, work: &Path, shards: &Path) -> Result<(), UorustError> {
    dump_with(dir, work, shards, false)
}

/// One `#[test]` of a test-profile dump: the test's name (its path in the
/// crate), the body that runs it, and whether it expects a panic.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Test {
    pub name: String,
    pub body: String,
    #[serde(rename = "expectsPanic")]
    pub expects_panic: bool,
}

/// What the test harness made of one dump, read from the dump's text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Harness {
    /// `const T: TestDescAndFn`, the descriptor of test `T` (not ignored).
    Descriptor(Test),
    /// The descriptor of an ignored test: dropped with no test.
    Ignored,
    /// The generated `main` that calls `test_main_static`, or its promoted.
    Main,
}

/// The harness item a dump holds, if any. The descriptor `const T` and the
/// test function `fn T` share the MIR path `T`; the function's dump is the
/// one whose file name carries a `#N` disambiguator.
pub fn harness(item: &str, text: &str) -> Option<Harness> {
    let header = text.lines().find(|l| l.starts_with("fn ") || l.starts_with("const "))?;
    if let Some(rest) = header.strip_prefix("const ") {
        if let Some((path, ty)) = rest.split_once(": ") {
            if ty.starts_with("TestDescAndFn") {
                if text.contains("ignore: const true") {
                    return Some(Harness::Ignored);
                }
                let expects_panic = text.contains("test::ShouldPanic::Yes");
                return Some(Harness::Descriptor(Test {
                    name: path.to_string(),
                    body: path.to_string(),
                    expects_panic,
                }));
            }
        }
        if (item == "main" || item.starts_with("main-promoted")) && text.contains("TestDescAndFn") {
            return Some(Harness::Main);
        }
    }
    if item == "main" && text.contains("test_main_static") {
        return Some(Harness::Main);
    }
    None
}

/// [`dump`], and with `tests` the test profile's: the library built with
/// `--test`, so that its `#[test]` functions are dumped. The harness's
/// own items (descriptors, their thunks, `main`) are left out, and the
/// tests are written to `tests.json` beside the shards.
pub fn dump_with(dir: &Path, work: &Path, shards: &Path, tests: bool) -> Result<(), UorustError> {
    let toolchain = format!("+{TOOLCHAIN}");
    let dir = std::fs::canonicalize(dir).map_err(|e| tool("the package", e))?;
    let mir = work.join("mir");
    if mir.exists() {
        std::fs::remove_dir_all(&mir).map_err(|e| tool("mir", e))?;
    }
    std::fs::create_dir_all(&mir).map_err(|e| tool("mir", e))?;
    std::fs::create_dir_all(shards).map_err(|e| tool("mir", e))?;
    // Only the library's own flags carry the dump: `cargo rustc` passes them
    // to the one target.
    run(
        "cargo rustc",
        Command::new("cargo")
            .args([toolchain.as_str(), "rustc", "--lib", "-q"])
            .args(if tests { &["--profile", "test"][..] } else { &[][..] })
            .arg("--target-dir")
            .arg(work.join("target"))
            .arg("--")
            .arg("-Zdump-mir=ElaborateBoxDerefs")
            .arg(format!("-Zdump-mir-dir={}", mir.display()))
            .arg(format!("-Coverflow-checks={}", if OVERFLOW_CHECKS { "on" } else { "off" }))
            .arg(format!("-Cdebug-assertions={}", if DEBUG_ASSERTIONS { "on" } else { "off" }))
            .args(if CONTRACT_CHECKS { &["-Zcontract-checks=yes"][..] } else { &[][..] })
            // A lint the crate denies is a newer toolchain's opinion, not
            // its build: cargo caps a registry crate's lints so when it is
            // a dependency (try-lock's `#![deny(warnings)]`).
            .arg("--cap-lints=allow")
            // A sysroot crate (`library/core`) is built from its workspace's
            // root, which prints its spans `core/src/...`; the embedding reads
            // them as rust-src does, from the library's parent:
            // `library/core/src/...`.
            .args(sysroot_remap(&dir))
            .current_dir(&dir)
            // An inherited build directory would hold the crate built
            // already, and cargo would not run rustc to dump it again.
            .env_remove("CARGO_BUILD_BUILD_DIR")
            .env_remove("CARGO_BUILD_TARGET_DIR")
            .env_remove("CARGO_TARGET_DIR")
            .env("RUSTC_BOOTSTRAP", "1")
            .env("CARGO_INCREMENTAL", "0"),
    )?;
    let sysroot = String::from_utf8_lossy(&run(
        "rustc --print sysroot",
        Command::new("rustc").args([toolchain.as_str(), "--print", "sysroot"]),
    )?)
    .trim()
    .to_string();
    let cargo_home = std::env::var("CARGO_HOME")
        .unwrap_or_else(|_| format!("{}/.cargo", std::env::var("HOME").unwrap_or_default()));
    let own = format!("{}/", dir.display());
    let registry = format!("{cargo_home}/registry/src/");
    let mut files: Vec<PathBuf> = std::fs::read_dir(&mir)
        .map_err(|e| tool("mir", e))?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(DUMPED))
        })
        .collect();
    files.sort();
    let names: Vec<String> = files
        .iter()
        .map(|f| {
            f.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default()
                .to_string()
        })
        .collect();
    let mut texts = Vec::new();
    for file in &files {
        texts.push(std::fs::read_to_string(file).map_err(|e| tool("mir", e))?);
    }
    // The harness's items, and the thunk closure of each descriptor
    // (`T-{closure#0}` beside the descriptor `T`; the test function's own
    // closures are `T#N-{closure#0}`).
    let mut found = Vec::new();
    let mut dropped = std::collections::BTreeSet::new();
    if tests {
        for (name, text) in names.iter().zip(&texts) {
            let Some(item) = dump_item(name) else { continue };
            match harness(item, text) {
                Some(Harness::Descriptor(test)) => {
                    dropped.insert(item.to_string());
                    dropped.insert(format!("{item}-{{closure#0}}"));
                    found.push(test);
                }
                Some(Harness::Ignored) => {
                    dropped.insert(item.to_string());
                    dropped.insert(format!("{item}-{{closure#0}}"));
                }
                Some(Harness::Main) => {
                    dropped.insert(item.to_string());
                }
                None => {}
            }
        }
    }
    let items: std::collections::BTreeSet<&str> = names
        .iter()
        .filter_map(|n| dump_item(n))
        .filter(|i| !dropped.contains(*i))
        .collect();
    for ((_, name), text) in files.iter().zip(&names).zip(&texts) {
        let Some(item) = dump_item(name) else {
            continue;
        };
        if dropped.contains(item) {
            continue;
        }
        let module = dump_module(item, &items);
        let text = text
            .replace(&own, "")
            .replace(&registry, "<registry>/")
            .replace(&sysroot, "<sysroot>");
        let dest = shards.join(&module);
        std::fs::create_dir_all(&dest).map_err(|e| tool("mir", e))?;
        std::fs::write(dest.join(name), text).map_err(|e| tool("mir", e))?;
    }
    if tests {
        found.sort_by(|a, b| a.name.cmp(&b.name));
        let json = serde_json::to_string_pretty(&found).map_err(|e| tool("tests.json", e))?;
        std::fs::write(shards.join("tests.json"), format!("{json}\n"))
            .map_err(|e| tool("tests.json", e))?;
    }
    write_target(shards)?;
    // The package's structure; its modules come from the embedding. A
    // package cargo cannot describe (a sysroot crate outside its workspace)
    // is still dumped, without one.
    match crate::structure::structure(&dir) {
        Ok(mut structure) => {
            structure.tests = found;
            let json = serde_json::to_string_pretty(&structure).map_err(|e| tool("structure.json", e))?;
            std::fs::write(shards.join("structure.json"), format!("{json}\n"))
                .map_err(|e| tool("structure.json", e))
        }
        Err(e) => {
            eprintln!("dump: no structure.json: {e}");
            Ok(())
        }
    }
}

/// Write the host's `target.toml` into `shards`: its triple, pointer width
/// and data layout, as rustc states them (UORust's `embed_crate`).
pub fn write_target(shards: &Path) -> Result<(), UorustError> {
    let toolchain = format!("+{TOOLCHAIN}");
    let rustc = |args: &[&str]| -> Result<String, UorustError> {
        let out = run(
            "rustc",
            Command::new("rustc")
                .arg(&toolchain)
                .args(args)
                .env("RUSTC_BOOTSTRAP", "1"),
        )?;
        Ok(String::from_utf8_lossy(&out).into_owned())
    };
    let host = rustc(&["-vV"])?
        .lines()
        .find_map(|l| l.strip_prefix("host: "))
        .map(str::to_string)
        .ok_or_else(|| tool("rustc", "no host"))?;
    let width = rustc(&["--print", "cfg", "--target", &host])?
        .lines()
        .find_map(|l| l.strip_prefix("target_pointer_width=\""))
        .map(|w| w.trim_end_matches('"').to_string())
        .ok_or_else(|| tool("rustc", "no pointer width"))?;
    let spec: serde_json::Value = serde_json::from_str(&rustc(&[
        "-Zunstable-options",
        "--print",
        "target-spec-json",
        "--target",
        &host,
    ])?)
    .map_err(|e| tool("rustc", e))?;
    let layout = spec
        .get("data-layout")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| tool("rustc", "no data layout"))?;
    std::fs::write(
        shards.join("target.toml"),
        format!(
            "triple = \"{host}\"\npointer_width = {width}\ndata_layout = \"{layout}\"\n\
             overflow_checks = {OVERFLOW_CHECKS}\ndebug_assertions = {DEBUG_ASSERTIONS}\ncontract_checks = {CONTRACT_CHECKS}\n"
        ),
    )
    .map_err(|e| tool("target.toml", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_build_toolchain_is_the_pinned_one() {
        #[derive(serde::Deserialize)]
        struct File {
            toolchain: Channel,
        }
        #[derive(serde::Deserialize)]
        struct Channel {
            channel: String,
        }
        let file: File =
            toml::from_str(include_str!("../rust-toolchain.toml")).expect("rust-toolchain.toml");
        assert_eq!(file.toolchain.channel, TOOLCHAIN);
    }

    #[test]
    fn the_harness_is_told_from_the_tests() {
        let descriptor = "// MIR\n\nconst tests::adds: TestDescAndFn = {\n  _4 = test::ShouldPanic::Yes;\n  ignore: const false\n";
        assert_eq!(
            harness("tests-adds", descriptor),
            Some(Harness::Descriptor(Test {
                name: "tests::adds".into(),
                body: "tests::adds".into(),
                expects_panic: true
            }))
        );
        assert_eq!(harness("tests-adds#1", "// MIR\n\nfn tests::adds() -> () {\n"), None);
        assert_eq!(
            harness("main", "fn main() -> () {\n  _0 = test_main_static(move _1)\n"),
            Some(Harness::Main)
        );
        assert_eq!(harness("main", "fn main() -> () {\n"), None);
    }

    #[test]
    fn a_dump_is_sharded_by_its_first_module() {
        let names = [
            "walk.capped_sum.2-0.ElaborateBoxDerefs.before.mir",
            "walk.inner-f.2-0.ElaborateBoxDerefs.before.mir",
            "walk.f-{closure#0}.2-0.ElaborateBoxDerefs.before.mir",
            "walk.f.2-0.ElaborateBoxDerefs.before.mir",
        ];
        let items: std::collections::BTreeSet<&str> =
            names.iter().filter_map(|n| dump_item(n)).collect();
        let modules: Vec<String> = names
            .iter()
            .map(|n| dump_module(dump_item(n).unwrap(), &items))
            .collect();
        assert_eq!(modules, ["crate", "inner", "crate", "crate"]);
    }
}
