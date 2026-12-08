# js: JavaScript and TypeScript on the uor-x core

A second, very different language lowered into the same `core` program
model, run by the same evaluator Verdant runs, and checked against a real
engine.

## Result

- **core stayed language-neutral.** Everything JavaScript needs from core
  is asked for in language-neutral terms (table below). There is no
  JavaScript-specific constructor, name or rule in `core/src`.
- **The differential corpus agrees with node.** 181 programs: **all 172
  that the model runs agree** with node byte for byte, and the 9 that use
  regular expressions are refused, as expected (`corpus/refused.tsv`). What TypeScript's ES5 emit used to lose
  (temporal dead zones, `new` on classes and arrows, decorator order) is put
  back by `frontend/faithful.mjs`. The comparison fails on any difference
  not listed in `corpus/differences.tsv`, which is now empty.
- **Programs of many modules run as κ module graphs.** Each file compiles
  to κ objects of its own and a program runs by loading them through a
  linked graph whose imports resolve by κ (below, "Modules"). The 9
  module examples (`corpus-modules/`) agree with node: 8 run, 1 dynamic
  `require` is refused, as expected.
- **`lexlean verify` passes** for the package with core.
- **No model limits remain in the corpus.** Fractional exponents (fdlibm
  `pow`), Unicode case mapping and normalization, `localeCompare`,
  `toString(radix)`, JSON, Date, Map/Set, Symbol, iterators,
  generators and Promise/async all run in the model.
- **No regular expressions.** uor-x carries no regex engine and no regex
  tables. A regex literal, any use of `RegExp`, and `String.prototype`
  `match`, `matchAll` and `search` are refused: the run stops with
  `undefined regular expression` (the front end's `unsupported` node,
  lowered to the native `js.unsupported`). `replace` and `replaceAll` take a
  string to search for (`prelude/lib/string.js`); `split` takes a string
  separator.

## Runs on Verdant

uor-x has one runtime: Verdant's evaluator guest running the uor-x Prism
holo (the facets/app packages build it). The js package keeps to what that
guest offers:

- **First-order natives.** Core stops at every native call
  (`Outcome.native`); `Js.Runtime::step (call) : Native` answers it and
  `Js.Driver::drive` resumes with `Eval::resumeNative`. No function value is
  passed to core.
- **No `prim join`.** Text is joined through its UTF-8 bytes
  (`Js.Syntax::textAppend`), which the guest's `append` supports.
- **Host calls.** `__host` is a function object over the body `js/host`,
  whose `Callee.host "js"` stops the run with `Outcome.effect "js" args
  store`; `Js.Driver::resumeHost` continues it with the host's answer.
  Randomness and the clock come from the host this way.
- **The library is κ objects.** Each prelude function is its own object
  (572 of them, 3.9 MB in all, as `node frontend/library.mjs`
  reports on 7 Dec): a `Js.Syntax::Body`, the syntax of that one
  function under its path `js/pf<i>`, declared as `Js.Library::pf<i>Source`, a self-contained term with its
  static callees in `loads`; the host reads it through LexLean's snapshot and stores and addresses it by κ.
  It is lowered on load (`Js.Lower::lowerLibrary`), as Rust's MIR bodies are:
  the lowered bodies printed would be 40 to 60 MB. A program unit
  (`Js.Lower::lowerScript`) carries only its own bodies. Calling a body the
  run has not loaded stops with `Outcome.effect "uor.load" [path] store`;
  the host answers with the object of that path, and the call runs again.
  Each object also lists its `loads`: the bodies it calls by a name the
  syntax fixes (immediate calls, local or captured function variables,
  globals bound only to functions, `f.call`/`f.apply`, and `G.k(...)` for a
  `__define(G, "k", f)`), so the host can send a body's whole static
  closure in one round. From the prelude's top level that closure is
  exactly the 18 bodies it runs. Well-formed string literals are kept as
  text in the syntax (`Node.stringLit`) and turned into UTF-16 units when
  lowered, not at run time.
  `Js.Library` holds the same objects as LexLean builds them, lowered, for
  verification.
- **The prelude checkpoint.** After the prelude's top level, the unit makes
  the host call `js.prelude`, answered with `Js.Driver::resumeHost`. A host
  that can keep a store (Verdant Engine's `core-wasm@3` guest) keeps that
  one as a κ object and starts every later unit there with
  `Js.Driver::fromCheckpoint`. The app answers it within the request, so
  there the prelude's top level runs once per request.

## Measured on the guest

`harness/guest/run.mjs CATALOG STORE [FILE...]` runs the corpus (or the
programs named) through the javascript κ-root on uor-x's evaluator guest
(unbounded integers), one `harness/guest/worker.mjs` per processor, answering
`uor.load` from the κ store. A program is a unit (`app/host/unit.mjs`) whose
one definition is its script term; its first round carries the bodies it
names (`unitLoads`); its vectors answer is read back by LexLean
(`app/host/model.mjs vectorsOfAnswers`) and compared with the response the expected
outcome gives (node's observer text as a JS string value, or the refusal).

No fuel is stated. Each program runs with the least fuel, a power of two,
with which it finishes, measured on the guest as `roots.sh` measures its own
check units (`app/host/check.mjs fuelToFinish`): it finishes when its
response is no longer the one it gives with no fuel, and more fuel never
changes a finished outcome, so the search starts from the fuel the last
program took (most take alike) and doubles while the program does not
finish, halves while it still does; with no guess it doubles from 1. The
fuel is a pure function of the root's guest, its checkpoint, the library and
the program, so the store keeps it under their κ beside the answers: a run
again on the same roots reads both back, and a change to the lowering, to core
or to the encoding measures again only the programs whose guest it changes. The measure compares answers, not
responses (a unit of one test), so LexLean reads only each program's final
answer: the runner reads all the answers that have come in in one LexLean
run, and keeps each reading by κ in the store
(`app/host/check.mjs readAnswers`).

- **All 181 programs agree on the guest**: 172 with node, and the 9 that use
  regular expressions are refused as expected.
- **One load round.** A unit names the prelude bodies it calls by global
  name, and every library body lists its static callees (`loads`). The
  host sends the closure of every path a request names with the first
  round, so a run takes two requests: one that asks for the closure, and
  one that answers. `control/01` went from 21 rounds and 650 s to 2 rounds
  and 11 s, uncached.
- **Tables are loaded only when used.** The Unicode tables are
  functions that return their text, so the prelude's top level neither
  decodes them nor builds their strings. A table keyed by code point is cut
  into chunks of the square root of its count of numbers (the size that makes one
  lookup's decoding least), a chunk is decoded when a lookup first reaches it,
  and a lookup's binary search over sorted starts is native (`__lastAtMost`).
- **Times.** Every program starts from the JavaScript root's checkpoint (the
  prelude's realm and the whole library decoded), and a library body loads in
  place, so a program is one request. All 181 agree; the median program takes
  1.6 s with three running at once (store answers not yet cached). The longest
  are `numberformat/03` (8.2 s; 144 s on the morning of 7 Dec), `numberformat/04`
  (7.7 s) and `unicode/04` (6.3 s; 22 minutes before sessions). The heap, the arrays'
  and strings' Braun trees, core's body lookup and IEEE arithmetic, and
  JavaScript's ratio rounding, UTF-8 decoding and key matching, shortest digits, string slices, property-trie walks and
  insertions and Braun trees built from lists, and the answer's string literals run as guest jets (`docs/runtime.md`).

## No linear structures on the hot paths

Running out of time or memory meant the implementation was unfinished, so
every per-operation cost that grew with the size of the data is gone:

| What | Was | Now |
|---|---|---|
| Array elements | a list: index and push O(n) | a Braun tree `[count, tree]`: get, set, push, pop O(log n) |
| Strings | a list of units: `length`, `charCodeAt`, `s[i]` O(n), and every property access decoded the string | `Value.adt "string"` with the length as discriminant and a Braun tree of units (`Js.Values`): length O(1), a unit O(log n) |
| Object properties | a list decoded and re-encoded on every access | a property store: entries in insertion order in a Braun tree, keys in a crit-bit (PATRICIA) trie over the key's own bits (no hash, so no collisions to resolve): a path branches only on the bits where stored keys differ and the key is compared once, at its leaf; only the found entry is decoded; rebuilt when most entries are deleted |
| `Array.prototype.join`, `String(array)` | fixed depth 16 (arrays over 16 elements failed) | primitive elements natively, others through the prelude's `__arrayJoin` under the run's fuel; cycles join as `""` |
| `Array.prototype.sort` | insertion sort, O(n²) | stable bottom-up merge sort |
| Prototype chain walks | fixed depth 64 | bounded by the heap size (`setPrototypeOf` refuses cycles, with V8's errors) |
| Lowered temporaries | one new local per expression temporary | a statement's temporaries are reused by the next statement |

Core did its part: the heap and frame locals are Braun-tree arrays, and
`Bits::powBy` is power by squaring (`Bits::pow2` at base two), which
`Js.Number` and `Js.Runtime` use too.

## No magic numbers

Every number the model depends on is named once, in `Js.Constants`, which
`authoring/gen_constants.py` derives from the few parameters the
specifications fix (binary64's field widths, UTF-16 and UTF-8, ECMAScript's
index range, the symbols `prelude/lib/symbol.js` creates) and from the
model's own enumerations (value kinds, object classes, integrity levels).
The generators refer to a constant as `(Js.Constants::name)`, which LexLean
resolves, so no generated module carries a bare width, bit pattern, code
point or code.
Bounds are derived from the data instead of fixed:

| What | Was | Now |
|---|---|---|
| decimal conversion offset | 400 | ceil(1074 log10 2) + 17 = 341 |
| exponent of a decimal literal | saturated at 100000 | saturated past the digits seen plus twice the offset |
| decimal text of a natural | fuel 20 or 64 | fuel n + 1 |
| integer powers | fuel 64 | fuel exponent + 1 |
| loose equality | 8 rounds | 5: each side converts at most twice, then compares |
| lowering depth | 8 size + 256 | (task kinds + 2)(size + 1), from the task table |
| prelude snapshot | 10^9 steps | a host checkpoint, taken under the request's own fuel |
| property-store rebuild | at most 16 entries kept | whenever most entries are dead |
| `floatToNat` width | 1100 | 1024, the binary64 integer range |
| significant digits of a decimal literal | 780 (V8's cap), the rest folded into a sticky bit | all kept: the exact decimal is rounded once |
| `log10 2` estimate | 30103 / 10^5 | 301 / 10^3: the least power of ten whose error over the whole binary exponent span stays under one |
| property-store keys | a 32-bit multiplicative hash (Knuth's prime) | the key's own bits, in a crit-bit trie that branches on the first bit where keys differ |
| natural numbers in the store | a 64-bit `Value.int` | `Value.adt "nat"`, unbounded |
| radices, UTF-8 lead bytes, surrogate ranges | written out | from the digit and letter glyphs, the UTF-8 byte layout and the surrogate width |
| well-known symbols, integrity levels | listed again in Python | read from `prelude/lib/symbol.js` and `object.js` through TypeScript (`frontend/prelude.mjs --strings`) |
| prelude glyph and field codes | `0x30`, `0x2d`, state numbers | `"0".charCodeAt(0)` and named states (promise, integrity, iterator kinds); the front end folds a literal's `charCodeAt` and constant arithmetic for the prelude |
| prelude binary64 and limb sizes | 2^52, 1e7, 24-bit chunks, `parsePow2` 1000 steps | from precision 53 and storage 64; the limb base is the largest power of ten whose square is safe; no step cap; exact integer powers by square and multiply (`__intPow`), so the prelude's start-up costs no more fuel |
| JSON error context | `slice(0, 30)` | V8's `kMaxContextCharacters` (10) and `kMinOriginalSourceLengthForContext` (21) |
| date arithmetic | 86400000, 719468, 146097, ... | from named time units, the 400-year era and the March-based civil calendar |
| guest trace header | first 60 bytes | the answer's first line |
| observed results | depth 4, then `...` | in full; a cycle is observed as `<cycle>` |
| corpus runs | 60 s wall clock, 4 jobs, fuel 2*10^7 | each program's least fuel that finishes, measured on the guest and kept by κ in the store (`app/host/check.mjs fuelToFinish`), one worker per processor |
| node references | 5 s timeout | none |

Kept, because a specification or the target fixes them (each named where
used): binary64's storage 64 and precision 53; ECMAScript's 32-bit index and
int32 ranges, `toString`'s -6 and 21, `toFixed`'s 100 digits, `JSON.stringify`'s
gap of 10; ECMA-404's four escape digits; Unicode's code points as Unicode
writes them and the Hangul constants (Unicode 3.12). The prelude's ports keep
their sources' constants: fdlibm's in `math.js`, V8's (named as V8 names
them: `kMinYear`, `kYearDelta`, `kMaxSignificantDigits`, `kSmiMax`,
`String::kMaxLength`, `kMaximumMultiplier`'s 32 bits, `kMaxContextCharacters`)
in `date.js`, `unicode.js`, `number.js` and `json.js`, as node behaves.

## What core provides for JS

| Core construct | What JS uses it for |
|---|---|
| `Root.heap`, `Rvalue.allocate`, `Store.heap` | objects, arrays, functions, captured variables (boxed cells) |
| `Value.closure path captures` | JS functions with their captured cells |
| `Terminator.raise`, `Block.catch`, `Call.unwind` | `throw`, `try/catch/finally` |
| `Outcome.native`, `Eval::resumeNative` | every JS operator and built-in lives in `Js.Runtime`, not in core |
| `Rvalue.floatBinary`, `Rvalue.kind` | a number operator whose operands the lowering knows to be numbers (or, for `-` `*` `/` `%`, `++` and `--`, one kind test away from being one), and a condition that is always a boolean: no native call (`Js.Lower::binaryInto`, `numberIn`, `truthyIn`) |
| `Native.resume` (push a frame and continue) | built-ins that call back into JS: getters, setters, `call/apply`, conversions |
| `Native.raised value store`, `NativeCall.unwind` | built-ins that throw into a JS `catch` |
| `Callee.host`, `Outcome.effect`, `Eval::resumeEffect` | host capabilities (randomness, clock) answered by Verdant |
| `Store.state` | the realm: the global object, intrinsic prototypes, symbol table |

## How a JS or TS program runs

1. `frontend/front.mjs` (node): TypeScript's emitter reduces TS or JS to
   ES5 (with `downlevelIteration`), scopes are resolved, and the program is
   written as a `Js.Syntax` node arena.
2. The prelude (`prelude/runtime.js` and `prelude/lib/*` in the order of
   `prelude/lib/ORDER`: Symbol and iterators, Object/Array statics,
   TypeScript's helpers, Promise and the job queue, Number formatting,
   fdlibm Math, Unicode tables and algorithms, string replace,
   Map/Set/WeakMap,
   JSON, Date, the observer, CommonJS modules) becomes one κ object per function in `Js.Library`,
   loaded on demand; `prelude/lib/es2015.js` holds the helpers of
   `frontend/faithful.mjs`; the observer's call
   (`prelude/observe.js`) follows the program and drains the job queue.
3. `Js.Lower` lowers each JS function to a core `Body`.
4. `Js.Runtime` answers native calls: operators, property access,
   conversions, the realm and 63 built-ins, over `Js.Number` (binary64)
   and `Js.Values` (strings and trees).
5. `Js.Driver::runScript fuel script` runs a unit with `drive`, loading
   library bodies as it calls them, and renders the outcome; with a prelude
   checkpoint, `Js.Driver::fromCheckpoint` starts there instead.

## The differential corpus

| directory | programs |
|---|---|
| arrays | 14 |
| collections | 6 |
| control | 13 |
| date | 6 |
| downlevel | 3 |
| exceptions | 15 |
| functions | 14 |
| iteration | 1 |
| json | 6 |
| math | 8 |
| numberformat | 7 |
| numbers | 16 |
| objects | 19 |
| regexp | 9, refused |
| strings | 18 |
| typescript | 18 |
| unicode | 8 |

Each program defines `main()`; the observer renders its result or its
uncaught exception as one string (numbers by their binary64 bit pattern).
`downlevel/` holds the programs that test what TypeScript's ES5 emit would
change. Two references:

- **node**: type erasure only (ES2022), strict mode, a fresh context
  (`harness/node-run.mjs`, `corpus/expected.tsv`).
- **node on the ES5 emit**: node running exactly the text the model
  consumes (`harness/node-es5.mjs`, `corpus/node-es5.tsv`), which separates
  what downlevelling changes from what the model does. It agrees with the
  model on the 172 programs the model runs.

## Modules

A program of several files, JavaScript or TypeScript, ESM or CommonJS
syntax, is a graph of κ modules (`frontend/modules.mjs`; the objects and
the linker are `app/host/modules.mjs`, described in `docs/kappa-root.md`,
"Module graph"):

- Each file is TypeScript's CommonJS emit (target ES5, made faithful as a
  script's), lowered as node's module wrapper function. Each of its
  functions is a `Js.Syntax::Body` under `js/m/<name>/f<i>` (the wrapper is
  `f0`; `name` is the file's path from the program's root, or
  `<package>@<version>/<path>` in a package).
- A `require("<literal>")` is resolved by TypeScript's module resolution
  and compiled as `__require(name, wrapper)` (`prelude/lib/modules.js`),
  the wrapper a stub that names the other module's `f0`: a
  `Js.Syntax::Function` with a `path` names the body its closures run, and
  is not lowered with the script. A dynamic `require` is refused
  (`undefined dynamic require`).
- The realm keeps modules by name with node's semantics: cached exports,
  partial exports in a cycle, a module that throws forgotten.
- A unit carries only the entry script (`main()` requires the entry module
  and returns its `main()`, under the observer); the run loads module and
  prelude bodies from the linked graph.

`corpus-modules/` holds the examples, each a folder whose `main.ts` or
`main.js` exports `main`: relative imports across folders, a CommonJS cycle
with partial exports, an ESM import cycle, re-exports (`export *`, renamed
and default re-exports, a namespace import), one module required by three
others, a module that throws while loading and is required again, ESM
importing CommonJS (`import x = require`, `module.exports` replaced, a
module's `this`), a dynamic `require` (refused, `corpus-modules/refused.tsv`),
and a real npm package, left-pad 1.3.0 (`package.json`), as a showcase.
node's outcome is the reference (`harness/node-modules.mjs`: node's own
module system loading TypeScript's CommonJS emit of each file, ES2022);
`harness/guest/modules.mjs` compiles, stores, links and runs each program
on the guest and compares.

## A faithful ES5 emit

TypeScript's ES5 emit loses four ES2015 behaviours. `frontend/faithful.mjs`,
an "after" transformer of a program's emit, puts each back, using the source
node each emitted node came from:

| ES2015 behaviour | Plain ES5 emit | Faithful emit |
|---|---|---|
| `let`, `const`, `class` have a temporal dead zone | `var`: reads `undefined` | the block sets the binding to `__uninitialized`; a reference that may run early goes through `__tdz`, which throws V8's ReferenceError |
| a class constructor needs `new` | a plain function | `__classCallCheck(this, C)` first (V8's TypeError) |
| an arrow is not a constructor | a plain function | `__arrow(function ...)`: the runtime re-classes it (`classArrow`) and drops `prototype` |
| a decorator sees the class binding | `__decorate` inside the class IIFE | moved after the class's `var` |

A reference is checked only where it can run before its declaration: it
comes first in the text, or it is in a nested function that is not a
function expression made after the declaration. The corpus runs in the same
time with the checks as without. The prelude is written against ES5 and is
not transformed.

## Layout

- `src/Js/Syntax.lex.tex`, `Number.lex.tex` (+ `NumberTests`, kernel-verified): hand-written.
  `equations/Js/Number/Equations.lex.tex` holds Js.Number's text tests, written as
  text and evaluated on the guest (`tools/verify.sh js` runs both).
- `authoring/gen_constants.py`, `gen_values.py`, `gen_lower.py`,
  `gen_runtime.py`, `gen_driver.py` (helpers in `lex.py`) generate
  `Constants`, `Values`, `Lower`, `Runtime` and `Driver`; `frontend/library.mjs`
  generates `Library`. Never edit a
  generated module. Each generator writes its declarations in dependency
  order (LexLean refuses a forward reference), and `match` fills a
  constructor's arms from the constructors LexLean reads: `build.sh` takes
  the snapshot of core's project and of `syntax.lexlean.toml` (`Js.Syntax`
  alone), so a change to either syntax reaches the generators with no table
  of ours to keep. `build.sh` writes both js scopes with `tools/project.py`.
  A regenerated definition keeps the axiom policy it holds: `build.sh` also
  takes the snapshot of `lexlean.toml` before regenerating, and each
  generator gives a definition the policy LexLean read for it in its module
  (`lex.py generating`, `library.mjs policies`). `tools/verify.sh js` sets
  the policy of a definition that is new or whose axioms changed
  (`tools/axioms.mjs`), in the generated module, where the next
  regeneration keeps it.
- `frontend/`: the front end (`front.mjs`, `faithful.mjs`), the LexLean
  writers (`emit-lex.mjs`, `to-lex.mjs`), and `prelude.mjs` (the prelude's
  text).
- `prelude/`: the JS libraries (rules in `prelude/README.md`), their
  differential tests against node (`prelude/tests/*.test.mjs`, each loads
  the prelude in ORDER with node's missing built-ins removed; all pass) and
  table generators.
- `harness/`: the node references (`expected.mjs`, `node-run.mjs`,
  `node-es5.mjs`, `node-modules.mjs`), the corpus runner on the guest
  (`guest/run.mjs`, one `guest/worker.mjs` per processor, the unit and its
  response in `guest/unit.mjs`) and the module examples' runner
  (`guest/modules.mjs`).
- `frontend/modules.mjs`: a program of modules as κ modules;
  `corpus-modules/`: its examples.

## Reproduce

Needs the LexLean `tools/lexlean.sh` builds (the commit prism-code pins) with
elan on `PATH`, node 22, and `npm install` in `js/` (TypeScript 5.9.3, and
left-pad for the module examples' showcase).

```sh
cd js
sh authoring/build.sh                    # generate the modules and scopes
sh ../tools/verify.sh js                 # verify, setting new axiom policies
sh ../tools/verify.sh js syntax.lexlean.toml
node harness/expected.mjs > corpus/expected.tsv   # regenerate node's outcomes
node harness/node-es5.mjs $(cut -f1 corpus/expected.tsv) > corpus/node-es5.tsv
sh ../tools/roots.sh STORE OUT javascript         # the javascript κ-root and its catalog
node harness/guest/run.mjs OUT/catalog.json STORE  # run and compare (fuel measured, or read from STORE)
node harness/guest/run.mjs OUT/catalog.json STORE corpus/control/01-*.js   # some programs
node harness/guest/modules.mjs OUT/catalog.json STORE  # the module examples, against node
```

A program can also be written as a LexLean module of its syntax
(`frontend/to-lex.mjs`).
