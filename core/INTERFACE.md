# core: the program model (interface, package version 0.1.0)

Language-neutral only: a
construct enters core only if two languages can use it with the same meaning.
Ask before depending on anything not listed here.

## Toolchain

The LexLean prism-code runs (`LEXLEAN_WASM.commit` of the prism-code in
`app/host/package.json`), built natively by `tools/lexlean.sh`, with the Lean
toolchain that commit names (`leanprover/lean4:v4.32.2`): project schema
`lexlean/project/1`, language 1.2. `tools/project.py`
writes every project file from the one `lexlean init` makes.

Workspace: `lexlean-workspace.toml` at the workspace root, members
`app app/host/lexlean core facets js rust`. Import core as:

```toml
[[source_package]]
package = "core"
version = "0.1.0"
kind = "path"
path = "core"
```

Module prefix `UorXCore`. Modules:

| Module | Holds |
| --- | --- |
| `UorXCore.Syntax` | the behaviour half: values, places, CFG, calls, outcomes, natives |
| `UorXCore.Structure` | the structure half: packages, targets, modules, effects, tests |
| `UorXCore.Bits` | width-checked integer prelude (from UORust Mir); `powBy`, a power by squaring, and `pow2`, two to a width (Float's formats and every integer width use them; `pow2Unary` is the reference the checks compare it with); the decimal glyph table; `bytes`, a text's UTF-8; `earlier`/`later`, the `Ordering`s `prim compare_bytes` answers (LexLean names no `Ordering` constructor, so each is the order of the empty bytes against `nonEmptyKey`, the first decimal glyph's bytes) |
| `UorXCore.Float` | IEEE-754 on bit patterns in Nat (from UORust Prelude), any `e`/`m` |
| `UorXCore.Eval` | the one evaluator, `run` |

Checking core (from the workspace root):

```sh
python3 tools/project.py core UorXCore uor-x-core
sh tools/lx.sh core check --all
sh tools/verify.sh core          # the kernel scope, then the equation scope on the guest
```

## Behaviour (`UorXCore.Syntax`)

* `Value`: `int width signed bits` (any width; the bit pattern is the
  two's-complement repr), `boolean`, `character code`, `unit`,
  `tuple fields`, `adt name discriminant fields` (records and variants),
  `pointer Root steps`, `reference value` (to an immutable constant),
  `function path`, `closure path captures`, `text`, `uninit`.
  Floats are `int (e+m+1) false bits`, operated by `Rvalue.floatBinary e m`.
  `valueKind value` names a value's constructor as a Nat, and `intKind`,
  `booleanKind`, `characterKind`, `unitKind`, `tupleKind`, `adtKind`,
  `pointerKind`, `referenceKind`, `functionKind`, `closureKind`, `textKind`
  and `uninitKind` are each constructor's (a float's is `intKind`): a lowering
  compares `Rvalue.kind` with these, never with a number of its own.
* `Root`: `local frame base` (a frame's local) or `heap address`.
* `Place {base, projection}`; `Proj`: `deref`, `field`, `index local`,
  `constantIndex`, `downcast variant`, `subslice`, `other kind text`.
* `Operand`: `copy place`, `move place`, `local n` (the value of the
  current frame's local `n`, a place with no projection: the form a lowering
  emits for one, read without a place's walk), `value v` (a constant: the
  value itself, ready, as a lowering builds it once), `constant Const`, `context n`
  (the n-th value of the current frame's call context: Rust's generic
  layouts; free for others).
* `Const`: `function path` (a function a body names: its value is
  `Value.function path`, and the census follows it as a call) and `other
  text` (a constant the embedding does not read).
* `Rvalue`: `value`, `address place` (a pointer to a place), `binary`,
  `unary`, `discriminant`, `kind operand ty` (the operand value's
  `valueKind`, an integer of `ty`; any value, `uninit` included, has one),
  `aggregate`, `convert` (integer to integer or
  char), `floatBinary e m`, `floatNeg`, `numeric src dst` (int/float
  conversions), `repeat value count`, `allocate value` (heap cell, yields
  `pointer (heap n) []`), `native name operands`, `other kind text`.
* `Terminator`: `jump`, `switch`, `whenKind operands kind target otherwise`
  (jumps to `target` when every operand's value has `valueKind` `kind`, else
  to `otherwise`), `exit`, `unreachable`, `call Call`,
  `check cond expected payload target` (raises `payload` when cond ≠
  expected), `raise operand`, `other kind text`.
* `Call {destination, callee, args, context, target, unwind, onReturn, site}`.
  `unwind = some b`: a raise in the callee lands in block `b` of the caller,
  and the raised value is written to `b`'s `catch` place. `context` is
  evaluated when the call enters a body, whose frame keeps it; a native or
  host call has none to read and does not evaluate it.
* `Callee`: `body path`, `value operand` (a `function` or a `closure`; a
  closure's captures are passed as one leading `tuple` argument), `bound name`
  (resolved through `Program.dictionary`), `native name` (stops with
  `Outcome.native`, answered by the language, see Natives), `host operation` (an effect: evaluation stops with
  `Outcome.effect operation args`; the effects facet lists these).
* `Block {statements, terminator, catch}`.
* `Body {path, arity, locals, blank, blocks, entry, tracked}`: `blank` is
  the locals a call of the body starts from, `Eval::blankCells` of `locals`'
  length; build a body with `Eval::bodyOf path arity locals blocks entry
  tracked`, which lays it out once.
* `Program {bodies, dictionary, pointerWidth, bigEndian, globals}`.
* Unsupported constructs are explicit `other` nodes carrying the construct's
  name; evaluating one gives `Outcome.undefined name`. The coverage facet can
  scan for them statically.
* `Outcome`: `running store`, `returned v`, `raised v` (an uncaught raise),
  `effect op args`, `ub reason`, `undefined construct`, `unlinked path`,
  `aborted`, `exhausted` (fuel).

## Heap

`Store.heap : Heap {old : Cells, base : Nat, young : Cells, size : Nat}`;
`Cells` is a Braun tree indexed by address (0 at the root; odd `i` goes left
to `i/2`, even `i > 0` right to `i/2 - 1`), so reads, writes and allocation
are O(log n). A heap is two generations: the cells below `base` are `old`'s,
at their addresses, and those from `base` on are `young`'s, at their address
less `base`. An allocation (`arrayPush`) places its cell in `young` alone, so
its path never crosses the old tree: a run from a checkpoint read on first
touch reads only the old cells it uses, never those a Braun tree's path to a
fresh address passes. `heapSettled` (and `settled store`) folds `young` into
`old` (`base` becomes `size`), as App.Drive does for the store a realm is
checkpointed with: the old tree it gives is `cellsOf` the heap's cells
whatever the generations were (check `settledIsLaidOut`), so a checkpoint's
κ is a function of its cells. Use the helpers in `UorXCore.Eval`, never the
trees: `heapGet store addr : Option Value`, `heapSet store addr v : Store`
(no-op past the end), `heapAlloc store v : Allocated {address, store}` (the
address is the old size), `heapSize store`, `emptyHeap`. `Root.heap n`
addresses are unchanged.

A frame's locals are the same tree without the size, `Frame.locals : Cells`:
a frame never grows, so a local write is `cellsSet` once `cellsGet` found the
slot, and no size is rebuilt with it. `cellsOf (List Value)` lays a list out,
`cellsList cells` reads it back in index order and `cellsCount cells` is its
size (from the tree's shape, O(log² n)); the `Heap` helpers (`arrayGet`,
`arraySet` (no-op past the end), `arrayPush`, `arrayOf`, `arrayList`,
`heapSettled`) work on any `Heap`. Locals are read and written in O(log n). A called body's locals
start from its `blank` (`blankCells n`: the tree of `n` uninits shares its
equal subtrees, so it takes O(log n) nodes, laid out once when the body is
built; a call given more arguments than the body has locals lays out one of
its own, `blankFor`) and the arguments are evaluated straight into their
slots (`fillOperands`); the result equals `cellsOf` of the same list (checks
`blankCells*IsPushed`).
`Store.height` is the number of frames, kept by core as frames are pushed
and popped, so the frame at depth `d` (`Root.local d b`, 0 the bottom) is
`height - 1 - d` frames from the top: the current frame is reached at once
and an outer one by its distance, never by counting the list. A language
that changes the frames goes through `withFrames store frames` (same
height), `pushFrame store frame` or `withStack store frames height`.
A `Frame {block, statement, locals, activation}` keeps apart what a statement
changes from what the call fixed when it entered its body: `activation :
Activation {body, destination, target, unwind, onReturn, context, caller}`, so
a step rebuilds a four-field frame and shares the activation.
`withTopBody store body` gives the top frame another body (a host that keeps a
store and starts each unit there with its own entry).
The run loop (`runFrame fuel program store frame block`) holds the top frame
and its current block apart from the store: a step (`stepFrame`) gives the
frame it moved to (`Moved.advanced` within the block, `Moved.jumped` to
another, whose block is looked up once) or stops (`Moved.stop`), and the
store's own top frame is left stale meanwhile. The frame is folded back
(`withTop store frame`) only where the whole store is read or handed on: a
call, a return, a raise, a native or host call, an assignment or a read that
`placeOf` locates, and the `running` outcome of `stepStore`. A call pushes
only its caller under the entered frame (`pushAbove`) and the loop goes on in
the callee; a return lands in the caller's locals and drops the returning
frame (`returnInto`), and the loop goes on in the caller. A native's or a host
call's answer lands in the waiting frame and the loop goes on from it
(`finishMoved`, `nativeMoved`, `runMoved`), without rebuilding the store.
A statement is evaluated against the top frame it was stepped from: a place
that is one of that frame's locals under field, downcast, index and
constant-index-from-the-start projections (`stepsHere`) is read and written in its locals
directly (a call's result lands in its caller's locals the same way); a local
with no projection is read and written without building steps. A deref of one of the
frame's locals (`*l` followed by such projections) takes its location from the
pointer at once (`derefHere`, in `placeOf`), and a write through a pointer to
the same frame's local lands in its locals; any other place (a deref of a deref,
a subslice, a constant index from the end) goes through `locateSteps`. Every
path reaches the same value, so outcomes do not depend on which is taken.

A step that stays in the top frame's locals is tried first on its own:
`assignLocal` (an assignment of a `value` or `aggregate` rvalue, from
`stepFrame`) and `jumpLocal` (a `switch`, `whenKind` or `check` terminator,
from `evalTerminator`) give the frame after the step, or none when it needs
anything more: an operand or place outside the frame's locals (`placeLocal`,
`stepsHere`), a write that `assignHere` would land elsewhere, a check that
raises, or any undefined or error outcome. None falls through to the general
path, which gives the same frame whenever the local one gives one. The guest
runs both as jets (`assign_local`, `jump_local`, app/guest/src/local.rs), so
their closures are frozen by the digests app/host/program.mjs JETS pins: a
change to `assignLocal`, `jumpLocal`, `rvalueLocal`, `operandLocal`,
`operandsLocal`, `placeLocal`, `kindsLocal`, `writeProjected`, `writeDeref`,
`writeThrough`, `stepsHere`, `readSteps`, `writeSteps` (and what it calls:
`fieldsOf`, `withFields`, `setValue`, `padValues`, `uninits`, `fieldAt`,
`nthValue`, `countValues`), `scalarOf`, `switchTarget`, `reprOfValue`,
`moveTo`, `advanceWith`, `depthOf`, `cellsGet`, `cellsPut`, `cellsSet`,
`braunBranches`, `Syntax::valueKind`, `Bits::signedOf`, `signBit`, `pow2`,
`powBy`, `binaryRadix` or `sameBool` is refused until the guest is changed with it and the digests are
pinned again. Both take `localForms` (a `LocalForms`, one value of each
constructor they read and build, and each `Syntax::Value` constructor's kind),
from which the guest reads the constructors' numbers by their place in its
lists; its order is the guest's, so it changes only with app/guest.

## Host calls (resumable effects)

A `Callee.host op` call stops the run with `Outcome.effect op args store`:
`store` is the program as it stands, its top frame waiting at that call. The
host (Verdant) performs `op` and continues with
`Eval::resumeEffect fuel program store value`, which writes `value`
to the call's destination, jumps to its target and runs on with `fuel`; a
store that waits on no host call is `ub`. `Eval::pendingHost store` is the
waiting call, if any. Checks: `hostCallResumes`, `resumeNeedsAHostCall`.

## Loading bodies (`uor.load`)

A call whose body is not in the program stops with the resumable effect
`Outcome.effect "uor.load" [text path] store`. The
host fetches the body by its κ address from its store and continues with
`Eval::continueWith fuel (Eval::withBody program body) store`, which
runs the same store on against the larger program: the call is evaluated
again and now finds its body. So a program ships only the bodies it reaches
first, and the rest are loaded on demand. `run` still gives `unlinked` when
the entry body itself is missing. Check: `missingBodyIsLoaded`. A front end
that reports a missing body as `unlinked path` maps the effect back (Rust's
`observe` does).

## Natives (first-order)

Core takes no function-valued parameter (the Verdant evaluator guest has no
lambda or apply). A native operation stops the run, like a host call:

```
Outcome.native (resumption : Resumption) (call : NativeCall)
Resumption = atCall | atAssign | atReturn   -- Callee.native, Rvalue.native,
                                            --   a frame's onReturn
NativeCall {program, name, args : List Value, destination : Place,
            target : Option Nat, unwind : Option Nat, site : Option Span,
            fuel : Nat, store : Store}      -- fuel: what the run had left
Native = done value store     -- write value to destination and continue
       | resume store         -- the native already advanced the machine
       | raised value store   -- raise; from a Call it lands in its unwind
       | stop outcome
Store {frames, height, heap, state}   -- height: the number of frames;
                                      -- state: slots the language owns
```

A language answers with a plain function `call -> Native` and continues with
`Eval::resumeNative fuel program resumption call answer` (fuel is
`call.fuel`). `Eval::nativeAnswer resumption call answer` is the one step
without running on. The loop that answers is first-order and lives with the
language (`UorXRust.Natives::runTurn`, `runRust`, on `stepFrame`'s held frame) or in the app, which
dispatches by name prefix (`rust.*`, `js.*`). Core names no language's
operations. Any core helper (`readPlace`, `placeOf`, `readAt`, `writeAt`,
`finishCall`, `allocate`, ...) may be used to answer.

## Conventions

* Local 0 is the return place; arguments are locals 1..arity; a call through
  a closure puts the captures tuple in local 1.
* `switch` reads its operand as a scalar: ints by value, `boolean` true = 1 and
  false = 0, `character` by code; an arm matches by bit pattern or value.
* `whenKind` reads its operands left to right and stops at the first whose
  kind is not `kind` (the rest are not read); with no operand it jumps to
  `target`. Compare with the named kinds (`intKind`, ...): one terminator
  is a language's fast-path test on its operands' kinds.
* The bottom frame is the globals frame (path ""), holding
  `Program.globals` locals; returning into it ends the run.

## Entry

```
UorXCore.Eval::run (fuel : Nat) (program : Program) (path : String)
                   (args : List Value) : Outcome
UorXCore.Eval::runStore fuel program store     -- run on from a store
UorXCore.Eval::stepStore program store         -- one step, reads no fuel
                                               --   (a native it stops at carries fuel 0)
```

## Structure (`UorXCore.Structure`)

`Structure {name, version, namespace, created, root, packages, targets,
modules, effects, tests}` with `Package`, `Target`, `Module {path, package,
target, bodies}`, `Effect {body, operation}`, `Test {name, body,
expectsPanic}`; `Test.name` is a `String`. Facets reads these from core.

## Census (`UorXCore.Census`)

What a program needs and does, computed from its core syntax alone:

- `frontier (program) : List Rank` with `Rank {construct, blocked, bodies}`:
  every construct the evaluator does not read (`Statement.other`,
  `Rvalue.other`, `Agg.other`, `Terminator.other`, `Proj.other`,
  `Const.other`), with the bodies it blocks, most-blocking first (ties keep
  first-seen order). `undefinedSites` gives the raw `Site {body, construct}`
  list, one per occurrence.
- `hostCalls (program) : List Structure.Effect`: one effect per
  `Callee.host` call, in body and block order.
- `runTests fuel program tests : List TestRun` (core only; a language
  with natives runs its tests through its own loop, e.g.
  `UorXRust.Testing::runTests`) with
  `TestRun {test, outcome}`, and `passes : TestRun -> Bool` (returned and no
  panic expected, or raised and a panic expected).
- `lift (program) : Lift` with `Lift {bodies, lifted, residue, effects}`:
  the honesty count, in the shape of UORust's `uorust/register/1` [lift]
  table. A body is residue when it holds a construct the evaluator does not
  read, calls a body the program lacks, or calls a residue body; the rest
  are lifted. `effects` counts bodies that make host calls.

- `renderOutcome : Outcome -> String`: one text form for outcomes
  everywhere. Integers read as signed or unsigned decimal with a Rust-style
  suffix (`-5i8`, `7u32`); compound values are
  s-expressions (`(tuple -5i8 true)`, `(adt name 0 ...)`,
  `(pointer local 1 3 [0 2])`, `(closure path ...)`, `(text 5 hello)`);
  outcomes are `returned V`, `raised V`, `effect OP V...`, `ub R`,
  `undefined K`, `unlinked P`, `aborted`, `exhausted`, `running`. Text carries
  its UTF-8 byte length before it, so a reader takes exactly that many
  bytes and no escaping is needed. The format's punctuation is named once (`separator`,
  `opening`, `closing`, `listOpening`, `listClosing`, `minusSign`). It computes through `utf8_encode`, which
  Lean's kernel does not reduce, so an example of it is a closed equation the
  Verdant guest evaluates (the equation scope, tools/equations.sh).

Census's work is near-linear in the program, in three layers:

1. Extraction reads the syntax and gives strings: `undefinedSites` (one
   `Site {body, construct}` per occurrence) and `blocksCalls` (one
   `Call.path` / `Call.bound` per call target, in block order).
2. Naming (`nameOf`) pairs each string with its UTF-8 bytes
   (`Bits::bytes`), `Name {text, key}`, so each name is encoded once.
3. Analysis works on names only: `ranked` (frontier and unlinked ranks),
   `unlinkedNamed`, `residueNamed`, `liftNamed` over a `Graph {callers,
   bounds}`. Names are kept in `Index`, a red-black tree ordered by key
   bytes (`bytesOrder`, the guest's `prim compare_bytes`), so a lookup or insert
   costs the log of the index's size. Call targets resolve through one index
   of body paths and one of the dictionary (first binding wins, as
   `Eval::findBinding`). Ranks tally each site once against an index of
   constructs and an index of (construct, body) pairs, then sort with a
   stable merge sort. The residue spreads by a worklist over the reversed
   call graph (callee to callers), marking each body once.

That is O((bodies + calls + sites + bindings) log n) in all, using only
primitives the guest runs. Rendering builds one list of parts, encodes each
once and appends them pairwise in rounds (`glue`), so text costs its length
times the log of its part count.

Examples: `UorXCore.CensusChecks` (kernel-checked by `reflexivity{}`), and
`UorXCore.CensusChecks.Equations` (core/equations/), the examples whose names
are written as text (`Bits::bytes "..."`): they compute through
`utf8_encode`, which Lean's kernel does not reduce, so the Verdant guest
evaluates them (tools/equations.sh).

## Laws (`UorXCore.Laws`)

The run loop, restated so it can be reasoned about: `drive step fuel
outcome` takes one `step` per unit of fuel while the outcome is `running`,
and `runFixed fuel program store` is `drive` with `Eval::stepStore program`.
`settle earlier later` is `later` when `earlier` is `exhausted`, else
`earlier`. Proved (kernel-checked, `propext` only):

- `moreFuelKeepsTheOutcome step extra fuel outcome`:
  `settle (drive step fuel o) (drive step (plus extra fuel) o) = drive step (plus extra fuel) o`.
  Read: a run that finishes with some fuel finishes the same with more; a
  run that ran out may do anything with more.
- `steppedMoreFuelKeepsTheOutcome`: the same for `runFixed`, for every
  program. `stepStore` reads no fuel now that natives are outside it, so the
  law covers all of core. A native outcome is a finished outcome of core's
  loop; a language whose answers read `call.fuel` (Rust's MIR steps do)
  proves its own law.
- `plusIsAdd : plus extra fuel = extra + fuel`; `drive<Outcome>`: a finished
  outcome is a fixed point of `drive` for every fuel.

## Where core's numbers come from

Core fixes no width, size, depth or fuel. Every bit pattern, integer or
float, is in radix `Bits::binaryRadix` (two, IEEE 754's radix for binary
formats): powers, bit lengths, halvings and parity tests use it. A heap's
Braun tree splits each node's indices between `Eval::braunBranches` (two)
subtrees. Integer widths are the `bits` a value or type carries; float formats are the `e`/`m` of `Ty.float` and
`Rvalue.floatBinary`, and every format constant (bias, infinity, quiet bit,
precision) is computed from them. Rounding's widths are named once:
`floatGuardRoundBits` (2: the guard and round bits IEEE 754 round-to-nearest
reads below the last kept place, every lower bit folded into the sticky flag),
`floatRoundingWidth m` (the precision `m + 1` and those bits: how far
`floatAdd` aligns exactly before the smaller operand is sticky alone: `m`
and `floatRoundingSpare`, the leading bit `floatPrecision 0` and the guard
and round bits, a constant the guest's program holds folded, so a float
jet's widths cost a step or two), and
`floatQuotientShift m` (`m + floatRoundingWidth m`: `floatDiv` scales the
dividend by it so the quotient by a significand of at most `m + 1` bits keeps
`floatRoundingWidth m` bits; `floatSqrt` and `floatOfDecimal` scale the same
way). `floatSqrt`'s root is of degree `floatRootDegree` (two): it divides the
exponent by it and scales the significand by the radix to the remainder, then
by `floatRootDegree` times the rounding width, so the root keeps that width. `floatFma` aligns exactly within two precisions (its product's width)
and `floatRoundingWidth m`. `floatRound` gives zero once the rounding point
is `floatGuardRoundBits` or more above the value's top bit; `floatRem` and
`floatToNat` answer at once when the scale between operands is
`floatPrecision m` bits or more, and `floatIntegral` scales by at most
`floatPrecision m + 1` bits, whose half is above every significand. The pointer
width and byte order are the program's (`Program.pointerWidth`,
`bigEndian`). Heap and locals grow with their contents. Fuel is always the caller's. The decimal base is the length of
`Bits::decimalGlyphs`, and a digit is its place there (`renderOutcome`,
`Float::floatPowTen`). `Float::floatIntegral` takes a `Rounding` mode
(`towardZero`, `down`, `up`, `halfAway`, `tiesEven`), not a numeric code.
Census's residue worklist is bounded by the program's body count (each
body is marked at most once), its merge sort and `glue`'s append rounds
by the count of what they combine, a byte comparison by its left key's
length, and `decimal` by its argument. The kernel checks run each example with
its measured fuel: the fewest steps that finish it. A fuel above one is a named
definition (`mainSteps`, `guardedSteps`, `asksSteps`, `loadedSteps`) with one
fewer shown to exhaust (`fuelRunsOut`, `guardedFuelRunsOut`,
`asksFuelRunsOut`, `loadedFuelRunsOut`); a fuel of one is the fewest there is,
since no fuel exhausts at once.
