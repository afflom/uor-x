//! The intake and its lowering on the committed test packages (docs/completeness.md C3, C1).
//!
//! For each package: cargo builds its tests with `uorx-intake` as the workspace wrapper, the standard library built
//! with them (`-Zbuild-std` for the host's target) and every crate with `-Zalways-encode-mir`, so every library
//! function a test reaches has MIR (C4); and runs them with libtest's JSON output for the outcome cargo gives; the intake is
//! lowered, and
//!
//! * every register row a lowered construct reached must be lowered in the register (`rust/frontend/src/register.rs`)
//!   by the function that lowered it, and every reached instance must have had MIR (the build fails otherwise);
//! * the lowered package runs at width 1 on the lanes' reference runner (`tests/lanes.mjs`, over
//!   `app/host/lanes/reference.mjs`, or the directory `UORX_LANES_HOST` names), and each entry point's outcome must
//!   be the one `cargo test` gives. When no runner is present the run is skipped and says so.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::Value as Json;
use uorx_intake::intake::{EntryKind, Intake};
use uorx_intake::lower::{self, Reach};
use uorx_intake::rule::ToJson;
use uorx_mir::register::{self, Status};

/// The repository's `rust` directory.
fn rust_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().expect("rust/intake is in rust/").to_path_buf()
}

/// A test package: its workspace directory and the cargo package to test.
struct Package {
    name: &'static str,
    dir: PathBuf,
    package: Option<&'static str>,
}

/// What cargo gives for one package: the intakes its test targets wrote, and libtest's outcome per test.
struct Built {
    intakes: Vec<Intake>,
    /// `<crate>::<test path>` to libtest's event (`ok`, `failed`).
    outcomes: BTreeMap<String, String>,
}

/// The host's target tuple, as rustc prints it: `-Zbuild-std` needs an explicit target.
fn host_tuple() -> String {
    let rustc = std::env::var("RUSTC").unwrap_or_else(|_| "rustc".into());
    let out = Command::new(rustc).args(["--print", "host-tuple"]).output().expect("rustc runs");
    assert!(out.status.success(), "rustc --print host-tuple: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).expect("a UTF-8 tuple").trim().to_string()
}

fn build(p: &Package) -> Built {
    let work = Path::new(env!("CARGO_TARGET_TMPDIR")).join(p.name);
    let _ = std::fs::remove_dir_all(&work);
    let intakes_dir = work.join("intake");
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
    let mut cmd = Command::new(&cargo);
    cmd.current_dir(&p.dir)
        .args(["test", "--no-run", "--message-format", "json", "-Zbuild-std", "--target"])
        .arg(host_tuple())
        .arg("--target-dir")
        .arg(work.join("target"))
        .env("RUSTFLAGS", "-Zalways-encode-mir")
        .env("RUSTC_BOOTSTRAP", "1")
        .env("UORX_INTAKE_DIR", &intakes_dir)
        .env("RUSTC_WORKSPACE_WRAPPER", env!("CARGO_BIN_EXE_uorx-intake"));
    if let Some(pkg) = p.package {
        cmd.args(["-p", pkg]);
    }
    let out = cmd.output().expect("cargo runs");
    assert!(out.status.success(), "cargo test --no-run of {}: {}", p.name, String::from_utf8_lossy(&out.stderr));

    // The test executables, from cargo's own JSON messages.
    let mut outcomes = BTreeMap::new();
    for line in out.stdout.split(|b| *b == b'\n').filter(|l| !l.is_empty()) {
        let message: Json = serde_json::from_slice(line).expect("cargo's JSON messages");
        let (Some(exe), Some(true)) = (message["executable"].as_str(), message["profile"]["test"].as_bool()) else {
            continue;
        };
        let krate = message["target"]["name"].as_str().expect("a target name").replace('-', "_");
        let run = Command::new(exe)
            .args(["--format", "json", "-Z", "unstable-options", "--test-threads", "1"])
            .env("RUSTC_BOOTSTRAP", "1")
            .output()
            .expect("the test executable runs");
        for event in run.stdout.split(|b| *b == b'\n').filter(|l| !l.is_empty()) {
            let event: Json = serde_json::from_slice(event).expect("libtest's JSON events");
            if event["type"] == "test" && (event["event"] == "ok" || event["event"] == "failed") {
                let name = event["name"].as_str().expect("a test name");
                outcomes.insert(format!("{krate}::{name}"), event["event"].as_str().unwrap_or_default().to_string());
            }
        }
    }

    let mut intakes = Vec::new();
    for entry in std::fs::read_dir(&intakes_dir).expect("the intake directory") {
        let bytes = std::fs::read(entry.expect("an intake").path()).expect("an intake file");
        let intake: Intake = serde_json::from_slice(&bytes).expect("an intake parses");
        if !intake.entries.is_empty() {
            intakes.push(intake);
        }
    }
    Built { intakes, outcomes }
}

/// Every reached register row is lowered in the register by the function that lowered it; every reached
/// instance had MIR. Returns the failures.
fn coverage_failures(coverage: &BTreeMap<String, Reach>) -> Vec<String> {
    let rows: BTreeMap<&str, Status> = register::rows().into_iter().map(|r| (r.path, r.status)).collect();
    let mut failures = Vec::new();
    for (path, reach) in coverage {
        match (reach, rows.get(path.as_str())) {
            (Reach::Blocked(why), _) => failures.push(format!("{path}: blocked: {why}")),
            (Reach::Lowered(f), Some(Status::Lowered(g))) if f == g => {}
            (Reach::Lowered(f), Some(status)) => {
                failures.push(format!("{path}: lowered by {f}, but the register says {status:?}"))
            }
            (Reach::Lowered(_), None) => failures.push(format!("{path}: not a register row")),
        }
    }
    failures
}

/// The lanes' reference runner directory, if one is present.
fn runner() -> Option<PathBuf> {
    let dir = std::env::var_os("UORX_LANES_HOST")
        .map(PathBuf::from)
        .unwrap_or_else(|| rust_dir().parent().expect("the repository").join("app/host/lanes"));
    dir.join("reference.mjs").exists().then_some(dir)
}

fn check(p: Package) {
    let built = build(&p);
    assert!(!built.intakes.is_empty(), "{}: no test target wrote an intake", p.name);
    for intake in &built.intakes {
        let lowered = lower::lower(intake);
        let failures = coverage_failures(&lowered.coverage);
        assert!(failures.is_empty(), "{} ({}): constructs not lowered:\n{}", p.name, intake.krate, failures.join("\n"));

        let Some(host) = runner() else {
            eprintln!("{}: no lanes reference runner (app/host/lanes/reference.mjs); the width-1 run is skipped", p.name);
            continue;
        };
        let work = Path::new(env!("CARGO_TARGET_TMPDIR")).join(p.name);
        let path = work.join(format!("{}.lowered.json", intake.krate));
        let entries: Vec<Json> = lowered
            .entries
            .iter()
            .enumerate()
            .map(|(index, e)| {
                let should_panic = matches!(e.kind, EntryKind::Test { should_panic: true });
                serde_json::json!({ "name": e.name, "index": index, "should_panic": should_panic })
            })
            .collect();
        let doc = serde_json::json!({ "kernel": lowered.kernel.to_json(), "entries": entries });
        std::fs::write(&path, serde_json::to_vec(&doc).expect("JSON")).expect("the lowered package is written");
        let run = Command::new("node")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/lanes.mjs"))
            .arg(&path)
            .arg(&host)
            .output()
            .expect("node runs");
        assert!(run.status.success(), "{}: the width-1 run failed: {}", p.name, String::from_utf8_lossy(&run.stderr));
        let result: Json = serde_json::from_slice(&run.stdout).expect("the runner's JSON");
        let mut mismatches = Vec::new();
        for e in result["entries"].as_array().expect("entries") {
            let name = e["name"].as_str().expect("a name");
            let outcome = e["outcome"].as_str().expect("an outcome");
            let should_panic = e["should_panic"].as_bool().expect("should_panic");
            let passes = outcome != "faulted" && (outcome == "raised") == should_panic;
            let cargo = built.outcomes.get(name).map(String::as_str);
            let cargo_passes = cargo == Some("ok");
            if passes != cargo_passes {
                mismatches.push(format!("{name}: lanes {outcome} {} (should_panic {should_panic}), cargo {cargo:?}", e["detail"]));
            }
        }
        assert!(mismatches.is_empty(), "{}: outcomes differ from cargo test:\n{}", p.name, mismatches.join("\n"));
        eprintln!("{}: {} entry points give cargo test's outcome at width 1", p.name, lowered.entries.len());
    }
}

#[test]
fn shapes() {
    check(Package { name: "shapes", dir: rust_dir().join("examples/shapes"), package: Some("app") });
}

#[test]
fn accept() {
    check(Package { name: "accept", dir: rust_dir().join("fixtures/inputs/accept"), package: None });
}


#[test]
fn cases() {
    check(Package { name: "cases", dir: Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/cases"), package: None });
}
