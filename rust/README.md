# rust: the Rust layer of uor-x

Rust enters as MIR (rustc's typed, lowered IR) and is lowered into `core`.

| Module | What it is |
| --- | --- |
| `UorXRust.Mir` | UORust's `Mir.lex.tex` (f4332bf), adapted to uor-x (fuel only in the run, worklists bounded by their data, widths from the program, floats from `UorXCore.Float`, a place that is one of the top frame's locals under field, downcast, index and constant-index-from-the-start projections read and written in its locals without locating it (`stepsHere`, `readPlace`, `storeMoving`; an assignment to a bare local is written and its frame stepped on in `assignEvaluated` itself), a `Frame` split into what a step changes (block, statement, locals) and its `Activation`, what the call fixed (body, destination, target, pinning, generics, caller, and the exposed pointers only the frame of globals gathers), lengths by `prim length`, and a run (`runFrame`) that holds the top frame and its block apart from the frames below it, as core's does: a step gives a `Moved`, `advanced` in its block, `jumped` to another, whose block is looked up once, or `stop` with an outcome, so only a call or a return rebuilds the list): the MIR syntax datatype and UORust's own fuelled evaluator, kept as the reference the lowering is checked against, and as the home of Rust's own semantics (layouts, byte encodings, transmutes, intrinsics, exposed provenance, constant pinning). |
| `UorXRust.Lower` | `lower : Mir.Program -> UorXCore.Syntax.Program`, total by structural recursion. Language-neutral MIR forms become core constructs; the Rust-specific ones become `native "rust.step"`. |
| `UorXRust.Natives` | `natives mir call : Native`, Rust's answer to a core `Outcome.native` stop (first-order, and reading no fuel); `turnAfter`, what follows one step of Rust on core's held top frame (`Eval::stepFrame`), with a native stop answered at once (`Eval::nativeMoved`) and a call of a body the lowered program lacks but the MIR program has lowered then and stepped again; it gives the next `Turn` (`step`: the program, grown, the store, the held frame and its block; `spend`: what the next unit of fuel gives; `stop`: the outcome), so the store is folded only where core folds it; `runAfter` (the run on from a step's `Moved`: one that advanced in its block steps again at once, any other becomes its turn), `runTurn` (the run from a turn) and `runRust`, the run over those turns, from the entry body alone, so a run lowers only the bodies it calls (`runFrom`: the run from a lowered program and its entry body); `observe` (core outcome back to a MIR outcome; a `uor.load` effect reads as `unlinked path`) and `evaluate`, the MIR evaluator through core; `continueWith fuel mir program store`, the run going on from a store that waited on `uor.load [text path]` once the `Mir.Body` from the store has joined both programs (`withMirBody`, `Eval::withBody`). A Mir step inside a native that misses a body stops with `uor.load` too. |
| `UorXRust.Testing` | `runOne`: a unit's `#[test]` (`Structure.Test`) run through `runRust`, read by `UorXCore.Census.passes`; the tally's session (`start`, `measure`), which lowers each fixture's own bodies once (`Lower::lower` of its `own` program) and runs every trial of it from that lowering (`runLowered`; a library body is lowered when a run calls it, and `lowerOnce` for the bodies a run loads on demand); the records `Case` (name, body, arguments) and `Fixture` (name, program, own, cases, tests) that list the fixtures. |
| `UorXRust.Smoke` | Three identity theorems on a small program, `Natives::evaluate f p path args = Mir::evaluate f p path args`, proved by `reflexivity{}` (kernel evaluation). |
| examples | Programs of several crates as κ module graphs (`<Crate>Mir/` per crate); see "Module graphs" below. |
| fixtures | Per fixture, `<Mod>Mir/` (the crate's bodies), `<Mod>Identity` (its programs and cases), `<Mod>Unit` (a unit's tests and structure) and `<Mod>Theorems` (the identity theorems and the tests that pass); `RustLibrary/` (the library bodies they reach); `RustFixtures` (every fixture, as the tally reads them). See below. |

## What lowers to core, and what stays Rust's

Lowered to core constructs: places and projections, `Use`, borrows and raw
pointers (`address`), `CopyForDeref`, integer and float binary and unary ops,
discriminant reads, tuple/array/ADT/closure aggregates (Rust closures are
tuples of captures), `IntToInt` casts, pointer coercions and subtyping casts
(identity), float ops and numeric conversions, `Goto`, `SwitchInt`, `Return`,
`Unreachable`, `Drop` (a jump: MIR after drop elaboration), calls of bodies,
of instances (generic arguments become the callee frame's `context`), of
function values and of trait-bound names, constant items (a call whose
`onReturn` is `rust.pin`), `Assert` (a `check` that raises the panic's kind),
and runtime-check flags (constants from the program's flags).

Kept in Rust (`native "rust.step"`, evaluated by `Mir`'s own semantics for
that one statement or terminator): `PtrMetadata`, exposed-provenance casts,
`Transmute` (cast and rvalue), float/int casts by `CastKind`, `Repeat`
(its count is a generic), `Statement::Global`, and every intrinsic,
layout-query, `size_of`, `transmute`, `write_bytes`, `raw_eq`, float
intrinsic, `float_to_int_unchecked` and `caller_location` call. A generic
argument travels through core as the coordinates `(body, block, index)` of
the call that wrote it, which `Natives` decodes against the MIR program.

A Rust panic is a core `raise` of the assertion kind; `observe` maps an
uncaught raise of a kind back to `Outcome.panicked`. The exposed-pointer list
lives in `Store.state`.

## Known differences from `Mir::evaluate`

None by construction for MIR programs: neutral constructs run core code that
is UORust's code, adapted to core's store, and every Rust-specific statement
or terminator runs `Mir`'s own code for that step, with frames converted both
ways. Core values MIR cannot make (heap pointers, closures) have no MIR
counterpart in `observe`. The fixtures check the claim body by body.

## Tests and structure

`uorx-mir dump [--tests] <pkg> <out>` also writes `structure.json`, the
package's `Structure` from `cargo metadata` (every resolved package, root
first, dependency edges as indices, sha256 checksums from Cargo.lock,
targets with edition and crate types). With `--tests` it dumps the test
target too and lists the `#[test]`s (should_panic read from the harness's
descriptors, ignored tests left out) in `tests.json` and in the structure.
`embed` fills the structure's modules from the bodies it embedded and
writes both files to the fixture's directory, and the unit's `<Mod>Unit`
module: its `tests` and its `Structure` term (effects are
`Census.hostCalls` of the lowered program). The theorem that each test
passes is in `<Mod>Theorems` (see `fixtures/REPORT.md`, accept).

## Fixtures

`fixtures/link.sh` writes every fixture with the front end (`../frontend`):

    uorx-mir embed <crate> <library-dir> <dumps-dir> fixtures/<fx> --src src [--link core=<dumps>]

It writes the modules straight into `src/` and the fixture's data into
`fixtures/<fx>/`; nothing reads module text back.

* `src/<Mod>Mir/B<hex>.lex.tex`: one module per body of the crate, named by its κ.
* `src/RustLibrary/B<hex>.lex.tex`: one module per library body (below).
* `src/<Mod>Identity.lex.tex`: `program` (every body), `own` (the crate's),
  `cases` (the crate's bodies and the case bodies), and per case its
  arguments `args<i>x<j>` and its case body `case<i>x<j>`.
* `src/<Mod>Unit.lex.tex`, for a unit: `tests` and `structure`.
* `fixtures/<fx>/`: `fixture.json` (name, module prefix), `bodies.json`,
  `census.toml`, `vectors.json`, `cases.json` (each case: theorem, arguments,
  body, case body path), `library.json` (the library bodies the fixture
  reaches: path, κ, module, name), and `structure.json` and `tests.json`
  for a unit.

The identity and unit modules hold no theorems. `authoring/fixtures.py`
writes the theorems, from that JSON and `fixtures/fuel.json`, and the
modules and scopes that gather them:

* `src/<Mod>Theorems.lex.tex`: per case `same<i>x<j>`, `Natives.evaluate`
  equals `Mir.evaluate` at the measured fuel; per unit test `passes<i>`, the
  test passes.
* `src/RustFixtures.lex.tex`: `fixtures : List Testing::Fixture`, one
  record per fixture.
* the three proof scopes (below), through `../tools/project.py`.

`build.sh` runs `authoring/fixtures.py`, then checks the three scopes.
With `--uorust` the front end writes UORust's own form instead;
`fixtures/check.sh` compares that with `uorust embed`'s output byte for
byte.

### Open work: running walk's bodies

walk is UORust's mir-path crate, a fixture for lifting. Nothing in it calls
its bodies with values, and the vectors give arguments to scalar parameters
only, so its 17 bodies with a non-scalar parameter stop at their first read
of an argument (the ub rows in `fixtures/REPORT.md`). Running them with real
arguments needs three things the Rust model does not have yet:

* slice and string arguments resident in memory, built in a caller's locals
  and borrowed, so iterators and pointer offsets over them work;
* a byte-level `&str`, so `str` methods (`trim`, `is_empty`) can read one;
* values built by calls, such as a `BTreeSet<String>` with members.

## Proof scopes

Like Verdant Engine's own split configs, the package has three LexLean
projects over the same `src/`:

* `lexlean.toml`, the model: `Mir`, `Lower`, `Natives`, `Testing`,
  `Smoke` (every module no fixture's data names as written for it). Its only theorems are `Smoke`'s; `lexlean verify`
  takes under a minute.
* `laws.lexlean.toml`, the model and `RustLaws`: `runAfterTurn` (the run from a
  step's `Moved` is the run from its turn), `runTurnStep` (a unit of fuel is one
  `stepFrame` and its `turnAfter`) and `moreFuelKeepsRustsOutcome` (more fuel keeps
  Rust's outcome, by induction on fuel as core's `moreFuelKeepsTheOutcome`).
  Its build root is `.lexlean-laws`.
* `fixtures.lexlean.toml`, every module but `RustLaws`: the model and the
  fixtures, with its own build root (`.lexlean-fixtures`) and lock.
  `lexlean --project fixtures.lexlean.toml verify` proves every case in the
  kernel.

`sh build.sh` writes all three and checks them, through `../tools/lx.sh`
(the LexLean prism-code pins, `../tools/lexlean.sh`).

## The tally

`node fixtures/tally.mjs [STORE_DIR]` runs every case and unit test on uor-x's
evaluator guest. A session module's κ-root (`../app/host/kappa.mjs`
`sessionModule`) starts from `Testing::start` of `RustFixtures::fixtures`,
read from LexLean's snapshot of the fixtures scope, each fixture's program
lowered once for all its trials: each case runs through
core and through UORust's `Mir.evaluate`, and again from its entry body alone
with every other body loaded on demand (`Testing::onDemand`); each unit test
runs through core. Each session step (`Testing::measure`) runs again, at
twice its fuel, every case an evaluator ran out of fuel on, until the state
stays the same. It writes `fixtures/outcomes.json` (each outcome, marking any
case where the evaluators differ) and `fixtures/fuel.json`.
`fixtures/report.py` writes `fixtures/REPORT.md` from `outcomes.json`.

## Library bodies

The bodies `--link` brings in (Rust's core, and the link's own constants) are
not a unit's. The front end writes each as its own module,
`src/RustLibrary/B<hex>.lex.tex` (`RustLibrary.B<hex>::b<hex>`, named by the
body's κ), one module however many fixtures reach it, and lists those a
fixture reaches in `fixtures/<fx>/library.json` (path, κ, module, name).
Each defines one self-contained `Mir.Body` term; its `path` is the index key
the host answers `uor.load` by.
A unit's `*Identity` module has `own`, the bodies it ships, and `program`,
the whole, which the identity cases compare against UORust's evaluator.

## On Verdant's guest

`fixtures/guest.mjs CATALOG STORE` runs every fixture case on the evaluator
guest through the rust κ-root (`tools/roots.sh STORE OUT rust` builds both)
and compares each outcome with the tally's (`fixtures/outcomes.json`): its
kind, and its detail when the tally has one. The
fixtures are those with a `fixtures/<fx>/fixture.json`. Each `*Identity`
module holds a case body per case (`case<i>x<j>`, path `uorx-case same<i>x<j>`: it calls the
case's body on its arguments as constants) and the program `cases`, the
unit's own bodies with those, so every case runs as a test of no arguments;
library bodies load from the κ store as the run asks. The units' values
are packed from LexLean's snapshot of the fixtures project, and LexLean reads
each answer back (`app/host/unit.mjs`, `app/host/model.mjs`). A body is data: a
float literal is its bit pattern, correctly rounded as IEEE 754 defines it,
which the front end computes (`frontend/src/mir/float.rs`). It exits 1 when any case differs from the tally or a
unit traps. A unit's own tests (`fixtures/<fx>/structure.json`) run with
them, each expecting a panic or not, and each must pass exactly when the
tally's does. All 209 identity cases and accept's 6 unit tests give the
tally's outcome.

## Module graphs

A program of several crates runs from a graph of κ modules, one per crate,
linked by κ (`../app/host/modules.mjs`). `examples/` holds cargo workspaces
of such programs; `examples/shapes` is three no_std crates: `measure` (a
trait, generic functions that call it at their type parameter, a generic
struct with a method and a generic impl of the trait for it), `shapes`
(measure's trait implemented for its types, measure's generics called from
it) and `app` (its own implementation of the trait, measure's generics at
shapes' types and its own, and `#[test]`s whose panics are raised in
measure or shapes).

* `node examples/graph.mjs embed WORKSPACE [CORE_DUMPS]` reads the workspace
  through `cargo metadata` (its entry: the one member no other member
  depends on; its crates: those the entry reaches, each after the crates it
  depends on), dumps each crate's MIR (the entry's with its tests) and
  embeds them together, `uorx-mir modules` (`frontend/src/graph.rs`): each
  crate is linked as a library (as core is) with core and the crates before
  it, so every body path is qualified by its crate's name
  (`measure::pick`, `app::tests::floors_add`) and a call into another crate
  names the path that crate's module defines. It writes each crate's bodies
  to `src/<Crate>Mir/B<hex>.lex.tex`, the core bodies they reach to
  `src/RustLibrary/`, and `modules.json` (per crate: its bodies, its imports
  from cargo's resolve, the library bodies it reaches; the program's
  parameters from the entry's `target.toml`; the entry's tests, qualified)
  and `structure.json` beside the workspace. `fixtures/link.sh` runs it for
  every workspace after the fixtures, so RustLibrary holds what both reach;
  `authoring/fixtures.py` keeps those modules out of the model scope.
* `node examples/graph.mjs run CATALOG STORE [WORKSPACE...]` stores each
  crate as a `uor-x/kappa-module/2` (its bodies packed from LexLean's
  snapshot of the fixtures project, each body's `loads` the paths its MIR's
  `Callee.body`, `Callee.instance`, `Callee.constant` and `Const.function`
  name in the IR), links the modules from the entry against the catalog's
  rust library (RustLibrary's index is the base), and runs the entry's
  tests on the guest as one unit whose program holds no body: each test's
  body and all it reaches load from the graph. Each test's verdict is
  compared with `cargo test`'s on the same workspace (libtest's JSON
  events). `tools/roots.sh` runs it after `fixtures/guest.mjs`.

A trait's method called at a generic type (`<T as Measure>::measure` in a
generic body) is resolved per instance, as rustc monomorphizes it
(`frontend/src/embed.rs` `monomorphize`). A body that calls such a method
at its generic parameters, or calls a body of that kind at bindings naming
them, is open: its own term leaves the call to the dictionary
(`Callee.bound`), and each call that reaches it at bindings no parameter is
left in calls its instance, keyed by the body's path and the bindings
(`app::measure::times::<Pair<shapes::Rect>>`), whose term is the open body's
with each such call resolved at those bindings to the body that answers it
(`<shapes::Rect as Measure>::measure`'s) or to that body's own instance. An
instance is a κ body of the crate that calls it, made only where it
resolves a method, itself or through an instance it calls; its generics
are the open body's slots, so its callers supply what they would to the
open body. The example's `times`, `larger` and measure's generic impl of
`Measure` for `Pair<T>` run this way.
A trait's provided method called at a type parameter (`<Self as
PartialOrd>::lt` in `Ord::min`) is resolved per instance too, since an
impl may define its own: `<u32 as Ord>::min` calls `Ord::min::<u32>`,
whose `lt` is `u32`'s.

Still open: associated constants at a parameter (`<T as Trait>::C`), a
trait's method as a function value at a parameter, `dyn` calls through a
vtable, instances shared across crates (types print per crate, so an
instance's κ depends on its caller), a library type printed by a
re-export (`std::slice::Iter` for `slice::iter::Iter`, which leaves
`<&[u32] as IntoIterator>::into_iter` unlinked), and alloc's bodies
(`BTreeSet::new`), which no fixture links.

A static is named by its key, its crate's path for it
(`Statement.global "measure::UNIT"`), so each crate's statics keep their
own identity wherever its bodies are linked. The program lists the statics
its bodies hold (`Program.globals`, from each body's own: a fixture's from
its bodies, a graph's from every crate's and the library bodies they
reach), and a static's place in the frame of globals is its index there
(`Mir.globalIndex`). The example's three crates each hold one.

## Fuel

Only the run reads fuel: one unit per `stepFrame` and its `turnAfter`, as one per step of core's `stepStore`. Mir's own worklists
(transmute's encode and decode, pinning a constant, a Location's text) are
bounded by their data: a layout's weight (`Mir.layoutWeight`, arrays counted
by their length) and a value's size (`Mir.valueNodes`); a constant that
refers to itself is `ub`. So a native answer reads no fuel, and Rust's run is
one step driven by fuel, the lowered program growing as the run calls, which is what `RustLaws` proves.

## No chosen numbers

Every bound comes from the input or from a named, typed source:

* A fixture program's `pointerWidth`, `bigEndian` and checks
  (`overflowChecks`, `ubChecks`, `contractChecks`) come from its dump:
  `uorx-mir dump` records rustc's target and the build's flags in
  `target.toml`, and `embed` carries them to `vectors.json` as `program`.
  `embed` refuses dumps that record no data layout. Its `globals` are the
  statics its bodies hold.
* An intrinsic's result width is its signature's: ctpop, ctlz, cttz and
  compare_bytes write an integer as wide as the local the call writes
  (`Mir.resultWidth`). Facts of Rust and Unicode the evaluator reads are
  named: `Mir.byteBits` (a byte is a u8), `byteValues`, `charBytes` (a
  char is 4 bytes), `scalarMax`, `surrogateFirst` and `surrogatePast`
  (Unicode scalar values), `vtableSizeEntry` and `vtableAlignEntry`
  (rustc's common vtable entries: drop, size, align). Lowered generic keys take the program's `pointerWidth`.
* LexLean's `[limits]` are the widest values LexLean reads (an i64), written by
  `../tools/project.py` from the project `lexlean init` makes: no scope is
  bounded by a size of ours.
* Each case's fuel is measured. `fixtures/tally.mjs` runs every case on the
  guest, doubling from `Testing::firstFuel` until no evaluator is exhausted,
  and writes
  `fixtures/fuel.json`; `authoring/fixtures.py` states each theorem with
  that fuel, and leaves out a case not yet measured. Core's
  `steppedMoreFuelKeepsTheOutcome` makes more fuel give the same outcome.
  Order: `fixtures/link.sh`, `build.sh`, `fixtures/tally.mjs`, `build.sh`
  (the theorems get the measured fuel), `fixtures/report.py`.

## Bodies on demand

A unit need not carry the library bodies it calls. `runRust` stops with
core's `Outcome.effect "uor.load" [text path] store` at a call whose body it
lacks; the host finds the `Mir.Body` for `path` through the library index
(`fixtures/<fx>/library.json`; a body's κ is BLAKE3 of the term's bytes) and answers by adding
it to both programs and going on with `Natives.continueWith fuel mir program store`. A path the index lacks is
answered `unlinked`. `fixtures/tally.mjs` checks this on every case.
