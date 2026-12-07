# uorx-mir

UORust's MIR front end (its deep embedding), ported for uor-x: rustc's MIR
dumps are written as LexLean definitions whose bodies are values of
`UorXRust.Mir::Body`, byte for byte as `uorust embed` writes them except for
the module the datatype and prelude come from (`Mir::` is `UorXRust.Mir::`;
the modules import `UorXRust.Mir` and `UorXRust.Prelude`). See `NOTICE` for
the UORust source and commit of every file.

    uorx-mir dump <cargo-package> <out-dir>
    uorx-mir embed <crate> <library-dir> <dumps-dir> <out-dir> [--only <module>]... [--link <crate>=<dumps>]...

`dump` builds the package's library with `cargo +1.97.1 rustc` and
`-Zdump-mir=ElaborateBoxDerefs -Coverflow-checks=on -Cdebug-assertions=off`
(UORust's `registry::dump`), shards the dumps by module and writes the host's
`target.toml`: the directory `embed` reads.

`embed` reads `<library-dir>/<crate>/src` (a rust-src `library` directory;
for a crate other than core put it beside rust-src's `core`, `alloc` and
`std`) and writes `<Crate>Mir/<Module>PartK.lex.tex`, `census.toml`,
`bodies.json` (each body's path, κ, declaration name, module, argument and
result types as the dump prints them, file, blocked constructs and unlinked
callees) and `vectors.json` (argument tuples for bodies over integers, bools
and chars; the others skipped with the reason).

`../fixtures/check.sh` regenerates the fixtures and compares them with
UORust's own output.
