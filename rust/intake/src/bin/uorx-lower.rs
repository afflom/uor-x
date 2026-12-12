//! `uorx-lower INTAKE.json OUT.json` or `uorx-lower INTAKE.json --functions OUT.ndjson`: an intake (written by
//! `uorx-intake`) lowered to lane rules.
//!
//! With `--functions`, OUT is the kernel as lines (`Kernel::write_lines`), the form a host stores as a graph of κ
//! objects (app/host/lanes/kernel-store.mjs): one line per function, then one per static, then the root line, which
//! holds the kernel's `entry` and the `entries`, `host` and `coverage` below. Nothing is held as one JSON value.
//!
//! Otherwise OUT holds the package's kernel and rule in canonical JSON (app/host/lanes/value.mjs), with what a host needs to
//! run them and what the lowering reached:
//!
//! * `kernel`: the `Rule::Kernel`; `rule`: `Rule::Rule.start kernel [0]`;
//! * `entries`: per entry point its `name`, `index` (the word a lane's channel-0 cell holds to run it),
//!   `should_panic` (`null` for `main`) and `functions`, the indices of the functions that entry can reach
//!   (`Kernel::reached`; `rust/intake/tests/lanes.mjs` runs each entry with the others emptied);
//! * `host`: what a host needs to answer the package's imports (C10, `lower::imports::describe`);
//! * `coverage`: every register row (rust/REGISTER.md) the lowering reached, `{"lowered": function}` or
//!   `{"blocked": reason}`.

use std::io::Write;
use std::process::exit;

use serde_json::{Value as Json, json};
use uorx_intake::intake::{EntryKind, Intake};
use uorx_intake::lower::{self, Reach};

/// The flag that asks for the kernel as lines.
const FUNCTIONS: &str = "--functions";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (input, output, lines) = match args.as_slice() {
        [input, output] => (input, output, false),
        [input, flag, output] if flag == FUNCTIONS => (input, output, true),
        _ => {
            eprintln!("usage: uorx-lower INTAKE.json OUT.json | uorx-lower INTAKE.json {FUNCTIONS} OUT.ndjson");
            exit(2);
        }
    };
    let intake: Intake = match std::fs::read(input).map_err(|e| e.to_string()).and_then(|b| serde_json::from_slice(&b).map_err(|e| e.to_string())) {
        Ok(i) => i,
        Err(e) => {
            eprintln!("uorx-lower: reading {input}: {e}");
            exit(1);
        }
    };
    let lowered = lower::lower(&intake);
    let entries: Vec<Json> = lowered
        .entries
        .iter()
        .enumerate()
        .map(|(index, e)| {
            let should_panic = match e.kind {
                EntryKind::Test { should_panic } => Json::Bool(should_panic),
                EntryKind::Main => Json::Null,
            };
            let functions = lowered.kernel.reached(index as u128, &lowered.functions);
            json!({ "name": e.name, "index": index, "should_panic": should_panic, "functions": functions })
        })
        .collect();
    let coverage: serde_json::Map<String, Json> = lowered
        .coverage
        .iter()
        .map(|(path, reach)| {
            let how = match reach {
                Reach::Lowered(f) => json!({ "lowered": f }),
                Reach::Blocked(why) => json!({ "blocked": why }),
            };
            (path.clone(), how)
        })
        .collect();
    let host = lower::imports::describe(&intake, &lowered);
    let written = std::fs::File::create(output).map(std::io::BufWriter::new).and_then(|mut w| {
        if lines {
            let root = serde_json::Map::from_iter([
                ("coverage".to_string(), Json::Object(coverage)),
                ("entries".to_string(), Json::Array(entries)),
                ("host".to_string(), host),
            ]);
            lowered.kernel.write_lines(&mut w, &root)?;
            return w.flush();
        }
        // The output's keys in serde_json's order (sorted), the kernel and the rule streamed rather than built as JSON
        // trees: a package such as Boa lowers to hundreds of thousands of blocks.
        w.write_all(br#"{"coverage":"#)?;
        serde_json::to_writer(&mut w, &coverage)?;
        w.write_all(br#","entries":"#)?;
        serde_json::to_writer(&mut w, &entries)?;
        w.write_all(br#","host":"#)?;
        serde_json::to_writer(&mut w, &host)?;
        w.write_all(br#","kernel":"#)?;
        lowered.kernel.write_json(&mut w)?;
        w.write_all(br#","rule":"#)?;
        lowered.rule.write_json(&mut w)?;
        w.write_all(b"}")?;
        w.flush()
    });
    if let Err(e) = written {
        eprintln!("uorx-lower: writing {output}: {e}");
        exit(1);
    }
}
