//! The module programs (js/corpus-modules) through the builders and Boa natively, against node's outcome
//! (js/harness/node-modules.mjs: every module TypeScript's CommonJS emit, loaded by node's require), or the refusal
//! corpus-modules/refused.tsv names.

use uorx_js_lower::Failure;
use uorx_js_lower::host::Request;

fn check(name: &str, program: &str, entry: &str, expected: &str) {
    let expected: serde_json::Value = serde_json::from_str(expected).expect("the expected outcome is JSON");
    let outcome = uorx_js_lower::modules::observe(program, entry, Request::default());
    let show = match &outcome {
        Ok(units) => String::from_utf16_lossy(units),
        Err(failure) => failure.to_string(),
    };
    if let Some(construct) = expected["refused"].as_str() {
        assert!(
            matches!(outcome, Err(Failure::Refused(_))),
            "{name}: refused in node's model ({construct}); Boa gives\n  {show}"
        );
        return;
    }
    let units: Vec<u16> = serde_json::from_value(expected["units"].clone()).expect("code units");
    assert!(
        outcome.as_ref() == Ok(&units),
        "{name}: Boa gives\n  {show}\nnode gives\n  {}",
        String::from_utf16_lossy(&units)
    );
}

include!(concat!(env!("OUT_DIR"), "/modules.rs"));
