//! `uorx-imports STD_IMPORTS.json TARGET`: the import register (docs/completeness.md C10) as Markdown, from the rows
//! `uorx-intake` writes as `std.imports.json` (with `UORX_STD_IMPORTS` set) for the target `TARGET`.

use std::process::exit;

use uorx_intake::imports::{self, Reached};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [input, target] = args.as_slice() else {
        eprintln!("usage: uorx-imports STD_IMPORTS.json TARGET");
        exit(2);
    };
    let rows: Vec<Reached> = match std::fs::read(input)
        .map_err(|e| e.to_string())
        .and_then(|b| serde_json::from_slice(&b).map_err(|e| e.to_string()))
    {
        Ok(rows) => rows,
        Err(e) => {
            eprintln!("uorx-imports: reading {input}: {e}");
            exit(1);
        }
    };
    print!("{}", imports::markdown(target, &rows));
}
