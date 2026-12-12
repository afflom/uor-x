//! Threaded code for the corpus (docs/js-lowering.md step 3). js/lower/corpus.mjs writes each corpus program's C6
//! intake (as js/lower's own corpus tests take it); each is built and compiled here by Boa's ByteCompiler
//! (`uorx_js_lower::compile::plan`, natively), and `threaded.rs` gets a module per program: one function per code
//! block, a loop over a `match` on the frame's program counter with one arm per instruction, each arm calling that
//! instruction's opcode handler (`boa_engine::vm::threaded::handlers`) with its address as a constant, and
//! `threaded()`, the blocks keyed by their bytecode. `tests.rs` gets a `#[test]` per program.
//!
//! `UORX_JS_CORPUS` limits the programs, as js/lower's build.rs reads it.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::process::Command;

use uorx_js_lower::compile::plan;
use uorx_js_lower::host::Request;
use uorx_js_lower::intake::Intake;

/// The environment variable that names the programs.
const PROGRAMS: &str = "UORX_JS_CORPUS";

fn main() {
    let here = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let lower = here.parent().expect("js/lower/threaded is in js/lower").to_path_buf();
    let js = lower.parent().expect("js/lower is in js/").to_path_buf();
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"));
    for input in ["corpus", "frontend", "harness", "prelude", "lower/corpus.mjs"] {
        println!("cargo:rerun-if-changed={}", js.join(input).display());
    }
    println!("cargo:rerun-if-env-changed={PROGRAMS}");

    let corpus = out.join("corpus");
    let names = std::env::var(PROGRAMS).unwrap_or_default();
    let status = Command::new("node")
        .current_dir(&js)
        .arg(lower.join("corpus.mjs"))
        .arg(&corpus)
        .args(names.split_whitespace())
        .status()
        .expect("node runs js/lower/corpus.mjs");
    assert!(status.success(), "js/lower/corpus.mjs failed");
    let list: serde_json::Value =
        serde_json::from_slice(&std::fs::read(corpus.join("corpus.json")).expect("corpus.json")).expect("JSON");

    let mut code = String::from("pub mod programs {\n");
    let mut tests = String::new();
    for program in list.as_array().expect("a list of programs") {
        let name = program["name"].as_str().expect("a name");
        let module = module_name(name);
        let intake_path = corpus.join(program["intake"].as_str().expect("a file"));
        let text = std::fs::read_to_string(&intake_path).expect("an intake");
        let intake = Intake::parse(&text).expect("an intake");
        let blocks = match plan(&intake, Request::default()) {
            Ok(blocks) => blocks,
            Err(failure) => panic!("{name}: {failure}"),
        };
        writeln!(code, "/// `{name}`.\npub mod {module} {{").expect("a String takes any write");
        writeln!(
            code,
            "    use boa_engine::Context;\n    use boa_engine::vm::threaded::{{Next, Threaded, handlers, pc}};"
        )
        .expect("a String takes any write");
        writeln!(
            code,
            "    /// The program's C6 intake.\n    pub const INTAKE: &str = include_str!({:?});",
            intake_path.display().to_string()
        )
        .expect("a String takes any write");
        for (index, block) in blocks.iter().enumerate() {
            writeln!(
                code,
                "    /// Code block {index} ({:?}).\n    fn block_{index}(context: &mut Context) {{",
                block.name
            )
            .expect("a String takes any write");
            writeln!(code, "        loop {{\n            let next = match pc(context) {{")
                .expect("a String takes any write");
            for instruction in &block.instructions {
                writeln!(
                    code,
                    "                {pc} => {{ Threaded::count(context); handlers::{opcode}(context, {pc}) }}",
                    pc = instruction.pc,
                    opcode = instruction.opcode,
                )
                .expect("a String takes any write");
            }
            writeln!(code, "                _ => return,\n            }};\n            if next == Next::Leave {{\n                return;\n            }}\n        }}\n    }}")
                .expect("a String takes any write");
        }
        writeln!(code, "    /// The program's code blocks, keyed by their bytecode.\n    pub fn threaded() -> Threaded {{\n        let mut threaded = Threaded::new();")
            .expect("a String takes any write");
        for (index, block) in blocks.iter().enumerate() {
            writeln!(code, "        threaded.insert(&{:?}, block_{index});", block.bytecode)
                .expect("a String takes any write");
        }
        writeln!(code, "        threaded\n    }}\n}}").expect("a String takes any write");
        writeln!(
            tests,
            "#[test]\nfn {module}() {{\n    check({name:?}, programs::{module}::INTAKE, programs::{module}::threaded);\n}}\n"
        )
        .expect("a String takes any write");
    }
    code.push_str("}\n");
    std::fs::write(out.join("threaded.rs"), code).expect("threaded.rs is written");
    std::fs::write(out.join("tests.rs"), tests).expect("tests.rs is written");
}

/// A module's name: the program's path, each character that is neither a letter nor a digit an underscore.
fn module_name(name: &str) -> String {
    name.chars().map(|c| if c.is_alphanumeric() { c.to_ascii_lowercase() } else { '_' }).collect()
}
