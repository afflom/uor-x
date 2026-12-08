# uorx-mir

UORust's MIR front end (its deep embedding), ported for uor-x: rustc's MIR
dumps are written as LexLean definitions whose bodies are values of
`Mir::Body`: as the rust package's fixtures, or (`--uorust`) byte for byte as
`uorust embed` writes them. See `NOTICE` for the UORust source and commit of
every file.

    uorx-mir toolchain
    uorx-mir dump <cargo-package> <out-dir>
    uorx-mir embed <crate> <library-dir> <dumps-dir> <fixture-dir> --src <src-dir> [--only <module>]... [--link <crate>=<dumps>]...
    uorx-mir embed <crate> <library-dir> <dumps-dir> <out-dir> --uorust [--only <module>]... [--link <crate>=<dumps>]...

`dump` builds the package's library with `cargo +<toolchain> rustc` (the
toolchain `rust-toolchain.toml` pins, which `uorx-mir toolchain` prints) and
`-Zdump-mir=ElaborateBoxDerefs -Coverflow-checks=on -Cdebug-assertions=off`
(UORust's `registry::dump`), shards the dumps by module and writes the host's
`target.toml`: the directory `embed` reads.

`embed` reads `<library-dir>/<crate>/src` (a rust-src `library` directory;
for a crate other than core put it beside rust-src's `core`, `alloc` and
`std`) and holds the embedding in memory. With `--src` it writes a fixture
of the rust package (`src/fixture.rs`), in uor-x's naming (no UORust
glossary; the package's title):

* under `<src-dir>`: `<Crate>Mir/B<hex>.lex.tex` (each of the crate's own
  bodies), `RustLibrary/B<hex>.lex.tex` (each body `--link` brought in, its
  definition alone, named by its κ), `<Fixture>Identity.lex.tex` (`program`,
  `own`, `args<i>x<j>` and `case<i>x<j>` per case, `cases`) and, where the
  dumps have a structure, `<Fixture>Unit.lex.tex` (`tests`, `structure`);
* in `<fixture-dir>`, whose name is the fixture's (`<Fixture>` is its
  PascalCase): `fixture.json` (name, module prefix), `bodies.json` (each
  body's path, κ, declaration name, module, argument and result types as
  the dump prints them, file under `<src-dir>`, blocked constructs and
  unlinked callees), `census.toml`, `vectors.json` (argument tuples for
  bodies over integers, bools and chars; the others skipped with the
  reason), `cases.json` (theorem, arguments, body, args, case per case),
  `library.json` (path, κ, module, name per library body), and the dumps'
  `tests.json` and `structure.json` (its modules filled in).

With `--uorust` it writes what `uorust embed` writes in `<out-dir>`
(`<Crate>Mir/`, `census.toml`, `bodies.json`) with `vectors.json` and the
dumps' `tests.json` and `structure.json`.

`../fixtures/link.sh` writes the package's fixtures; `../fixtures/check.sh`
embeds core-bool and walk with `--uorust` and compares them with UORust's
own output by `cmp`.
