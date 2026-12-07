//! The port's embedding of UORust's `tests/fixtures/core` (core's `bool`
//! bodies) against the committed fixture `rust/fixtures/core-bool`, which
//! `rust/fixtures/check.sh` compares with UORust's own output.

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
    let module = std::fs::read_to_string(out.join("CoreMir/BoolPart0.lex.tex")).unwrap();
    assert!(module.contains("\\importmodule{UorXRust.Mir}\n\\importmodule{UorXRust.Prelude}\n"));
    assert!(!module.contains("(ctor Mir::"));
    let committed = here.join("../fixtures/core-bool");
    if committed.is_dir() {
        for file in ["CoreMir/BoolPart0.lex.tex", "bodies.json", "census.toml"] {
            assert_eq!(
                std::fs::read(out.join(file)).unwrap(),
                std::fs::read(committed.join(file)).unwrap(),
                "{file}"
            );
        }
    }
    let _ = std::fs::remove_dir_all(&work);
}
