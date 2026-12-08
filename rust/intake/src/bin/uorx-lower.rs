//! `uorx-lower INTAKE.json OUT.json`: an intake (written by `uorx-intake`) lowered to lane rules.
//!
//! OUT holds the package's kernel and rule in canonical JSON (app/host/lanes/value.mjs), with what a host needs to
//! run them and what the lowering reached:
//!
//! * `kernel`: the `Rule::Kernel`; `rule`: `Rule::Rule.start kernel [0]`;
//! * `entries`: per entry point its `name`, `index` (the word a lane's channel-0 cell holds to run it) and
//!   `should_panic` (`null` for `main`);
//! * `coverage`: every register row (rust/REGISTER.md) the lowering reached, `{"lowered": function}` or
//!   `{"blocked": reason}`.

use std::process::exit;

use serde_json::{Value as Json, json};
use uorx_intake::intake::{EntryKind, Intake};
use uorx_intake::lower::{self, Reach};
use uorx_intake::rule::ToJson;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [input, output] = args.as_slice() else {
        eprintln!("usage: uorx-lower INTAKE.json OUT.json");
        exit(2);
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
            json!({ "name": e.name, "index": index, "should_panic": should_panic })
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
    let out = json!({
        "kernel": lowered.kernel.to_json(),
        "rule": lowered.rule.to_json(),
        "entries": entries,
        "coverage": coverage,
    });
    if let Err(e) = std::fs::write(output, serde_json::to_vec(&out).expect("JSON serialises")) {
        eprintln!("uorx-lower: writing {output}: {e}");
        exit(1);
    }
}
