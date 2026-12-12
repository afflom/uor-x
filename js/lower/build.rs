//! The corpus tests (tests/corpus.rs): js/lower/corpus.mjs writes each program of js/corpus as C6's intake of the
//! script node runs, with node's outcome, to OUT_DIR; this writes `corpus.rs` there, one `#[test]` per program that
//! includes both files, so a test binary carries its programs (as its width-1 run needs: a lane reads no files).
//!
//! `UORX_JS_CORPUS` (program names as corpus/expected.tsv names them, separated by spaces) limits the tests to
//! those programs; by default every program is a test.
//!
//! The module programs (tests/modules.rs) are made the same way: js/lower/corpus-modules.mjs writes each program of
//! js/corpus-modules as its intake, the observer's script and node's outcome, and this writes `modules.rs`, one
//! `#[test]` per program. `UORX_JS_MODULES` (program folder names) limits them.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The environment variable that names the programs to test.
const PROGRAMS: &str = "UORX_JS_CORPUS";
/// The environment variable that names the module programs to test.
const MODULE_PROGRAMS: &str = "UORX_JS_MODULES";

fn main() {
    let here = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let js = here.parent().expect("js/lower is in js/").to_path_buf();
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"));
    for input in
        ["corpus", "corpus-modules", "frontend", "harness", "prelude", "lower/corpus.mjs", "lower/corpus-modules.mjs"]
    {
        println!("cargo:rerun-if-changed={}", js.join(input).display());
    }
    println!("cargo:rerun-if-env-changed={PROGRAMS}");
    println!("cargo:rerun-if-env-changed={MODULE_PROGRAMS}");

    let corpus = out.join("corpus");
    let list = run(&js, &here.join("corpus.mjs"), &corpus, PROGRAMS, "corpus.json");
    let mut tests = String::new();
    for program in &list {
        let name = program["name"].as_str().expect("a name");
        let file = |key: &str| corpus.join(program[key].as_str().expect("a file")).display().to_string();
        writeln!(
            tests,
            "#[test]\nfn {test}() {{\n    check({name:?}, include_str!({intake:?}), include_str!({script:?}), include_str!({expected:?}));\n}}\n",
            test = test_name(name),
            intake = file("intake"),
            script = file("script"),
            expected = file("expected"),
        )
        .expect("a String takes any write");
    }
    std::fs::write(out.join("corpus.rs"), tests).expect("corpus.rs is written");

    let modules = out.join("modules");
    let list = run(&js, &here.join("corpus-modules.mjs"), &modules, MODULE_PROGRAMS, "modules.json");
    let mut tests = String::new();
    for program in &list {
        let name = program["name"].as_str().expect("a name");
        let file = |key: &str| modules.join(program[key].as_str().expect("a file")).display().to_string();
        writeln!(
            tests,
            "#[test]\nfn {test}() {{\n    check({name:?}, include_str!({intake:?}), include_str!({entry:?}), include_str!({expected:?}));\n}}\n",
            test = test_name(name),
            intake = file("intake"),
            entry = file("entry"),
            expected = file("expected"),
        )
        .expect("a String takes any write");
    }
    std::fs::write(out.join("modules.rs"), tests).expect("modules.rs is written");
}

/// Runs the generator `script` (from js/) into `dir` for the programs the environment variable `names` lists (all
/// by default), and gives the list it writes to `list`.
fn run(js: &Path, script: &Path, dir: &Path, names: &str, list: &str) -> Vec<serde_json::Value> {
    let names = std::env::var(names).unwrap_or_default();
    let status = Command::new("node")
        .current_dir(js)
        .arg(script)
        .arg(dir)
        .args(names.split_whitespace())
        .status()
        .expect("node runs the generator");
    assert!(status.success(), "{} failed", script.display());
    let list: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join(list)).expect("the generator's list")).expect("JSON");
    list.as_array().expect("a list of programs").clone()
}

/// A test's name: the program's path, each character that is neither a letter nor a digit an underscore.
fn test_name(name: &str) -> String {
    name.chars().map(|c| if c.is_alphanumeric() { c.to_ascii_lowercase() } else { '_' }).collect()
}
