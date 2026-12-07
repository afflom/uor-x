//! The port's embedding of UORust's `tests/fixtures/core` (core's `bool`
//! bodies) against the committed fixture `rust/fixtures/core-bool`, which
//! `rust/fixtures/check.sh` compares with UORust's own output, and as the
//! rust package's fixture (`src/CoreMir`, `src/CoreBoolIdentity`).

use std::path::PathBuf;

#[test]
fn the_core_bool_fixture_is_reproduced_byte_for_byte() {
    let here = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let fixture = here.join("tests/fixtures/core");
    let work = std::env::temp_dir().join(format!("uorx-mir-embed-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&work);
    // No target.toml beside the dumps: refused, as UORust refuses it.
    let refused = uorx_mir::embed::embed(
        "core",
        &fixture.join("library"),
        &fixture.join("mir"),
        &work.join("out"),
        &[],
    );
    assert!(
        matches!(refused, Err(uorx_mir::UorustError::Malformed { .. })),
        "{refused:?}"
    );
    let dumps = work.join("mir");
    std::fs::create_dir_all(dumps.join("bool")).unwrap();
    for entry in std::fs::read_dir(fixture.join("mir/bool")).unwrap() {
        let entry = entry.unwrap();
        std::fs::copy(entry.path(), dumps.join("bool").join(entry.file_name())).unwrap();
    }
    // The target and checks UORust dumped these bodies with
    // (rust/fixtures/inputs/core-bool/mir/target.toml).
    std::fs::copy(
        here.join("../fixtures/inputs/core-bool/mir/target.toml"),
        dumps.join("target.toml"),
    )
    .unwrap();
    let out = work.join("out");
    let embedding =
        uorx_mir::embed::embed("core", &fixture.join("library"), &dumps, &out, &[]).unwrap();
    assert_eq!(embedding.census.bodies, 4);
    assert_eq!(embedding.bodies.len(), 4);
    // UORust's naming: its glossary and title, its module names.
    let module = std::fs::read_to_string(out.join("CoreMir/BoolPart0.lex.tex")).unwrap();
    assert!(module.contains("\\useglossary{uorust.mir@1.0.0}\n\\importmodule{Mir}\n\\importmodule{Prelude}\n\\title{Embedded MIR bodies}\n"));
    assert!(module.contains("(ctor Mir::"));
    let committed = here.join("../fixtures/core-bool");
    if committed.is_dir() {
        for file in ["bodies.json", "census.toml"] {
            assert_eq!(
                std::fs::read(out.join(file)).unwrap(),
                std::fs::read(committed.join(file)).unwrap(),
                "{file}"
            );
        }
    }

    // uor-x's naming: the fixture, its modules under src/ and its JSON
    // beside them, as committed (rust/fixtures/link.sh writes them).
    let src = work.join("src");
    let dir = work.join("core-bool");
    let written = uorx_mir::fixture::write(&embedding, &dumps, &src, &dir).unwrap();
    assert_eq!((written.bodies, written.cases, written.library, written.unit), (4, 4, 0, false));
    let part = std::fs::read_to_string(src.join("CoreMir/BoolPart0.lex.tex")).unwrap();
    assert!(part.contains("\\useglossary{lexlean.std.nat@1.2.0}\n\\importmodule{Mir}\n\\importmodule{Prelude}\n\\title{Natural number addition}\n"));
    assert!(!part.contains("uorust.mir"));
    let identity = std::fs::read_to_string(src.join("CoreBoolIdentity.lex.tex")).unwrap();
    assert!(identity.contains("\\importmodule{CoreMir.BoolPart0}\n"));
    assert!(!identity.contains("\\importmodule{Natives}"));
    assert!(identity.contains("  name: case3x0,\n"));
    assert!(!identity.contains("theorem{"));
    let fixture: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("fixture.json")).unwrap()).unwrap();
    assert_eq!(fixture, serde_json::json!({"name": "core-bool", "module": "CoreBool"}));
    let cases: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("cases.json")).unwrap()).unwrap();
    assert_eq!(cases[0]["theorem"], "same0x0");
    assert_eq!(cases[0]["case"], "uorx-case same0x0");
    assert_eq!(cases[0]["arguments"], "args0x0");
    let package = here.join("..");
    if committed.is_dir() {
        for file in ["CoreMir/BoolPart0.lex.tex", "CoreBoolIdentity.lex.tex"] {
            assert_eq!(
                std::fs::read(src.join(file)).unwrap(),
                std::fs::read(package.join("src").join(file)).unwrap(),
                "{file}"
            );
        }
        for file in [
            "fixture.json",
            "bodies.json",
            "census.toml",
            "vectors.json",
            "cases.json",
            "library.json",
        ] {
            assert_eq!(
                std::fs::read(dir.join(file)).unwrap(),
                std::fs::read(committed.join(file)).unwrap(),
                "{file}"
            );
        }
    }
    let _ = std::fs::remove_dir_all(&work);
}
