//! The JS corpus (js/corpus) through the C6 intake, the AST builders and Boa's evaluation: each program's observed
//! outcome must be node's, code unit for code unit. build.rs writes one test per program (`corpus.rs`).
//!
//! Where Boa's outcome is not node's, the test tells whose difference it is: the same program printed back from the
//! intake is also given to Boa's own parser, and the builders must agree with it exactly (a builder's difference
//! fails the test); where both differ from node, the difference is Boa's, and the test fails naming it so unless the
//! program is in [`BOA_DIFFERS`] with the reason.

use boa_engine::{Script, Source};
use uorx_js_lower::Failure;
use uorx_js_lower::host::{self, Request};

/// Programs whose outcome in Boa (through its own parser as through the builders) is not node's, each with why.
/// These are Boa's behaviour, not the lowering's: where ECMA-262 leaves the result to the implementation (messages,
/// approximations, formats outside the spec's), and Boa 0.22's own gaps, each with the register rows it leaves open.
const BOA_DIFFERS: &[(&str, &str)] = &[
    // implementation-defined or implementation-approximated
    (
        "date/02-strings.js",
        "Date.prototype.toString's time zone name is implementation-defined (§21.4.4.41.3 TimeZoneString): V8 adds \"(Coordinated Universal Time)\"",
    ),
    (
        "date/03-parse-iso.js",
        "the strings Boa gives NaN for are outside the Date Time String Format (§21.4.1.32), which Date.parse reads as implementation-defined (§21.4.3.2)",
    ),
    ("date/04-parse-legacy.js", "legacy date strings are implementation-defined (§21.4.3.2); Boa reads none of them"),
    ("exceptions/15-engine-error-message.js", "an engine error's message is implementation-defined"),
    (
        "objects/17-integrity-and-reflection.js",
        "engine error messages are implementation-defined; the last ulps of Math results are implementation-approximated (§21.3.2)",
    ),
    ("objects/18-set-prototype-errors.js", "engine error messages are implementation-defined"),
    ("math/01-trig.js", "Math.cos and friends are implementation-approximated (§21.3.2); Boa's last ulp is its libm's"),
    (
        "math/04-hyperbolic.js",
        "Math.sinh and friends are implementation-approximated (§21.3.2); Boa's last ulp is its libm's",
    ),
    (
        "math/05-pow.js",
        "Math.pow is implementation-approximated (§21.3.2.26, Number::exponentiate); Boa's last ulp is its libm's",
    ),
    (
        "numberformat/05-parseint.js",
        "parseInt may replace every significant digit after the 20th with 0 (§19.2.5 step 16); the last ulp differs",
    ),
    (
        "unicode/08-locale-compare-ascii.js",
        "String.prototype.localeCompare is implementation-defined without ECMA-402 (§22.1.3.12); Boa without `intl` compares code units",
    ),
    // Boa 0.22's gaps (each row stays open in the register until Boa passes it)
    (
        "collections/03-iteration-live.js",
        "Boa's Set iterator ends after Set.prototype.clear, so it misses an entry added after (sec-%setiteratorprototype%.next, sec-set.prototype.clear)",
    ),
    (
        "downlevel/01-let-tdz.ts",
        "Boa assigns to a let binding in its temporal dead zone instead of throwing a ReferenceError (sec-declarative-environment-records-setmutablebinding-n-v-s)",
    ),
    (
        "json/05-parse.js",
        "Boa's JSON.parse throws on a number out of range (1e400) where ECMA-262 gives Infinity (sec-json.parse)",
    ),
    (
        "numbers/02-negative-zero.js",
        "Boa's integer fast path divides 0 / -5 to +0, not -0 (sec-numeric-types-number-divide)",
    ),
    (
        "numbers/14-negzero-ops.js",
        "Boa's integer fast path divides 0 / -5 to +0, not -0 (sec-numeric-types-number-divide)",
    ),
    (
        "strings/10-nonint-tostring.js",
        "Boa's integer fast path computes 2 ** -1074 as 0, not 5e-324 (sec-numeric-types-number-exponentiate)",
    ),
    (
        "numberformat/02-toexponential.js",
        "Boa's toExponential rounds a tie down (25 to 2e+1, 1.25 to 1.2), where ECMA-262 takes the larger n (sec-number.prototype.toexponential)",
    ),
    (
        "numberformat/03-toprecision.js",
        "Boa's toPrecision of the least subnormal gives 0e+101 (sec-number.prototype.toprecision)",
    ),
    (
        "objects/13-prototype-chains.js",
        "Boa panics: its property inline cache keeps a prototype's slot after the property is deleted (vm/opcode/get/property.rs; sec-ordinary-object-internal-methods-and-internal-slots-get-p-receiver)",
    ),
    (
        "regexp/01-test-exec.js",
        "Boa's RegExp source escapes an escaped `/` again (`a\\\\/b[\\/]`), which no longer reads as the same literal (sec-escaperegexppattern)",
    ),
    (
        "regexp/07-unicode-case.js",
        "Boa's RegExp (regress) reads \\u{61} without the u flag as a code point, not `u` repeated (Annex B, sec-patterns-static-semantics-early-errors), and its non-Unicode case folding maps ſ to s (sec-runtime-semantics-canonicalize-ch)",
    ),
];

/// Program `name`'s outcome from its intake must be what Boa's parser gives for `script`, and node's (`expected`, a
/// JSON list of UTF-16 code units), unless [`BOA_DIFFERS`] lists it.
fn check(name: &str, intake: &str, script: &str, expected: &str) {
    let expected: Vec<u16> = serde_json::from_str(expected).expect("the expected outcome is a list of code units");
    let built = caught(|| uorx_js_lower::observe(intake, Request::default()));
    let parsed = caught(|| parsed(script));
    let show = |o: &Result<Vec<u16>, Failure>| match o {
        Ok(units) => String::from_utf16_lossy(units),
        Err(failure) => failure.to_string(),
    };
    assert!(
        built == parsed,
        "{name}: the builders' AST gives\n  {}\nBoa's parser gives\n  {}",
        show(&built),
        show(&parsed)
    );
    let differs = BOA_DIFFERS.iter().find(|(program, _)| *program == name);
    match (built.as_ref() == Ok(&expected), differs) {
        (true, None) => {}
        (true, Some((_, why))) => panic!("{name}: Boa now gives node's outcome; take it out of BOA_DIFFERS ({why})"),
        (false, Some(_)) => {}
        (false, None) => panic!(
            "{name}: Boa (parser and builders alike) gives\n  {}\nnode gives\n  {}",
            show(&built),
            String::from_utf16_lossy(&expected)
        ),
    }
}

/// The outcome of `run`, or a failure naming Boa's panic.
fn caught(run: impl FnOnce() -> Result<Vec<u16>, Failure> + std::panic::UnwindSafe) -> Result<Vec<u16>, Failure> {
    std::panic::catch_unwind(run).unwrap_or_else(|panic| {
        let message =
            panic.downcast_ref::<String>().cloned().or_else(|| panic.downcast_ref::<&str>().map(|s| (*s).to_owned()));
        Err(Failure::Threw(format!("Boa panicked: {}", message.unwrap_or_default())))
    })
}

/// The outcome of `script` (JavaScript text) through Boa's own parser.
fn parsed(script: &str) -> Result<Vec<u16>, Failure> {
    let mut context = host::context(Request::default()).expect("a realm");
    let script =
        Script::parse(Source::from_bytes(script), None, &mut context).map_err(|e| Failure::Threw(e.to_string()))?;
    uorx_js_lower::observed(&script, &mut context)
}

include!(concat!(env!("OUT_DIR"), "/corpus.rs"));
