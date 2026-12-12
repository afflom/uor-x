//! Every corpus program's built AST compiled by Boa's `ByteCompiler` (uorx_js_lower::compile): the plans of two
//! compiles in fresh realms agree (the compiler is deterministic, which the agreement guard relies on), and the
//! opcodes each program's code blocks use are written to `opcodes.json` in the test's temporary directory (the
//! operations a kernel of threaded code calls in place of the interpreter's whole dispatch table).

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use uorx_js_lower::compile::plan;
use uorx_js_lower::host::Request;
use uorx_js_lower::intake::Intake;

#[test]
fn every_program_compiles_alike_twice() {
    let corpus = PathBuf::from(env!("OUT_DIR")).join("corpus");
    let list: serde_json::Value =
        serde_json::from_slice(&std::fs::read(corpus.join("corpus.json")).expect("corpus.json")).expect("JSON");
    let mut opcodes: BTreeMap<String, BTreeSet<&'static str>> = BTreeMap::new();
    let (mut blocks, mut instructions) = (0, 0);
    for program in list.as_array().expect("a list") {
        let name = program["name"].as_str().expect("a name");
        let text = std::fs::read_to_string(corpus.join(program["intake"].as_str().expect("a file"))).expect("intake");
        let intake = Intake::parse(&text).expect("an intake");
        let first = plan(&intake, Request::default()).unwrap_or_else(|f| panic!("{name}: {f}"));
        let second = plan(&intake, Request::default()).unwrap_or_else(|f| panic!("{name}: {f}"));
        assert!(first == second, "{name}: two compiles of one tree differ");
        blocks += first.len();
        instructions += first.iter().map(|b| b.instructions.len()).sum::<usize>();
        opcodes.insert(name.to_owned(), first.iter().flat_map(|b| b.instructions.iter().map(|i| i.opcode)).collect());
    }
    let all: BTreeSet<_> = opcodes.values().flatten().collect();
    let most = opcodes.values().map(BTreeSet::len).max().unwrap_or_default();
    eprintln!(
        "{} programs: {blocks} code blocks, {instructions} instructions; {} opcodes in all, at most {most} in one",
        opcodes.len(),
        all.len()
    );
    let out = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("opcodes.json");
    std::fs::write(out, serde_json::to_string_pretty(&opcodes).expect("JSON")).expect("opcodes.json");
}
