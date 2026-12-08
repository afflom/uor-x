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

    uorx-mir modules <library-dir> <out-dir> --src <src-dir> [--link <crate>=<dumps>]... --crate <crate>=<dumps>...

`modules` (`src/graph.rs`, uor-x's own) embeds a program of several crates
as uor-x's module graph: the `--crate`s in dependency order, the entry
last, each linked as a library (as `--link` links core) with the `--link`
libraries and the crates before it, so every body path is qualified by its
crate's name and a call into another crate names that crate's body. What
a crate depends on is read from its dumps' `structure.json` (cargo
metadata); a crate must come after those it depends on. It writes each
crate's bodies as `<src-dir>/<Crate>Mir/B<hex>.lex.tex`, the `--link`
bodies they reach as `<src-dir>/RustLibrary/B<hex>.lex.tex`, and in
`<out-dir>` (whose name is the graph's) `modules.json` (the graph's name
and unit prefix, the entry, the program's parameters from the entry's
`target.toml`, per crate its bodies, imports and library bodies, and the
entry's tests with qualified bodies) and `structure.json` (the entry's,
one module per crate). `<library-dir>` is laid out as for `embed`, with
each crate beside core, and each crate also where its dumps' spans name
it from `<library-dir>`'s parent (a workspace member's path from the
workspace root): `../examples/graph.mjs embed` makes that layout.

`../fixtures/link.sh` writes the package's fixtures and module graphs; `../fixtures/check.sh`
embeds core-bool and walk with `--uorust` and compares them with UORust's
own output by `cmp`.

    uorx-mir register [--markdown]
    uorx-mir register-gen src/mir

`register` (`src/register.rs`, docs/completeness.md C1) prints the Rust
register: every construct a package's MIR can contain at the pinned
toolchain, with its source and lowering status, as JSON, or with
`--markdown` as `../REGISTER.md` is written (a test keeps that file
current). The constructs are MIR's kinds (`src/mir/spec.rs`), core's
intrinsics (`src/mir/intrinsics.rs`) and rustc's lang items
(`src/mir/lang_items.rs`). Each enum is matched exhaustively, so a construct
a new toolchain adds fails the build until it is registered.
`register-gen` (`src/register_gen.rs`) writes the last two. It fetches
`library/core/src/intrinsics/` (the root module and every module it
declares) and `compiler/rustc_hir/src/lang_items.rs` from rust-lang/rust at
the toolchain's tag with curl, records each file's SHA-256 in the generated
header, and reads them with syn: the `#[rustc_intrinsic]` items, and
`language_item_table!`'s rows by its matcher's grammar.
