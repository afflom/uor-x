//! One test per corpus program of `UORX_JS_CORPUS` (`tests.rs`): its threaded code's outcome against node's, which
//! js/lower/corpus.mjs writes (`<n>.expected.json`, the outcome's UTF-16 code units) beside each program's intake.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::process::Command;

/// The environment variable that names the programs (js/lower/threaded's build reads it too).
const PROGRAMS: &str = "UORX_JS_CORPUS";

fn main() {
    let here = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let js = here.join("../../../../js");
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"));
    println!("cargo:rerun-if-env-changed={PROGRAMS}");
    println!("cargo:rerun-if-changed={}", js.join("corpus").display());

    let corpus = out.join("corpus");
    let names = std::env::var(PROGRAMS).unwrap_or_default();
    let status = Command::new("node")
        .current_dir(&js)
        .arg(js.join("lower/corpus.mjs"))
        .arg(&corpus)
        .args(names.split_whitespace())
        .status()
        .expect("node runs js/lower/corpus.mjs");
    assert!(status.success(), "js/lower/corpus.mjs failed");
    let list: serde_json::Value =
        serde_json::from_slice(&std::fs::read(corpus.join("corpus.json")).expect("corpus.json")).expect("JSON");

    let mut tests = String::new();
    for program in list.as_array().expect("a list of programs") {
        let name = program["name"].as_str().expect("a name");
        let module = module_name(name);
        let expected = std::fs::read_to_string(corpus.join(program["expected"].as_str().expect("a file")))
            .expect("node's outcome");
        writeln!(
            tests,
            "#[test]\nfn {module}() {{\n    check({name:?}, programs::{module}::INTAKE, programs::{module}::threaded, &{expected});\n}}\n"
        )
        .expect("a String takes any write");
    }
    std::fs::write(out.join("tests.rs"), tests).expect("tests.rs is written");
}

/// A program's module name in js/lower/threaded: its path, each character neither a letter nor a digit an underscore.
fn module_name(name: &str) -> String {
    name.chars().map(|c| if c.is_alphanumeric() { c.to_ascii_lowercase() } else { '_' }).collect()
}
