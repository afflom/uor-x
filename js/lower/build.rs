//! The corpus tests (tests/corpus.rs): js/lower/corpus.mjs writes each program of js/corpus as C6's intake of the
//! script node runs, with node's outcome, to OUT_DIR; this writes `corpus.rs` there, one `#[test]` per program that
//! includes both files, so a test binary carries its programs (as its width-1 run needs: a lane reads no files).
//!
//! `UORX_JS_CORPUS` (program names as corpus/expected.tsv names them, separated by spaces) limits the tests to
//! those programs; by default every program is a test.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::process::Command;

/// The environment variable that names the programs to test.
const PROGRAMS: &str = "UORX_JS_CORPUS";

fn main() {
    let here = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let js = here.parent().expect("js/lower is in js/").to_path_buf();
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"));
    for input in ["corpus", "frontend", "harness", "prelude", "lower/corpus.mjs"] {
        println!("cargo:rerun-if-changed={}", js.join(input).display());
    }
    println!("cargo:rerun-if-env-changed={PROGRAMS}");

    let corpus = out.join("corpus");
    let names = std::env::var(PROGRAMS).unwrap_or_default();
    let status = Command::new("node")
        .current_dir(&js)
        .arg(here.join("corpus.mjs"))
        .arg(&corpus)
        .args(names.split_whitespace())
        .status()
        .expect("node runs js/lower/corpus.mjs");
    assert!(status.success(), "js/lower/corpus.mjs failed");

    let list: serde_json::Value =
        serde_json::from_slice(&std::fs::read(corpus.join("corpus.json")).expect("corpus.json"))
            .expect("corpus.json is JSON");
    let mut tests = String::new();
    for program in list.as_array().expect("a list of programs") {
        let name = program["name"].as_str().expect("a name");
        // the test's name: the program's path, each character that is neither a letter nor a digit an underscore
        let test: String =
            name.chars().map(|c| if c.is_alphanumeric() { c.to_ascii_lowercase() } else { '_' }).collect();
        let file = |key: &str| corpus.join(program[key].as_str().expect("a file")).display().to_string();
        writeln!(
            tests,
            "#[test]\nfn {test}() {{\n    check({name:?}, include_str!({intake:?}), include_str!({script:?}), include_str!({expected:?}));\n}}\n",
            intake = file("intake"),
            script = file("script"),
            expected = file("expected"),
        )
        .expect("a String takes any write");
    }
    std::fs::write(out.join("corpus.rs"), tests).expect("corpus.rs is written");
}
