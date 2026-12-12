//! The intake and its lowering on the committed test packages (docs/completeness.md C3, C1, C10).
//!
//! For each package: cargo builds its tests (or its binary) for [`TARGET`] with `uorx-intake` as the workspace
//! wrapper, the standard library built with them (`-Zbuild-std`) and every crate with `-Zalways-encode-mir`, so every
//! library function a test reaches has MIR (C4); and runs them under node's WASI with the width-1 run's request
//! (`tests/wasi.mjs`), for the outcome cargo gives and what they write to stdout (libtest's JSON events, or the
//! binary's run); the intake is lowered, and
//!
//! * every type the intake lays out has a column plan (`uorx_intake::columns`, C11) that covers rustc's layout of it
//!   byte for byte, written beside the package's build as `<crate>.columns.json`, and its κ is the one committed in
//!   `tests/plans/<crate>.columns.kappa`;
//! * every register row a lowered construct reached must be lowered in the register (`rust/frontend/src/register.rs`)
//!   by the function that lowered it, and every reached instance must have had MIR (the build fails otherwise); the
//!   rows reached, and how, are written beside the package's build as `<crate>.coverage.json`;
//! * the lowered package (`uorx-lower --functions`) is stored as a graph of κ objects and runs from its stored root at
//!   width 1 (`tests/lanes.mjs`: the lanes' reference runner by default, or the executor on what
//!   `UORX_LANES_BACKEND` names; over `app/host/lanes/kernel-store.mjs` and the host's imports
//!   `app/host/lanes/imports.mjs`, in `app/host/lanes` or the directory `UORX_LANES_HOST` names), and each entry
//!   point's outcome must be the one cargo gives, and its stdout the bytes cargo's run writes (the run, with each
//!   entry's time and functions reached, is written beside the build as `<crate>.lanes.json`). When no runner is
//!   present the run is skipped and says so.
//!
//! `imports_register` checks the import register (`rust/intake/IMPORTS.md`) against what the toolchain's `std`
//! reaches on [`TARGET`] (C10).

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::Value as Json;
use uorx_intake::columns::{ColumnType, Decimal, Form, Leaf, Plans, TagEncoding};
use uorx_intake::imports::{self, Reached};
use uorx_intake::intake::Intake;
use uorx_intake::lower::{self, Reach};
use uorx_mir::register::{self, Status};

/// The repository's `rust` directory.
fn rust_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().expect("rust/intake is in rust/").to_path_buf()
}

/// The target every package is compiled for: the plan's portable baseline (docs/plan.md, "wasm is the portable
/// baseline": `v128` under the deterministic profile), so `cfg(target_arch)` picks each crate's portable or simd128
/// path, never an x86 one. WASI preview 1 gives std its system calls as imports.
const TARGET: &str = "wasm32-wasip1";

/// The target's features and panic strategy: `+simd128` (the baseline's vectors), panics that unwind
/// (`+exception-handling`), as they do on the lanes and as libtest catches them, and `+tail-call`, which wasm needs
/// for Rust's explicit tail calls (`become`) as the lanes have them.
const RUSTFLAGS: &str = "-Zalways-encode-mir -Cpanic=unwind -Ctarget-feature=+simd128,+exception-handling,+tail-call";

/// The local time zone cargo's runs are given (POSIX `TZ`: UTC, no offset), the one the width-1 run's request gives:
/// the host's own runs (libtest's `should_panic` tests, which libtest does not run on wasm) read it.
const LOCAL_ZONE: &str = "UTC0";

/// libtest's options for one test at a time with JSON events.
const LIBTEST: [&str; 6] = ["--format", "json", "-Z", "unstable-options", "--test-threads", "1"];

/// A test package: its workspace directory and the cargo package to test.
struct Package {
    name: &'static str,
    dir: PathBuf,
    package: Option<&'static str>,
}

/// What cargo's run of an entry point gave: libtest's event (`ok`, `failed`) or the binary's exit status, and the
/// bytes it wrote to stdout.
#[derive(Default)]
struct Run {
    outcome: String,
    stdout: Vec<u8>,
}

/// What cargo gives for one package: the intakes its targets wrote (each with its file), and the run of each entry point (by
/// `<crate>::<test path>`, or `<crate>::main`).
struct Built {
    intakes: Vec<(PathBuf, Intake)>,
    runs: BTreeMap<String, Run>,
    work: PathBuf,
}

/// What a test or a binary is built as.
enum Target<'a> {
    /// The package's tests, each run by libtest.
    Tests,
    /// The package's binary, run with these arguments.
    Binary(&'a [&'a str]),
}

/// Build the package's targets through the intake (with `UORX_STD_IMPORTS` set when `std_imports`), and run them.
fn build(p: &Package, target: &Target, std_imports: bool) -> Built {
    let work = Path::new(env!("CARGO_TARGET_TMPDIR")).join(p.name);
    let _ = std::fs::remove_dir_all(&work);
    let intakes_dir = work.join("intake");
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
    let mut cmd = Command::new(&cargo);
    let verb: &[&str] = match target {
        Target::Tests => &["test", "--no-run"],
        Target::Binary(_) => &["build"],
    };
    cmd.current_dir(&p.dir)
        .args(verb)
        .args(["--message-format", "json", "-Zbuild-std=std,panic_unwind", "--target", TARGET])
        .arg("--target-dir")
        .arg(work.join("target"))
        .env("RUSTFLAGS", RUSTFLAGS)
        .env("RUSTC_BOOTSTRAP", "1")
        .env("UORX_INTAKE_DIR", &intakes_dir)
        .env("RUSTC_WORKSPACE_WRAPPER", env!("CARGO_BIN_EXE_uorx-intake"));
    if std_imports {
        cmd.env("UORX_STD_IMPORTS", "1");
    }
    if let Some(pkg) = p.package {
        cmd.args(["-p", pkg]);
    }
    let out = cmd.output().expect("cargo runs");
    assert!(out.status.success(), "cargo {} of {}: {}", verb.join(" "), p.name, String::from_utf8_lossy(&out.stderr));

    // The executables, from cargo's own JSON messages, run under node's WASI with the width-1 run's request.
    let mut runs = BTreeMap::new();
    let host = runner();
    for line in out.stdout.split(|b| *b == b'\n').filter(|l| !l.is_empty()) {
        let message: Json = serde_json::from_slice(line).expect("cargo's JSON messages");
        let Some(exe) = message["executable"].as_str() else { continue };
        let Some(host) = &host else { continue };
        let krate = message["target"]["name"].as_str().expect("a target name").replace('-', "_");
        match (target, message["profile"]["test"].as_bool()) {
            (Target::Tests, Some(true)) => {
                // libtest's own options need its unstable features (`RUSTC_BOOTSTRAP`): the harness's, not the tests'.
                let mut given = request(&[&krate]);
                given["env"] = serde_json::json!(["RUSTC_BOOTSTRAP=1"]);
                let run = wasi(&work, host, exe, &given, &LIBTEST);
                runs.extend(test_events(&run.stdout, &krate));
            }
            (Target::Binary(args), Some(false)) => {
                let mut argv = vec![krate.as_str()];
                argv.extend_from_slice(args);
                let run = wasi(&work, host, exe, &request(&argv), &[]);
                let status = run.status.code().map_or_else(|| "signalled".into(), |c| c.to_string());
                runs.insert(format!("{krate}::main"), Run { outcome: status, stdout: run.stdout });
            }
            _ => {}
        }
    }
    if runs.values().any(|r| r.outcome == IGNORED) {
        host_should_panic(p, &work, &mut runs);
    }

    let mut intakes = Vec::new();
    for entry in std::fs::read_dir(&intakes_dir).expect("the intake directory") {
        let path = entry.expect("an intake").path();
        if !path.to_string_lossy().ends_with(".intake.json") {
            continue;
        }
        let bytes = std::fs::read(&path).expect("an intake file");
        let intake: Intake = serde_json::from_slice(&bytes).expect("an intake parses");
        if !intake.entries.is_empty() {
            intakes.push((path, intake));
        }
    }
    Built { intakes, runs, work }
}

/// libtest's event for a test it does not run: one marked `#[ignore]`, and on wasm every `#[should_panic]` test
/// (libtest runs those only where it can catch a panic in a process of their own).
const IGNORED: &str = "ignored";

/// Run a wasm32-wasip1 module under node's WASI (`tests/wasi.mjs`) with `request` and libtest's `extra` arguments.
fn wasi(work: &Path, host: &Path, module: &str, request: &Json, extra: &[&str]) -> std::process::Output {
    let path = work.join("oracle.request.json");
    std::fs::write(&path, serde_json::to_vec(request).expect("JSON")).expect("the request is written");
    Command::new("node")
        .arg("--no-warnings")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/wasi.mjs"))
        .arg(module)
        .arg(&path)
        .arg(host)
        .args(extra)
        .output()
        .expect("node runs")
}

/// The `#[should_panic]` tests libtest does not run on wasm, run by cargo test on the host: the same tests, with the
/// outcome a panic gives (the same on every target: the test panics or it does not).
fn host_should_panic(p: &Package, work: &Path, runs: &mut BTreeMap<String, Run>) {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
    let mut cmd = Command::new(&cargo);
    cmd.current_dir(&p.dir).args(["test", "--no-run", "--message-format", "json", "--target-dir"]).arg(work.join("host"));
    if let Some(pkg) = p.package {
        cmd.args(["-p", pkg]);
    }
    let out = cmd.output().expect("cargo runs");
    assert!(out.status.success(), "cargo test --no-run of {} on the host: {}", p.name, String::from_utf8_lossy(&out.stderr));
    for line in out.stdout.split(|b| *b == b'\n').filter(|l| !l.is_empty()) {
        let message: Json = serde_json::from_slice(line).expect("cargo's JSON messages");
        let (Some(exe), Some(true)) = (message["executable"].as_str(), message["profile"]["test"].as_bool()) else {
            continue;
        };
        let krate = message["target"]["name"].as_str().expect("a target name").replace('-', "_");
        let run = Command::new(exe)
            .args(LIBTEST)
            .env("RUSTC_BOOTSTRAP", "1")
            .env("TZ", LOCAL_ZONE)
            .output()
            .expect("the test executable runs");
        for (name, host_run) in test_events(&run.stdout, &krate) {
            if runs.get(&name).is_some_and(|r| r.outcome == IGNORED) && host_run.outcome != IGNORED {
                runs.insert(name, host_run);
            }
        }
    }
}

/// libtest's JSON events: each test's event, and the bytes it wrote to stdout itself (a line that is not an event is
/// the running test's output).
fn test_events(stdout: &[u8], krate: &str) -> BTreeMap<String, Run> {
    let mut runs: BTreeMap<String, Run> = BTreeMap::new();
    let mut current: Option<String> = None;
    for line in stdout.split_inclusive(|b| *b == b'\n') {
        let event: Option<Json> = serde_json::from_slice(line).ok().filter(|e: &Json| e["type"] == "test");
        let Some(event) = event else {
            if let Some(name) = &current {
                runs.entry(name.clone()).or_default().stdout.extend_from_slice(line);
            }
            continue;
        };
        let name = format!("{krate}::{}", event["name"].as_str().expect("a test name"));
        match event["event"].as_str() {
            Some("started") => current = Some(name),
            Some(outcome @ ("ok" | "failed" | IGNORED)) => {
                runs.entry(name).or_default().outcome = outcome.to_string();
                current = None;
            }
            _ => {}
        }
    }
    runs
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

/// Every type of each intake has a column plan that covers rustc's layout of it exactly once under every variant
/// selection; the plan is written beside the build, and its κ is the committed one (the plan names its target, so a
/// plan for another target has another κ).
fn plans(p: &Package, built: &Built) {
    for (path, intake) in &built.intakes {
        let plans = Plans::new(intake);
        let tally =
            plans.check().unwrap_or_else(|e| panic!("{} ({}): column plans:\n{}", p.name, intake.krate, e.join("\n")));
        eprintln!("{} ({}): columns: {tally}", p.name, intake.krate);
        let written = built.work.join(format!("{}.columns.json", intake.krate));
        std::fs::write(&written, plans.json() + "\n").expect("the plan is written");
        let committed =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/plans").join(format!("{}.columns.kappa", intake.krate));
        let write = format!("uorx-columns {} --kappa {}", path.display(), committed.display());
        let kept = std::fs::read_to_string(&committed)
            .unwrap_or_else(|e| panic!("{}: {e}; the plan is {}; write its κ with {write}", committed.display(), written.display()));
        let kappa = plans.kappa();
        assert!(
            kept.trim_end() == kappa,
            "{} holds {}, but the plan ({}) is {kappa}; write its κ with {write}",
            committed.display(),
            kept.trim_end(),
            written.display()
        );
    }
}

/// The request every width-1 run is given (C10): the program's arguments, a clock, the local time zone and a seed. A
/// test's output must not depend on the clock or the seed, so any fixed values are as good as others; the time zone
/// is UTC, as the host's runs are given it ([`LOCAL_ZONE`]). Cargo's runs under node's WASI are given the same
/// request (`tests/wasi.mjs`).
fn request(args: &[&str]) -> Json {
    serde_json::json!({
        "args": args,
        "env": [],
        "clock": { "realtime": "0", "monotonic": "0" },
        "utc_offset": 0,
        "seed": "",
    })
}

/// Lower each intake and run it at width 1 with `request`; each entry point's result from `tests/lanes.mjs`.
fn run_lowered(p: &Package, built: &Built, request: &Json) -> Option<Vec<(Json, usize)>> {
    let Some(host) = runner() else {
        eprintln!("{}: no lanes reference runner (app/host/lanes/reference.mjs); the width-1 run is skipped", p.name);
        return None;
    };
    let mut results = Vec::new();
    for (intake_path, intake) in &built.intakes {
        let lowered = lower::lower(intake);
        let work = Path::new(env!("CARGO_TARGET_TMPDIR")).join(p.name);
        let reached: BTreeMap<&str, String> = lowered
            .coverage
            .iter()
            .map(|(path, reach)| {
                let how = match reach {
                    Reach::Lowered(f) => format!("lowered {f}"),
                    Reach::Blocked(why) => format!("blocked {why}"),
                };
                (path.as_str(), how)
            })
            .collect();
        let coverage = work.join(format!("{}.coverage.json", intake.krate));
        std::fs::write(&coverage, serde_json::to_vec_pretty(&reached).expect("JSON")).expect("the coverage is written");
        let failures = coverage_failures(&lowered.coverage);
        assert!(failures.is_empty(), "{} ({}): constructs not lowered:\n{}", p.name, intake.krate, failures.join("\n"));
        // The kernel as uorx-lower writes it for a host to store (`--functions`): its functions, statics and root as
        // lines, which tests/lanes.mjs stores as a graph of κ objects and runs from the stored root.
        let path = built.work.join(format!("{}.lowered.ndjson", intake.krate));
        let lowering = Command::new(env!("CARGO_BIN_EXE_uorx-lower"))
            .arg(intake_path)
            .arg("--functions")
            .arg(&path)
            .output()
            .expect("uorx-lower runs");
        assert!(lowering.status.success(), "{}: uorx-lower: {}", p.name, String::from_utf8_lossy(&lowering.stderr));
        let store = built.work.join(format!("{}.store", intake.krate));
        let request_path = built.work.join(format!("{}.request.json", intake.krate));
        std::fs::write(&request_path, serde_json::to_vec(request).expect("JSON")).expect("the request is written");
        let run = Command::new("node")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/lanes.mjs"))
            .arg(&path)
            .arg(&store)
            .arg(&host)
            .arg(&request_path)
            .output()
            .expect("node runs");
        assert!(run.status.success(), "{}: the width-1 run failed: {}", p.name, String::from_utf8_lossy(&run.stderr));
        let result: Json = serde_json::from_slice(&run.stdout).expect("the runner's JSON");
        // Each entry's outcome, time and functions reached, beside the package's build.
        std::fs::write(built.work.join(format!("{}.lanes.json", intake.krate)), &run.stdout).expect("the run is written");
        let count = lowered.entries.len();
        for e in result["entries"].as_array().expect("entries") {
            results.push((e.clone(), count));
        }
    }
    Some(results)
}

/// The bytes an entry point wrote to stdout in the width-1 run.
fn stdout_of(e: &Json) -> Vec<u8> {
    serde_json::from_value(e["stdout"].clone()).expect("stdout bytes")
}

fn check(p: Package) {
    let built = build(&p, &Target::Tests, false);
    assert!(!built.intakes.is_empty(), "{}: no test target wrote an intake", p.name);
    plans(&p, &built);
    let Some(results) = run_lowered(&p, &built, &request(&[])) else { return };
    let mut mismatches = Vec::new();
    for (e, _) in &results {
        let name = e["name"].as_str().expect("a name");
        let outcome = e["outcome"].as_str().expect("an outcome");
        let should_panic = e["should_panic"].as_bool().expect("should_panic");
        let passes = outcome != "faulted" && (outcome == "raised") == should_panic;
        let cargo = built.runs.get(name);
        let cargo_passes = cargo.is_some_and(|r| r.outcome == "ok");
        if passes != cargo_passes {
            let detail = (&e["detail"], &e["ended"]);
            mismatches.push(format!("{name}: lanes {outcome} {detail:?} (should_panic {should_panic}), cargo {:?}", cargo.map(|r| &r.outcome)));
        }
        let written = stdout_of(e);
        let expected = cargo.map(|r| r.stdout.as_slice()).unwrap_or_default();
        if written != expected {
            mismatches.push(format!(
                "{name}: lanes wrote {:?} to stdout, cargo {:?}",
                String::from_utf8_lossy(&written),
                String::from_utf8_lossy(expected)
            ));
        }
    }
    assert!(mismatches.is_empty(), "{}: the width-1 run differs from cargo test:\n{}", p.name, mismatches.join("\n"));
    eprintln!("{}: {} entry points give cargo test's outcome and stdout at width 1", p.name, results.len());
}

/// A binary run at width 1 with `args`: its exit status and stdout must be `cargo run`'s.
fn check_binary(p: Package, args: &[&str]) {
    let built = build(&p, &Target::Binary(args), false);
    assert!(!built.intakes.is_empty(), "{}: the binary wrote no intake", p.name);
    plans(&p, &built);
    let mut argv = vec![p.name];
    argv.extend_from_slice(args);
    let Some(results) = run_lowered(&p, &built, &request(&argv)) else { return };
    for (e, _) in &results {
        let name = e["name"].as_str().expect("a name");
        let cargo = built.runs.get(name).unwrap_or_else(|| panic!("{name}: cargo ran no such binary"));
        // The exit status: `lang_start`'s result (the C `main`'s), or the status the program exited with; a
        // process's status is its low byte (POSIX `exit`: `status & 0377`).
        let word = |text: &str| text.parse::<i128>().ok().map(|w| (w as u8).to_string());
        let status = match (e["outcome"].as_str(), e["ended"].get("exit")) {
            (_, Some(code)) => code.as_str().and_then(word),
            (Some("ok"), None) => serde_json::from_str::<Json>(e["detail"].as_str().expect("a value"))
                .ok()
                .and_then(|v| v["a"][0].as_str().and_then(word)),
            _ => None,
        };
        let written = stdout_of(e);
        assert_eq!(
            String::from_utf8_lossy(&written),
            String::from_utf8_lossy(&cargo.stdout),
            "{name}: stdout at width 1 differs from cargo run's"
        );
        assert_eq!(status.as_deref(), Some(cargo.outcome.as_str()), "{name}: exit status at width 1 ({e}) differs from cargo run's");
    }
    eprintln!("{}: the binary gives cargo run's exit status and stdout at width 1", p.name);
}

#[test]
fn shapes() {
    check(Package { name: "shapes", dir: rust_dir().join("examples/shapes"), package: Some("app") });
}

#[test]
fn accept() {
    check(Package { name: "accept", dir: rust_dir().join("fixtures/inputs/accept"), package: None });
}

/// A test package of this crate's own (`tests/<name>`).
fn own(name: &'static str) -> Package {
    Package { name, dir: Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join(name), package: None }
}

#[test]
fn cases() {
    check(own("cases"));
}

#[test]
fn intrinsics() {
    check(own("intrinsics"));
}

#[test]
fn atomics() {
    check(own("atomics"));
}

#[test]
fn forms() {
    check(own("forms"));
}

/// core's and alloc's library code (iterators, core::fmt, Vec, String, BTreeMap, Box), run when asked.
#[test]
#[ignore = "it lowers and its plan checks, but its width-1 run outlasts the suite: about 16 ms a sweep on the reference runner, over ten minutes an entry"]
fn library() {
    check(own("library"));
}

#[test]
fn simd() {
    check(own("simd"));
}

/// Boa (tests/js_engine), the ECMAScript engine whose semantics the JS lowering compiles rather than models
/// (docs/js-lowering.md), checked like the packages above once it lowers.
#[test]
#[ignore = "Boa lowers and its plan checks; its width-1 run is not yet checked against cargo test (its kernel is too large for the reference to materialize; UORX_LANES_BACKEND=native runs it on the executor)"]
fn js_engine() {
    check(Package {
        name: "js_engine",
        dir: Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/js_engine"),
        package: None,
    });
}

/// JS corpus programs as threaded code (tests/js_threaded over js/lower/threaded, docs/js-lowering.md step 3): each
/// program's code blocks run by Boa's `Context::run` hook, its outcome node's, checked like the packages above. Boa
/// builds patched (js/lower/boa_engine.sh writes the patched crate first) and the programs' intakes come from js/'s
/// front end, which needs js/'s node packages (`npm ci` in js/).
#[test]
#[ignore = "it builds, its plan checks and it lowers (70797 functions); its width-1 run of each program outlasts the suite and a worker per core outgrows 15 GB (UORX_LANES_WORKERS=1)"]
fn js_threaded() {
    let patch = rust_dir().parent().expect("the repository").join("js/lower/boa_engine.sh");
    let patched = Command::new("sh").arg(&patch).output().expect("sh runs");
    assert!(patched.status.success(), "{}: {}", patch.display(), String::from_utf8_lossy(&patched.stderr));
    check(Package {
        name: "js_threaded",
        dir: Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/js_threaded"),
        package: None,
    });
}

#[test]
fn effects() {
    check(Package { name: "effects", dir: Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/effects"), package: None });
}

/// Registry crates (C5): a package whose tests use `itoa`, `smallvec`, `hashbrown` and `regex` from crates.io, their
/// MIR coming through the crates' metadata.
#[test]
#[ignore = "it lowers and its plan checks, but its width-1 run outlasts the suite on the reference runner (over half an hour)"]
fn registry() {
    check(Package { name: "registry", dir: Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/registry"), package: None });
}

#[test]
#[ignore = "it lowers and its plan checks, but its width-1 run outlasts the suite on the reference runner (over ten minutes)"]
fn std_program() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/std");
    check_binary(Package { name: "lanes-std", dir, package: None }, &["alpha", "beta"]);
}

/// The committed import register is what the toolchain's `std` reaches on [`TARGET`] (C10): regenerate it
/// with `uorx-imports` (see IMPORTS.md's first line) when this fails.
#[test]
fn imports_register() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/std");
    let p = Package { name: "imports", dir, package: None };
    let built = build(&p, &Target::Binary(&[]), true);
    let bytes = std::fs::read(built.work.join("intake/std.imports.json")).expect("the driver wrote std.imports.json");
    let rows: Vec<Reached> = serde_json::from_slice(&bytes).expect("the rows parse");
    let generated = imports::markdown(TARGET, &rows);
    let committed = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("IMPORTS.md")).expect("IMPORTS.md");
    assert!(
        generated == committed,
        "rust/intake/IMPORTS.md is not what std reaches on {TARGET}: regenerate it with uorx-imports"
    );
}

/// The column plan's own package: one type of each shape the plan derives (tests/columns). Its types are only
/// planned; the lowering's packages are the ones above.
#[test]
fn columns() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/columns");
    let p = Package { name: "columns", dir, package: None };
    let built = build(&p, &Target::Tests, false);
    assert!(!built.intakes.is_empty(), "{}: no test target wrote an intake", p.name);
    let failed: Vec<&String> = built.runs.iter().filter(|(_, r)| r.outcome != "ok").map(|(n, _)| n).collect();
    assert!(failed.is_empty(), "{}: cargo test fails {failed:?}", p.name);
    plans(&p, &built);
    for (_, intake) in &built.intakes {
        plans_as_rustc_lays_out(&Plans::new(intake));
    }
}

/// The column package's types plan as rustc lays them out: a `bool` is one 1-bit column and a `char` the bits of
/// its last value; `Ordering`'s tag holds its explicit discriminants, `Slot`'s is a niche of the bool inside shared by
/// three variants; the union is one byte column with a view of each field; a reference to a slice is a variable
/// column.
fn plans_as_rustc_lays_out(plans: &Plans) {
    let plan = |name: &str| {
        let mut named = plans.types.values().filter(|p| p.name == name);
        let plan = named.next().unwrap_or_else(|| panic!("no plan of {name}"));
        assert!(named.all(|p| p == plan), "the types named {name} plan alike");
        plan
    };
    let fixed = |bits: u32| ColumnType::Fixed { bits: u64::from(bits) };
    assert_eq!(plan("bool").columns["value"].ty, fixed(1));
    assert_eq!(plan("char").columns["value"].ty, fixed(u32::BITS - (char::MAX as u32).leading_zeros()));
    let ordering = &plan("std::cmp::Ordering").columns["tag"].from.leaf;
    let raw = |o: Ordering| Decimal(u128::from(o as i8 as u8));
    let direct = [Ordering::Less, Ordering::Equal, Ordering::Greater].map(raw).to_vec();
    assert_eq!(*ordering, Leaf::Tag { signed: true, encoding: TagEncoding::Direct { values: direct }, variants: 3 });
    let Leaf::Tag { encoding: TagEncoding::Niche { untagged: 0, first: 1, last: 3, .. }, variants: 4, .. } =
        plan("Slot").columns["tag"].from.leaf
    else {
        panic!("Slot's tag is not a niche of its held bool: {:?}", plan("Slot").columns["tag"]);
    };
    let bits = plan("Bits");
    assert_eq!((bits.form, bits.columns.len()), (Form::Union, 1));
    let Leaf::Bytes { views } = &bits.columns["bytes"].from.leaf else { panic!("Bits is not a byte column") };
    assert_eq!(views.keys().collect::<Vec<_>>(), ["bytes", "float", "word"]);
    let slice = plan("&[Particle]");
    assert_eq!(slice.form, Form::Sequence);
    assert!(slice.columns.values().all(|c| c.ty == ColumnType::Variable { variable: true }));
}
