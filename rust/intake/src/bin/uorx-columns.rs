//! `uorx-columns INTAKE.json [OUT.json]`: the column plan of every type an intake (written by `uorx-intake`) lays
//! out (docs/completeness.md C11, `uorx_intake::columns`), checked against rustc's layouts.
//!
//! The plan is written to OUT, or printed; its JSON is `{schema: "uor-x/columns/1", krate, target, endian, types:
//! {type: {size, align, form, columns: {name: {type, count, from}}}}}`. The check (every data byte of every type
//! covered exactly once under every variant selection) is reported on stderr, and a failure exits 1 with no plan
//! written.

use std::process::exit;

use uorx_intake::columns::Plans;
use uorx_intake::intake::Intake;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (input, output) = match args.as_slice() {
        [input] => (input, None),
        [input, output] => (input, Some(output)),
        _ => {
            eprintln!("usage: uorx-columns INTAKE.json [OUT.json]");
            exit(2);
        }
    };
    let read = std::fs::read(input).map_err(|e| e.to_string());
    let intake: Intake = match read.and_then(|b| serde_json::from_slice(&b).map_err(|e| e.to_string())) {
        Ok(i) => i,
        Err(e) => {
            eprintln!("uorx-columns: reading {input}: {e}");
            exit(1);
        }
    };
    let plans = Plans::new(&intake);
    match plans.check() {
        Ok(tally) => eprintln!("uorx-columns: {}: {tally}", intake.krate),
        Err(errors) => {
            eprintln!(
                "uorx-columns: {}: the plan does not cover rustc's layouts:\n{}",
                intake.krate,
                errors.join("\n")
            );
            exit(1);
        }
    }
    let json = plans.json() + "\n";
    match output {
        Some(out) => {
            if let Err(e) = std::fs::write(out, json) {
                eprintln!("uorx-columns: writing {out}: {e}");
                exit(1);
            }
        }
        None => print!("{json}"),
    }
}
