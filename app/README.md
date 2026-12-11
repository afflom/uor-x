# uor-x app

The app turns one *unit* (a program and the manifests around it) into the facets `facets/`
defines. It is uor-x's one entry point: `App.Holo` is a Prism text application whose `dispatch`
is `App.Export.run`, built by prism-code into one holo per language and run by Verdant. Nothing
else runs uor-x.
How Verdant, prism-code and uor-x fit together is in [docs/runtime.md](../docs/runtime.md).

## Request

`run` reads its request as one line, a newline, then a unit container. A request with no newline
is a media type alone, answered for an empty unit.

| First line | Answer |
| --- | --- |
| *(empty)* | the list of facets and their media types |
| `text/x-lexlean;facet=behaviour` | the program as a LexLean module of `UorXCore.Syntax` terms |
| `text/tab-separated-values` | the coverage frontier, one row per blocked body |
| `text/spdx` | an SPDX 2.3 tag-value document from the unit's lock files |
| `text/x-lexlean;facet=effects` | host effects as `Foundation.Sec::Asset` rows |
| `text/x-lexlean;facet=vectors` | the unit's tests as acceptance vectors |
| `application/zip` | a BagIt 1.0 bag (RFC 8493) holding every facet above |
| `test <name>` | `pass ` or `fail ` and the outcome of running that test |

Any other media type is refused with
`refused: no facet has media type X; an empty request lists the facets`, and bytes that are
not a container with `refused: the unit is not a uor-x unit container`. These three answers are
the holo's acceptance vectors (`App.Holo::vectors`).

## Unit container

`uor-x-unit 1\n`, then records `<tag> <byte length>\n<payload>\n`:

| Tag | Payload |
| --- | --- |
| `name` | the unit's name |
| `language` | `core` (a `UorXCore.Syntax::Program`), `rust` (a `UorXRust.Mir::Program`, lowered by `UorXRust.Lower`), `javascript` (a `UorXJs.Js.Syntax::Script`, lowered by `UorXJs.Js.Lower`), or `none` |
| `program` | the program, packed |
| `structure` | a `UorXBase.Structure::Structure`, packed |
| `tests` | a `(List UorXBase.Structure::Test)`, packed, that replaces the structure's tests |
| `manifest` | `<path>\n<content>`: Cargo.toml (the unit's own first, then any dependency's), Cargo.lock, package.json, package-lock.json, yarn.lock, pnpm-lock.yaml, tsconfig.json |
| `fuel` | evaluation fuel, in decimal (default: the length of the unit's own records plus one; `body` and `absent` records, which the host adds as a run asks, do not count) |

A value is packed by its type, so it carries no names: a natural number as unsigned LEB128, bytes and a
string as their length and bytes, a choice among constructors as the constructor's position and its fields, a
structure as its fields in order, a list as its length and items. `App.Decode.*` reads it back, each value once,
with no text to scan and no name to look up. The decoders, facets' printer and the layout the host packs by
(`host/packed.json`) are generated from the types as LexLean's semantic snapshot gives them
(`tools/gen_codecs.py`; `tools/codecs.sh` regenerates them all). The host packs a unit's values from LexLean's IR of
its definitions (`host/packed.mjs`), with each definition a value names in its place, so it never reads LexLean
text and the guest resolves no name.

## One evaluator, and one module that names the languages

`UorXCore.Eval` is the only evaluator. A language step stops the run with `Outcome.native`, and
`App.Drive` resumes it with the answer `App.Language::answer` gives (`Eval::nativeMoved`, then
`Eval::runMoved`: `Eval::resumeNative` without its layer, as every native round pays it):
`rust.*` from `UorXRust.Natives::natives`, `js.*` from `UorXJs.Js.Runtime::step`, and nothing for a
bare core unit. No function value crosses a module, so the evaluator guest runs all of it.

`App.Language` is the only module that names a language: its `Language` tag, `load` (through
`App.Load.Core`, `App.Load.Rust` and `App.Load.JavaScript`) and `answer`. It reads every language.
`App.Language.Core`, `.Rust` and `.JavaScript` are the same module for one root each, and
`host/roots.mjs` links the one a root needs in its place, in the snapshot (`host/model.mjs` substitute). A unit in a language its root does not
read is refused with `refused: this uor-x holo does not read a <language> program`.

## Modules

| Module | Role |
| --- | --- |
| `App.Read.Json`, `App.Read.Toml`, `App.Read.Yaml` | JSON (and lenient JSONC), TOML and the YAML subset lock files use |
| `App.Read.Cargo`, `App.Read.Npm`, `App.Read.Yarn`, `App.Read.Pnpm`, `App.Read.Tsconfig` | manifests and lock files to a `Structure` |
| `App.Read.Index` | a balanced search tree over byte keys (`prim compare_bytes`), built once by a stable bottom-up merge sort, which every lock reader resolves its dependencies in |
| `App.Model` | a unit (`Source`) and the structure its manifests and program give, with every manifest that does not parse (`reading`) |
| `App.Bodies` | the library bodies a session holds, lowered, by path (a body sent again is decoded for its path and not lowered again) |
| `App.Container` | the unit container: its records, `prepare` and `unitOf`; a load reply (`reply`) and the unit it grows (`grown`) |
| `App.Load.*` | a unit's program read and lowered: core, Rust MIR, JavaScript |
| `App.Language` | the language tag, `load`, `more` (the unit a load reply grows) and `answer`; `.Core`, `.Rust`, `.JavaScript` for one root each |
| `App.Session` | a session's state: its bodies, the realm a prelude leaves, and the request that waits on a load reply (`Waiting`) |
| `App.Drive` | the one drive loop over `Outcome.native` (`driveOn`, ending in the state a run stops in, which `continued` takes up again), `runTests`, and the library loads a run stops on (`loads`, `loadAnswer`, `settled`) |
| `App.Generate` | `generate mediaType unit runs`, the dispatcher, `testsOf` (the tests a request runs) and `answer` |
| `App.Bundle.*` | CRC-32, SHA-256/512, stored ZIP and the BagIt bag |
| `App.Decode.Packed` | reads a packed natural number, bytes and string; `Core`, `Structure`, `Mir`, `Js` are the generated typed decoders |
| `App.Export` | `run`: a request to its answer; `step`, the same in a session, which keeps the unit it read and the runs a request stopped at a load, continues them when the next step is the load reply that brings the bodies (`answerReply`), and once the request is answered keeps the realm and the bodies it lowered, and nothing else of it (`App.Session::answered`) |
| `App.Holo` | the text application: `dispatch` and its acceptance vectors; it states no request, response or allocation bound |

## Manifests and lock files

`App.Model::reading` reads the unit's manifests to a `Structure` and the list of manifests it could not read
(`Facets.Spdx::Unread`: the path and the grammar it does not parse as). The SPDX facet writes that list as its
`DocumentComment`, so a manifest that fails to parse is reported, never read as empty; the packages it would
have named are not listed. Each format is read by a LexLean model of its own grammar:

| File | Reader | Grammar |
| --- | --- | --- |
| `Cargo.toml`, `Cargo.lock` | `App.Read.Toml`, `App.Read.Cargo` | TOML v1.0.0; Cargo's lock file `[[package]]` tables. The first `Cargo.toml` is the unit's own; each locked package's licence is the `package.license` of the carried `Cargo.toml` whose `package.name` and `package.version` are its own (a workspace member's manifest may inherit its version). A unit carries a dependency's manifest as one more `manifest` record (`host/unit.mjs --manifest`, under any path, such as `vendor/<crate>/Cargo.toml`). |
| `package.json`, `package-lock.json` | `App.Read.Json`, `App.Read.Npm` | RFC 8259. Lock files v2 and v3 by their `packages` map; v1 by its `dependencies` tree, each entry at `node_modules/<name>` under its parent's path, its `requires` its dependencies, which resolve as Node resolves them, from the entry's own `node_modules` up. |
| `yarn.lock` | `App.Read.Yarn` | yarn 1's lock file grammar as its parser (`src/lockfile/parse.js`) reads it: `#` comments, two-space indentation levels, quoted strings (JSON's), numbers, `true`/`false`, bare words, and an entry's keys joined by `,`, kept as one key `a, b` as yarn 2 writes it. A file that grammar refuses is read as YAML, as yarn 1 itself falls back, which reads yarn 2 and later's lock files. An entry's packages are its specs (`name@range`), a dependency resolves to the entry naming `name@range` or `name@npm:range`, and the root workspace (`@workspace:.`) and `__metadata` are not packages: the root is `package.json`. |
| `pnpm-lock.yaml` | `App.Read.Yaml`, `App.Read.Pnpm` | pnpm's lock file formats 5.x, 6.0 and 9.0 (pnpm/spec, `lockfile/`): `/name/version_peers` keys before 6.0, `/name@version(peers)` in 6.0, and `name@version` with `snapshots` in 9.0. A dependency resolves to the first key of `/name/ref`, `/name@ref`, `name@ref` and `ref`; `link:` references are workspace links, not packages. |

Every reader resolves a dependency by key in one `App.Read.Index` tree built from the lock's keys (a sort, then a
tree built from the sorted keys, the first entry of a key kept), so reading a lock of n entries takes O(n log n)
key comparisons, not one scan of the lock per dependency. A Cargo.toml's licence is found the same way, by
`name version`.

A quoted string (JSON's, TOML's basic strings, YAML's single-quoted scalars) is read as the slices of its
escape-free runs and its decoded escapes, joined once by `Facets.Text::join`, so no reader copies the text it
has read so far once per byte.

`App.Read.Yaml` reads the YAML 1.2 that pnpm and yarn write (js-yaml's block output): block mappings by
indentation (spaces only, YAML 1.2 6.1), block sequences of scalars (also at their key's indentation), plain,
single-quoted (`''` escapes a quote) and double-quoted scalars (the JSON subset of YAML's escapes), one-line flow
mappings and sequences, `#` comments and a leading `---`. A plain scalar is resolved by the core schema's
`null`/`~` and `true`/`false`; any other is its text. Anchors, aliases, tags, block scalars, multi-line scalars,
complex keys and a second document are refused, so a file using them is reported, not misread.

## Building and running

```sh
cd app/host && npm install && cd ../..    # prism-code (host/package.json pins it), the runtime Verdant Engine vendors
sh tools/roots.sh /tmp/uor-x-kappa /tmp/uor-x-roots   # κ objects and a root per App.Language variant
node app/host/convert.mjs app/host/examples/workspace.plan.json OUT.zip \
  --catalog /tmp/uor-x-roots/catalog.json --store /tmp/uor-x-kappa
python3 app/host/check-bag.py OUT.zip
```

uor-x is not packaged. Every definition it runs is a κ object in the store, and each language has a
κ-root that names the pinned evaluator guest, the application and its entry (`host/kappa.mjs`, design
in `docs/kappa-root.md`). An object is a definition together with any definitions it calls that call
it back. It names every object it calls by κ, so the objects form a Merkle graph and a change
re-addresses only what rests on it. LexLean takes the semantic snapshot of app/, which holds every member
it imports, and `host/roots.mjs` stores the objects each language's application reaches and its root,
opens the root and replays its acceptance vectors. Then it runs real units of the root's languages
on the guest (`host/check.mjs`, units in `host/examples/checks.json`; the `JsTrue` unit,
`host/lexlean/src/JsTrue.lex.tex`, is the syntax of `host/examples/js-true/one.js`), loading library bodies as the
runs ask for them. Each unit's vectors answer is a LexLean module, and LexLean reads it back
(`host/model.mjs` vectorsOf, in the host's own project `host/lexlean`). `catalog.json` names a root only if every check passes, and otherwise
`tools/roots.sh` exits 1 and says why. Its languages are App.Language's variants (`App.Language.Core`, `.Rust`,
`.JavaScript`), read from the snapshot. When the catalog has a rust root it then runs every Rust fixture case on it and compares each with the tally (`rust/fixtures/guest.mjs`). When the guest traps,
`host/reference.mjs` answers the same request on prism-code's reference evaluator, to compare with.
`host/profile.mjs CATALOG STORE PROFILE_GUEST UNIT` shows where a run's steps go, by function, on the
profiling guest that `tools/guest.sh profile` builds.
The guest is uor-x's own (`guest/`, built by `tools/guest.sh`, pinned by κ in `host/program.mjs`):
prism-code's evaluator guest with integers as wide as their values, so Js.Number's exact powers run.
All three roots pass. `tools/roots.sh` prints each root's κ, the objects it reaches and its vectors:

| Root | Reads |
| --- | --- |
| `uor-x-core` | core units |
| `uor-x-rust` | core and Rust units |
| `uor-x-javascript` | core and JavaScript units |

Objects that more than one root reaches are stored once (most of core's objects are in all three). The
libraries are separate: Rust's bodies and JavaScript's prelude functions, loaded only by the runs that reach
them. A unit loads only the objects its language's root reaches: a Rust unit never
reads a JavaScript object.

A root is made after its objects are compiled by `host/program.mjs` (prism-code's `encodeProgram`, with constants
as long as their values), each function to a position-independent code object stored by κ, and it names the
skeleton program (every function's signature and its code's κ, no code), the names only tools read (functions',
constructors' and fields') and the evaluator guest linked with the skeleton for each world it serves (uor-x's on-demand worlds, `host/link.mjs`), so a change to
the encoding or the link is a new root. `host/verdant.mjs` opens the root a unit's language needs, checks the guest
it names against its κ, and runs it as prism-code's runtime runs a guest: when a run first calls a function, the
guest stops, and the host reads that function's code object, checks it against its κ, places it at the ends of the
guest's tables and resumes (`host/kappa.mjs` openRoot). A run reads only the code it reaches. A guest with every
function linked, for a stock Verdant runtime, is made from the same code objects when asked for (`stockGuest`).
`host/ondemand-test.mjs CATALOG STORE` checks that every root's on-demand runs answer as that stock guest does. A
session's checkpoint is κ objects too: the host splits the state at the realm heap's cells, each core data value (an
object a cell holds), each core tuple (the nodes of an object's property trie), the nodes of the shelf the session
keeps its lowered library bodies on and each body (`host/state.mjs`), by a value's own type wherever it is, so a
state's κ is a function of its content; the guest reads a fragment when a run first looks into it (`holo_needs`).
`host/fragments-test.mjs CATALOG STORE` checks runs from the split checkpoint against runs from the whole one, and
that the same content split again, however much of it is held elsewhere, has the same κ. Every answer is kept by κ, under the κ of everything it is a function of: the guest, the checkpoint, the
library, the bodies sent first and the request (`host/kappa.mjs` keyOf, runOf).
A conversion already made is read back, not run again (3.8 s, and 0.5 s from the store). Library
bodies (Rust's core and std) are κ objects too. A unit carries only its own bodies. When a run reaches
one it lacks, the answer is `load: <path>...`. The host (`host/library.mjs`) finds each path in the
language's library index, which the catalog names under `libraries`, and asks again with the bodies
appended as `body` records. A path the index lacks is appended as an `absent` record and runs as
`unlinked`. A session is sent only the records a round adds, as a load reply (`uor-x-load 1\n` and the records), and continues the runs the last round stopped (design in `docs/kappa-root.md`). Rust's library is the RustLibrary modules of its fixtures
project, and JavaScript's the `Js.Library` module the front end writes from the prelude, each read through
LexLean. `host/unit.mjs` assembles a container from LexLean modules (by name, in a workspace member's
project) and manifests. `--structure-json FILE` takes the front
end's `structure.json` (`uorx-mir dump`). `host/convert.mjs` converts a plan one unit at a time
and writes one bag with `data/<unit>/<media type>`. `host/examples/workspace.plan.json` converts
three units of this workspace into one bag (the `convert.mjs` command above writes it). The `accept` crate's six
tests all pass there as vectors, on the guest. `host/bag.mjs` writes the same stored ZIP as
`App.Bundle.Archive`. `host/same-bag.mjs` rebuilds a holo-made bag on the host and compares the
bytes, and `host/check-bag.py` checks a bag's CRCs, `bagit.txt`, manifests and `Payload-Oxum`.

## What is proved, and what is tested

Evaluated on the guest, in each member's equation scope (`tools/equations.sh`): every closed equation that only
computes, such as `Facets.Text`'s UTF-8, decimal and search facts, and in app each reader, decoder and bundle step
on small inputs (`app/equations/`), the CRC and SHA widths, and routing: every facet's spelling is non-empty and parses
back to it (`App.Generate.Equations`), and an unknown media type is refused.

Proved by Lean's kernel, in each member's `lexlean verify`:
* an empty request lists the facets (`lists_the_facets_on_an_empty_request`, for any language, cache and unit);
* the drive loop keeps a finished outcome (`App.Drive`);
* the facts that hold by structure, induction or arithmetic rather than by computing on text.

Tested, by running on the evaluator guest: the holo's acceptance vectors, and the example bag.
That bag holds SPDX for the Rust front end's `Cargo.lock` and `js/package-lock.json`, and the
`accept` crate's tests as passing vectors.

## Checking a member

`src/**/*.lex.tex` is the source: edit it directly, except `App.Decode.Bits`, `.Core`, `.Structure`, `.Mir`
and `.Js`, which `tools/codecs.sh` writes. Text is written as text, `(UorXBase.Bits::bytes "...")`; only byte data that is not
text (ZIP signatures and archives, digests, CRCs, the NUL separator of `App.Model`) is written in hex (`0x...`). A fact
that computes through text is an equation check, not a kernel theorem.

```sh
python3 tools/project.py app UorXApp uor-x-app base=base core=core facets=facets js=js rust=rust
sh tools/lx.sh app check --all
sh tools/verify.sh app                                     # verify, setting the axiom policies LexLean observes
```

### Equation checks

A fact that only computes, a closed equation (or a `/\` conjunction of them) proved by `reflexivity{}` or
`decide{}`, is evaluated on the Verdant guest, not reduced by Lean's kernel: Verdant is uor-x's runtime, so what the
guest computes is what is checked (Lean's kernel cannot reduce `prim utf8_encode`, for one, and need not). Such a
theorem lives in the member's equation scope:

* `MEMBER/equations/<Module/Path>/Equations.lex.tex`, the module `<Module>.Equations`, which imports the module it
  states facts about. Its theorems keep the shape they had in `src/`, with names qualified (`Facets.Text::utf8`)
  and no `axioms` field: `theorem{ name: ..., parameters: [], statement: (lhs = rhs), proof: reflexivity{} }`.
* `MEMBER/equations.lexlean.toml`, which `tools/equations.sh` writes (`python3 tools/project.py --equations MEMBER`)
  before every use, so it is not committed: the member's project with `equations/` as a second source root and its
  modules as the entrypoints. LexLean checks it
  (types, elaboration, linked IR; `check` runs no Lean), and nothing kernel-verifies it.
* `sh tools/equations.sh MEMBER [STORE_DIR]` checks the scope and runs `host/equations.mjs`: each theorem's
  statement, from LexLean's snapshot, becomes a κ-root whose session's initial state is the list of its equations'
  sides. Its objects are stored by κ as the language roots' are, it folds no call at link, so the guest evaluates
  every side, and its state is kept by κ under the root's guest, so an unchanged theorem is not run again. The guest writes
  each distinct value of a state once (`guest/src/state.rs`), so an equation holds when its sides are one value.
  Every equation whose sides differ is listed with both values (`host/term.mjs` value), and a statement that is
  not closed, not an equation, or not proved by computing is refused by name.

`sh tools/verify.sh MEMBER` verifies the kernel scope, then, when `MEMBER/equations` exists, runs the equation scope.

## Where every number comes from

No bound, size, width or fuel in facets, app, the host or the tools is a number chosen here.
Each one is derived from the input, or comes from a named source:

* **Bytes and digits.** A byte is named by its glyph, `(Facets.Text::code (UorXBase.Bits::bytes "{"))`. The byte range is the length of
  `Text::everyByte`, and `byteAt`'s past-the-end answer is `noByte`, the first value past it. The decimal and hex bases are the
  lengths of `decimalGlyphs` and `hexGlyphs`, and a digit's value is its place in them. Base 64 (`App.Read.Npm`) uses
  its alphabet the same way: its quantum and split come from the byte range and the alphabet's length.
* **Lock files.** A yarn 1 indentation level is the width of its two-space unit (`App.Read.Yarn::level`, the
  bytes `"  "`), and pnpm keys packages `name@version` from the lock file version the spelling `6.0` names
  (`App.Read.Pnpm::slashKeyed`). Every reader's fuel is its source's length plus one: each step reads at least
  one byte, line, token or entry of it.
* **Unicode.** `Text::utf8` derives RFC 3629's lead markers, continuation unit and length thresholds from the byte
  range alone. `\u` and `\U` escapes are read as `Text::shortEscape` and `longEscape` spell them, and the UTF-16
  surrogates are written as the spec writes them (`hexOf` of the bytes of `D800`). Offsets past a matched token are that token's length.
* **Fuel.** A unit's default fuel is the length of its own records plus one (`App.Container::ownLength`): the library
  bodies a run loads are not the unit's, so loading one never changes its fuel. A unit can state `fuel`. More fuel
  never changes a finished outcome (core's fuel law), so a check unit states none: `host/check.mjs` leastFuel
  measures the least power of two under which it passes (doubling from 1 while a test still gives the response it
  gives with no fuel), and keeps it by κ of the root, library and unit in the store.
* **The holo.** `App.Holo` states no request, response or allocation maximum: a request is as long as it is, and
  `run` reads its lengths from the request itself (the first newline, then each record's stated length).
* **Bundles.** `App.Bundle.Crc` reads a byte's bits from the byte range (`Text::byteCount`), and derives CRC-32's
  reflected polynomial and its width from the generator polynomial as ISO 3309 writes it (its exponents,
  `x^32 + x^26 + ... + 1`); a theorem checks that its `UInt32` register holds exactly that degree. `App.Bundle.Digest` takes FIPS 180-4's word size, rounds and rotation
  amounts (its `Spec`, one per hash), checks that its `UInt64` word holds SHA-512's, and derives the round constants and initial hash values as §4.2.2, §4.2.3,
  §5.3.3 and §5.3.5 define them: the fractional bits of the cube and square roots of the first primes. Block and
  length-field sizes are the spec's word counts (16 and 2) times the word's bytes. `App.Bundle.Archive` writes each
  ZIP field at APPNOTE.TXT's width: a 4-byte field is the CRC-32's width, a 2-byte field half of it and a ZIP64
  8-byte field twice it. A count, size or offset its field cannot hold is all ones there, with its value in
  APPNOTE's ZIP64 records (4.3.14, 4.3.15, 4.5.3), as `host/bag.mjs` writes them, so no archive is too large for
  the format. Versions are APPNOTE's (4.4.3: 1.0, and 4.5 for ZIP64), written major times the decimal base plus
  minor; the date is the DOS epoch, 1980-01-01, the first month and day above the day field's 5 bits (MS-DOS's
  date layout).
* **A unit with no program.** A `none` unit's empty program states pointer width 0: it has no target, and no
  pointer to size.
* **LexLean.** `tools/lexlean.sh` builds the LexLean commit prism-code pins (and so its Lean toolchain).
  `tools/project.py` writes each project from the one `lexlean init` makes. LexLean requires every `[limits]` key
  (no hidden defaults, its SPEC 10.2), so each is set to the widest integer TOML holds (64-bit signed, TOML 1.0):
  no model is bounded by a size of ours, only by its own fuel.
* **The guest.** `app/guest` holds integers as wide as their values. Its other numbers are the target's or a
  spec's: positions and counts are `usize` (`try_from`, so one past every address is `none`, not a trap), the
  allocator's classes are `usize::BITS + 1`, its least block `size_of::<usize>()`, its page WebAssembly's, and so is its
  Rust stack, one page (`tools/guest.sh`, from `host/link.mjs` PAGE: the machine's stacks are in the heap); the
  fixed widths are the Rust types' `BITS`; SHA-256/512's block and length-field sizes are FIPS 180-4's.
* **The formats.** `guest/format.json` is the one source of the program's and the state's numbers: their magics,
  the program's word layout (a word is a `u32`), its node kinds, built-in constructor tags, result types and
  primitives (prism-code's `GUEST_PRIMITIVES`, which `host/program.mjs` checks, then uor-x's own), and a state's
  value kinds, each numbered by its position. `guest/build.rs` makes the guest's constants of it; `host/program.mjs`
  reads it and numbers a model's own constructors after the guest's built-in tags.
* **States.** `host/state.mjs` reads a session's state as `guest/src/state.rs` writes it: its magic and kinds
  (`guest/format.json`), SHA-256's digest length, the κ's digest length (`skeleton.bytes`) and LEB128's seven bits a
  byte. It splits a state into fragments by a value's own type alone (the constructors and structures it names, never a
  size, nor what holds the value), and
  `host/equations.mjs` reads a whole one. An equation is bounded by
  nothing of ours: its sides run on the guest to their end.
* **Reading a module.** `host/model.mjs` reads a module an answer carries in a LexLean scope of its own process
  (`tools/project.py --beside`), so no reader waits on another, and nothing is timed.
* **Core.** Core fixes no width, size or fuel: widths and float formats are the program's types, the decimal
  base is the length of `UorXBase.Bits::decimalGlyphs`, every bit pattern's radix is `Bits::binaryRadix` (IEEE 754's
  radix for binary formats), a Braun tree's branching is `Eval::braunBranches`, and its checks run with measured fuel
  (core/INTERFACE.md).
* **Runs.** `tools/verify.sh` runs until LexLean reports nothing but axiom policies to set, with no clock. The policies
  it tries are the sets of Lean's standard axioms as prism-code names them (`STANDARD_AXIOMS`), and each round tries
  one more per refused declaration (`tools/axioms.mjs`), so there are at most as many rounds as such sets.
* **ZIP.** `host/bag.mjs` writes and `host/same-bag.mjs` reads each record from a field-and-width table laid out as
  APPNOTE.TXT does, so every offset is a sum of widths. A field a value overflows is all ones, with its value in
  APPNOTE's ZIP64 records, so no bag is too large for the format.

