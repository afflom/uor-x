//! The agreement guard (docs/js-lowering.md step 3): each corpus program run with its threaded code (Boa's
//! `Context::run` hook) and with the interpreter alone gives the same outcome, and the threaded run's instructions
//! all ran in blocks (no code block of a corpus program is left to the interpreter), but for the programs that make
//! code at run time ([`RUNTIME_CODE`]), whose code the interpreter runs.

use std::rc::Rc;

use boa_engine::vm::threaded::Threaded;
use uorx_js_lower::Failure;
use uorx_js_lower::host::Request;
use uorx_js_threaded::programs;

/// Programs that make code at run time, which has no threaded code, each with how.
const RUNTIME_CODE: &[(&str, &str)] = &[(
    "json/06-parse-reviver.js",
    "Boa's JSON.parse parses the text as a JavaScript expression and compiles it (builtins/json, Json::parse)",
)];

fn check(name: &str, intake: &str, threaded: fn() -> Threaded) {
    let interpreted = caught(|| uorx_js_lower::observe(intake, Request::default()));
    let blocks = Rc::new(threaded());
    let run = {
        let blocks = blocks.clone();
        caught(move || uorx_js_lower::observe_threaded(intake, Request::default(), Some(blocks)))
    };
    assert!(run == interpreted, "{name}: threaded code gives\n  {run:?}\nthe interpreter gives\n  {interpreted:?}");
    let (by_blocks, by_interpreter) = blocks.counts();
    eprintln!("{name}: {by_blocks} instructions in blocks, {by_interpreter} interpreted");
    assert!(by_blocks > 0, "{name}: no instruction ran in a block");
    let runtime_code = RUNTIME_CODE.iter().any(|(program, _)| *program == name);
    assert!(
        runtime_code == (by_interpreter > 0),
        "{name}: {by_interpreter} instructions interpreted; RUNTIME_CODE lists the programs that make code at run time"
    );
}

/// The outcome of `run`, or a failure naming Boa's panic.
fn caught(run: impl FnOnce() -> Result<Vec<u16>, Failure>) -> Result<Vec<u16>, Failure> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)).unwrap_or_else(|panic| {
        let message =
            panic.downcast_ref::<String>().cloned().or_else(|| panic.downcast_ref::<&str>().map(|s| (*s).to_owned()));
        Err(Failure::Threw(format!("Boa panicked: {}", message.unwrap_or_default())))
    })
}

include!(concat!(env!("OUT_DIR"), "/tests.rs"));
