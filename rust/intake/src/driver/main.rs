//! `uorx-intake`: uor-x's Rust intake, a rustc driver over rustc_public (docs/completeness.md C3).
//!
//! Run as cargo's `RUSTC_WORKSPACE_WRAPPER`: cargo calls it with the real rustc's path and rustc's arguments. For a
//! workspace crate compiled as a test harness (`--test`) or a binary (`--crate-type bin`) for the target (`--target`;
//! cargo compiles a build script for the host, and it is not one of the package's programs) it compiles the crate
//! with rustc's own driver and, after analysis, writes the target's [`uorx_intake::intake::Intake`] as JSON to
//! `$UORX_INTAKE_DIR/<crate>.<test|bin>.intake.json`, then lets the compilation finish so cargo has its artifacts.
//! Every other invocation (libraries, `--print`, `-vV`) runs the real rustc unchanged.
//!
//! Library bodies come from the crates' metadata, so every crate is built with `-Zalways-encode-mir` (and the
//! standard library with `-Zbuild-std`) for every item to have MIR (C4).

#![feature(rustc_private)]

extern crate rustc_abi;
extern crate rustc_driver;
extern crate rustc_hir;
extern crate rustc_session;
extern crate rustc_span;
extern crate rustc_interface;
extern crate rustc_middle;
extern crate rustc_public_bridge;
#[macro_use]
extern crate rustc_public;

mod collect;
mod link;
mod reach;

use std::ops::ControlFlow;
use std::path::PathBuf;
use std::process::{Command, exit};

use rustc_middle::ty::TyCtxt;
use uorx_intake::intake as ix;

/// The environment variable naming the directory intakes are written to.
const OUT_DIR: &str = "UORX_INTAKE_DIR";
/// Set, the driver also writes `std.imports.json`: every foreign item the standard library reaches (C10).
const STD_IMPORTS: &str = "UORX_STD_IMPORTS";

fn main() {
    // argv: this driver, the real rustc, rustc's arguments.
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(rustc) = args.first() else {
        eprintln!("uorx-intake: run as RUSTC_WORKSPACE_WRAPPER (uorx-intake <rustc> <args>...)");
        exit(2);
    };
    let has = |flag: &str| args.iter().any(|a| a == flag);
    let test = has("--test");
    // A binary cargo builds for the target (`--target`): a build script, which cargo compiles for the host when it
    // builds a package for a target, runs at build time and is not one of the package's programs.
    let bin = args.windows(2).any(|w| w[0] == "--crate-type" && w[1] == "bin") && has("--target");
    let query = args.iter().any(|a| a.starts_with("--print") || a == "-vV" || a == "-V" || a == "--version");
    let out = std::env::var_os(OUT_DIR).map(PathBuf::from);
    let (Some(out), false, true) = (out, query, test || bin) else {
        let status = Command::new(rustc).args(&args[1..]).status().expect("the real rustc runs");
        exit(status.code().unwrap_or(1));
    };
    let result = run_with_tcx!(&args, |tcx| intake(tcx, &out, test));
    match result {
        Ok(()) => {}
        Err(rustc_public::CompilerError::Interrupted(message)) => {
            eprintln!("uorx-intake: {message}");
            exit(1);
        }
        Err(_) => exit(1),
    }
}

/// Collect and write the target's intake, then continue the compilation.
fn intake(tcx: TyCtxt<'_>, out: &std::path::Path, test: bool) -> ControlFlow<String, ()> {
    let krate = rustc_public::local_crate().name;
    let checks = ix::RuntimeChecks {
        ub_checks: tcx.sess.ub_checks(),
        contract_checks: tcx.sess.contract_checks(),
        overflow_checks: tcx.sess.overflow_checks(),
    };
    let entries = collect::entries(test);
    let start = if test { None } else { collect::start(tcx) };
    let intake = collect::Collector::new(tcx).collect(krate.clone(), entries, checks, start);
    // The import register's rows: what this target's standard library reaches of the platform (C10).
    if std::env::var_os(STD_IMPORTS).is_some() {
        let rows = reach::std_imports(tcx);
        let path = out.join("std.imports.json");
        let written = std::fs::create_dir_all(out)
            .map_err(|e| e.to_string())
            .and_then(|()| serde_json::to_vec_pretty(&rows).map_err(|e| e.to_string()))
            .and_then(|bytes| std::fs::write(&path, bytes).map_err(|e| e.to_string()));
        if let Err(e) = written {
            return ControlFlow::Break(format!("writing {}: {e}", path.display()));
        }
    }
    let kind = if test { "test" } else { "bin" };
    let path = out.join(format!("{krate}.{kind}.intake.json"));
    let written = std::fs::create_dir_all(out)
        .map_err(|e| e.to_string())
        .and_then(|()| serde_json::to_vec(&intake).map_err(|e| e.to_string()))
        .and_then(|bytes| std::fs::write(&path, bytes).map_err(|e| e.to_string()));
    match written {
        Ok(()) => ControlFlow::Continue(()),
        Err(e) => ControlFlow::Break(format!("writing {}: {e}", path.display())),
    }
}
