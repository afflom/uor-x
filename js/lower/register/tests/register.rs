//! The register's handlers, derived from the code's doc links (uorx_js_register), held to the register by
//! js/register/check.mjs: the build fails on a row that has no handler and is not listed in `uncited.json`, and on a
//! listed row that has gained one (the list only shrinks).
//!
//! `UORX_JS_REGISTER_BLESS=1` rewrites `uncited.json` from the derived map instead of comparing.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{Value, json};
use uorx_js_register::{Citation, Delegation, Handlers, Register, citations, rustdoc};

/// The crates whose doc links are read: Boa's engine and AST, and the C7 runtime, whose builders build the AST.
const CRATES: [&str; 3] = ["boa_engine", "boa_ast", BUILDERS];
/// The C7 runtime: its builders' `prod-` links handle the production rows.
const BUILDERS: &str = "uorx-js-lower";
/// The environment variable that rewrites `uncited.json`.
const BLESS: &str = "UORX_JS_REGISTER_BLESS";

const LEXICAL: &str = "lexical production";
const NUMERIC_STRING: &str = "numeric string production";
const SYNTACTIC: &str = "syntactic production";
const SDO: &str = "sdo";
const ABSTRACT_OPERATION: &str = "abstract operation";
const UNICODE_PROPERTY: &str = "unicode property";
const BUILT_IN_CLAUSE: &str = "built-in clause";
const ANNEX: &str = "normative annex change";

/// The parts of ECMA-262 another component implements whole (docs/js-lowering.md, "The register").
const DELEGATIONS: &[Delegation] = &[
    Delegation {
        root: "sec-ecmascript-language-source-code",
        kinds: &[LEXICAL],
        entry: "sec-ecmascript-language-lexical-grammar",
        why: "TypeScript's scanner reads the source text (C6); the intake reader takes its tokens' values",
    },
    Delegation {
        root: "sec-ecmascript-language-lexical-grammar",
        kinds: &[LEXICAL, SDO],
        entry: "sec-ecmascript-language-lexical-grammar",
        why: "TypeScript's scanner reads the lexical grammar and gives each token's value (C6); the intake reader \
              takes the values",
    },
    Delegation {
        root: "sec-patterns",
        kinds: &[LEXICAL, SDO, ABSTRACT_OPERATION, BUILT_IN_CLAUSE],
        entry: "sec-regexpinitialize",
        why: "regress parses the pattern grammar and checks its early errors when Boa's RegExpInitialize compiles it",
    },
    Delegation {
        root: "sec-pattern-semantics",
        kinds: &[SDO, ABSTRACT_OPERATION, UNICODE_PROPERTY, BUILT_IN_CLAUSE],
        entry: "sec-regexpinitialize",
        why: "regress compiles the pattern to its matcher (and its Unicode property tables) when Boa's \
              RegExpInitialize compiles it",
    },
    Delegation {
        root: "sec-regular-expressions-patterns",
        kinds: &[LEXICAL, ANNEX, ABSTRACT_OPERATION],
        entry: "sec-regexpinitialize",
        why: "regress reads Annex B's pattern grammar outside Unicode mode (Boa's `annex-b`)",
    },
    Delegation {
        root: "sec-tonumber-applied-to-the-string-type",
        kinds: &[NUMERIC_STRING, SDO, ABSTRACT_OPERATION],
        entry: "sec-tonumber",
        why: "Boa's ToNumber reads a String by the StringNumericLiteral grammar (StringToNumber)",
    },
    Delegation {
        root: "sec-stringintegerliteral-grammar",
        kinds: &[NUMERIC_STRING],
        entry: "sec-stringtobigint",
        why: "Boa's StringToBigInt reads the StringIntegerLiteral grammar",
    },
    Delegation {
        root: "sec-function.prototype.tostring",
        kinds: &[SYNTACTIC],
        entry: "sec-function.prototype.tostring",
        why: "the NativeFunction grammar is the form Boa's Function.prototype.toString writes",
    },
];

/// Rows Boa 0.22 implements wrongly or not at all, open until Boa passes them (docs/js-lowering.md, "Rows Boa's
/// conformance leaves open", from Boa's published test262 results, and the corpus's Boa differences,
/// js/lower/tests/corpus.rs BOA_DIFFERS).
const OPEN: &[(&str, &str)] = &[
    ("sec-preparefortailcall", TAIL_CALLS),
    ("sec-isintailposition", TAIL_CALLS),
    ("sec-static-semantics-hascallintailposition", TAIL_CALLS),
    ("sec-object-environment-records-hasbinding-n", WITH_PROXY),
    ("sec-object-environment-records-getbindingvalue-n-s", WITH_PROXY),
    ("sec-object-environment-records-setmutablebinding-n-v-s", WITH_PROXY),
    ("sec-globaldeclarationinstantiation", GLOBAL_DECLARATIONS),
    ("sec-candeclareglobalvar", GLOBAL_DECLARATIONS),
    ("sec-web-compat-evaldeclarationinstantiation", GLOBAL_DECLARATIONS),
    ("sec-destructuring-binding-patterns-runtime-semantics-restbindinginitialization", OBJECT_REST),
    ("sec-destructuring-binding-patterns-runtime-semantics-propertybindinginitialization", OBJECT_REST),
    ("sec-runtime-semantics-keyedbindinginitialization", OBJECT_REST),
    ("sec-iterator.prototype.take", "test262 Iterator.prototype.take argument order (6 tests)"),
    ("sec-iterator.prototype.drop", "test262 Iterator.prototype.drop argument order (6 tests)"),
    ("sec-promise.try", "test262 Promise.try avoiding a wrap (2 tests)"),
    (
        "sec-number.prototype.toexponential",
        "test262 toExponential return values (1 test); corpus numberformat/02: a tie rounds down",
    ),
    ("sec-exports-runtime-semantics-evaluation", "test262 eval-export-dflt-expr-cls-name-meth (2 tests)"),
    ("sec-IsHTMLDDA-internal-slot-to-boolean", HTMLDDA),
    ("sec-IsHTMLDDA-internal-slot-aec", HTMLDDA),
    ("sec-IsHTMLDDA-internal-slot-typeof", HTMLDDA),
    (
        "sec-html-like-comments",
        "test262 annexB HTML-close comments (3 tests); TypeScript's scanner (C6) reads no HTML-like comments either",
    ),
    ("sec-web-compat-blockdeclarationinstantiation", WEB_COMPAT_CALLS),
    ("sec-web-compat-functiondeclarationinstantiation", WEB_COMPAT_CALLS),
    ("sec-patterns-static-semantics-early-errors", NAMED_GROUPS),
    ("sec-groupspecifiersthatmatch", NAMED_GROUPS),
    ("sec-canbeheldweakly", "test262 ignored: symbols as WeakMap, WeakSet, WeakRef and FinalizationRegistry keys (19)"),
    ("sec-addrestrictedfunctionproperties", "test262 ignored: `caller` and `arguments` of strict functions (23)"),
    ("sec-%setiteratorprototype%.next", "corpus collections/03: Boa's Set iterator ends after Set.prototype.clear"),
    (
        "sec-declarative-environment-records-setmutablebinding-n-v-s",
        "corpus downlevel/01: Boa assigns to a let binding in its temporal dead zone",
    ),
    ("sec-json.parse", "corpus json/05: Boa's JSON.parse throws on 1e400"),
    ("sec-numeric-types-number-divide", "corpus numbers/02, numbers/14: Boa divides 0 / -5 to +0"),
    ("sec-numeric-types-number-exponentiate", "corpus strings/10: Boa computes 2 ** -1074 as 0"),
    ("sec-number.prototype.toprecision", "corpus numberformat/03: the least subnormal's toPrecision is 0e+101"),
    (
        "sec-ordinary-object-internal-methods-and-internal-slots-get-p-receiver",
        "corpus objects/13: Boa's property inline cache panics after a prototype's property is deleted",
    ),
    ("sec-escaperegexppattern", "corpus regexp/01: Boa escapes an escaped `/` again"),
    ("sec-runtime-semantics-canonicalize-ch", "corpus regexp/07: regress folds ſ to s outside Unicode mode"),
];
const TAIL_CALLS: &str = "test262 tco-* (34 tests): Boa has no proper tail calls";
const WITH_PROXY: &str = "test262 with/*-proxy-env and a binding deleted in %Symbol.unscopables% (5 tests)";
const GLOBAL_DECLARATIONS: &str =
    "test262 global-code/script-decl-lex* (3), assign-to-global-undefined, annexB direct eval (2)";
const OBJECT_REST: &str = "test262 obj-rest-before-comma-invalid (3), keyed binding order (1); the rest element \
     after a nested pattern (rust/intake/tests/js_engine object_rest_after_a_nested_pattern)";
const HTMLDDA: &str = "test262 annexB custom-*-emulates-undefined (6 tests)";
const WEB_COMPAT_CALLS: &str = "test262 annexB call expressions as assignment targets (7), nested block functions (1)";
const NAMED_GROUPS: &str = "test262 ignored: duplicate named capture groups (17), group names outside Unicode mode (1)";

fn js() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).expect("js/lower/register is in js/").to_path_buf()
}

fn all_citations() -> Vec<Citation> {
    let manifest = js().join("lower").join("Cargo.toml");
    let target = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("rustdoc");
    let mut found = Vec::new();
    for package in CRATES {
        let path = rustdoc(&manifest, package, &target);
        let doc = serde_json::from_slice(&std::fs::read(&path).expect("rustdoc JSON")).expect("rustdoc JSON is JSON");
        found.extend(citations(&doc));
    }
    found
}

/// check.mjs's `compare` of the handled set written at `handled`: (rows with no handler, handler ids naming no row).
fn compare(handled: &Path) -> (BTreeSet<String>, BTreeSet<String>) {
    let check = js().join("register").join("check.mjs");
    let script = "import { readFileSync } from 'node:fs';\n\
                  import { pathToFileURL } from 'node:url';\n\
                  const [handled, check] = process.argv.slice(1);\n\
                  const { compare } = await import(pathToFileURL(check));\n\
                  const { missing, unknown } = compare(JSON.parse(readFileSync(handled, 'utf8')));\n\
                  console.log(JSON.stringify({ missing: missing.map((row) => row.id), unknown }));";
    let output = Command::new("node")
        .args(["--input-type=module", "-e", script])
        // the handled set first: check.mjs runs its command line only when it is the first argument
        .arg(handled)
        .arg(&check)
        .output()
        .expect("node runs");
    assert!(output.status.success(), "check.mjs: {}", String::from_utf8_lossy(&output.stderr));
    let result: Value = serde_json::from_slice(&output.stdout).expect("check.mjs's result is JSON");
    let ids = |key: &str| {
        result[key].as_array().expect("ids").iter().map(|id| id.as_str().expect("an id").to_owned()).collect()
    };
    (ids("missing"), ids("unknown"))
}

#[test]
fn every_row_has_a_handler() {
    let register = Register::read(&js().join("register").join("ecma262.json"));
    let rows: BTreeSet<&str> = register.rows.iter().map(|row| row.id.as_str()).collect();
    for (id, _) in OPEN {
        assert!(rows.contains(id), "OPEN names {id}, which is no register row");
    }

    let handlers = Handlers::derive(&register, &all_citations(), &BUILDERS.replace('-', "_"), DELEGATIONS);
    let out = PathBuf::from(env!("CARGO_TARGET_TMPDIR"));
    let handled: BTreeMap<&str, &str> =
        handlers.handled.iter().map(|(id, (item, _))| (id.as_str(), item.as_str())).collect();
    let handled_path = out.join("handlers.json");
    std::fs::write(&handled_path, serde_json::to_string_pretty(&handled).expect("JSON")).expect("handlers.json");
    let (missing, unknown) = compare(&handled_path);
    assert!(unknown.is_empty(), "handler ids that name no row: {unknown:?}");

    // the rows with no handler, each with OPEN's reason where Boa is known not to implement it
    let open: BTreeMap<&str, &str> = OPEN.iter().copied().collect();
    let uncited_path = js().join("lower").join("register").join("uncited.json");
    let derived: BTreeMap<&str, Value> = missing
        .iter()
        .map(|id| {
            let row = register.rows.iter().find(|row| &row.id == id).expect("a register row");
            // a clause's reason stands for the productions it defines
            let reason = open.get(id.as_str()).or_else(|| open.get(row.clause.as_str()));
            (id.as_str(), json!({ "kind": row.kind, "open": reason }))
        })
        .collect();
    let mut sources: BTreeMap<String, usize> = BTreeMap::new();
    for (_, source) in handlers.handled.values() {
        *sources.entry(format!("{source:?}")).or_default() += 1;
    }
    eprintln!(
        "{} of {} rows have a handler ({sources:?}); {} have none",
        handled.len(),
        register.rows.len(),
        missing.len()
    );
    if std::env::var_os(BLESS).is_some() {
        std::fs::write(&uncited_path, serde_json::to_string_pretty(&derived).expect("JSON") + "\n")
            .expect("uncited.json");
        return;
    }
    let listed: BTreeMap<String, Value> =
        serde_json::from_slice(&std::fs::read(&uncited_path).expect("uncited.json")).expect("uncited.json is JSON");
    let gained: Vec<_> = listed.keys().filter(|id| !missing.contains(*id)).collect();
    let lost: Vec<_> = missing.iter().filter(|id| !listed.contains_key(*id)).collect();
    assert!(
        gained.is_empty() && lost.is_empty(),
        "rows with no handler that uncited.json does not list: {lost:?}\n\
         rows uncited.json lists that now have one (rewrite it with {BLESS}=1): {gained:?}"
    );
}
