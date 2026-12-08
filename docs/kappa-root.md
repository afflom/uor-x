# uor-x as κ objects and κ-roots

Alex: "Everything needs to be kappa." A holo is not a package to be sized and split. uor-x is a
set of κ objects, and each language has a κ-root that names what that language's units run. A run
links only what its root reaches. "Per language" is not a packaging choice: it is just which objects
a unit's root reaches.

## Why this shape, from what we already have

These are the project's settled choices, and what prism-code and Verdant Engine do today:

* **Verdant is the only runtime, and prism-code is its runtime.** So uor-x puts no interpreter of its
  own inside the guest (LexLean lowered into core, run by core `Eval`, run by the guest): that would be
  bloat, a second runtime in all but name.
* **Verdant is a base, not a ceiling (Alex).** prism-code's guest holds a number in 128 signed bits and
  traps past them, while its reference evaluator (model-eval.mjs) holds any integer. uor-x's guest
  (`app/guest`, built by `tools/guest.sh`) is prism-code's guest with that cap removed: a number is
  as many 32-bit limbs as its value needs, and a constant is written in as many bytes as it has
  (`app/host/program.mjs`; its magic and numbers are `app/guest/format.json`'s, which the guest is
  built from too). The nodes, primitives and ABI are prism-code's, and
  its answers are the reference evaluator's. Deep values are compared and freed with a worklist, so
  their depth is bounded by memory and not by the wasm stack. The remaining widths are the target's:
  a position, a length and the request and response sizes are wasm32 addresses (`u32`), which bound
  nothing memory can hold.
* **prism-code's unit of identity is the declaration closure.** `closureDigest` (model-guest.mjs) is
  BLAKE3 over a definition and everything it calls; jets are keyed by it, and `check` caches proof
  verdicts by declaration κ. So a uor-x object is a definition, as prism-code already sees it.
* **Linking is prism-code's.** `encodeProgram` writes the definitions an entry reaches, and `linkGuest`
  attaches a program to the pinned evaluator guest. uor-x compiles each definition to code of its own when a root is
  made, reading the objects back from the κ store as `prism-code build` does, and the guest links a function's code
  when a run first calls it: a run reads only what it reaches.
* **Verdant names its pieces by κ** (capsules, catalog pins, `core-wasm@3` checkpoints) and memoizes
  transitions by κ. A root is a catalog entry, and an answer is a transition kept under the κ of the guest
  the root names, of the request and of everything else the run reads (`app/host/kappa.mjs` keyOf).
* **No bloat.** Objects that two roots share are stored once, and nothing carries a copy.

## What is built

* **Object** (`uor-x/kappa-object/1`): one strongly connected group of definitions from LexLean's
  semantic snapshot, usually a single definition. Every name in it is written with its module. A
  `calls` map names, by κ, each object it calls. Groups make cycles impossible, so the objects form a
  Merkle DAG: a change re-addresses only the objects that rest on it.
* **Code object** (`app/guest/format.json` `code`): one function of the program, compiled with the root's numbering
  fixed (function order, constructor tags, field numbers) but in its own node, auxiliary and pool spaces
  (`app/host/program.mjs` compileProgram, with its folding and jets: definitions the guest runs as one primitive, by
  closure digest). A reference map gives each word's kind (none, node, auxiliary, pool) in two bits, so the host
  places the code at any table ends (`relocate`, a link patch, format.json `program.link`).
* **Skeleton** (`app/guest/format.json` `skeleton`): the program a root's guests are linked with: the entry, the
  session's step and initial state, every function's parameters and slots, no code, and as its pool each function's
  code κ, the raw digest of the hash a κ label names (BLAKE3, 32 bytes), in function order. So the guest, and the
  state digest it binds a checkpoint to, names all the code, and the host links a function's code by it.
* **Names** (`uor-x/kappa-names/2`): each function's name by index, the constructors' names by tag, the fields'
  by number and each structure's field numbers by its name (a record is written with no type, so its fields tell it): what a profile prints and a value the guest gives back reads by (`app/host/kappa.mjs` namesOf). Only
  tools read it (profile.mjs, equations.mjs, rust/fixtures/tally.mjs, ondemand-test.mjs), and the host when it splits
  a session's state (`app/host/state.mjs`, below); a run never does.
* **Root** (`uor-x/kappa-root/5`): the application and entry (name and object κ), the session's step and
  initial state when the model offers one, the snapshot's identity (`semantic_id`, compiler semantics), every
  source file by κ, and what linking them made: the evaluator guest's κ, the names', the skeleton's, and the
  κ of the evaluator linked with the skeleton for each on-demand world the root serves (`uor-x:guest/on-demand@1`
  and `@3`: the stock worlds' exports and `holo_link`, `holo_wants`, `holo_resume`, and for `@3` `holo_needs` and
  `holo_supply`, `app/host/link.mjs`). The
  root is made after the link, so whatever code encodes or links, a change to what it makes is a new root, and
  nothing kept under the root or its guest is read for it.
* **On demand** (`app/host/kappa.mjs` openRoot): a run calls its guest; when the guest stops at a function whose
  code is not linked (`holo_wants`), the host reads that function's code object, checks it against its κ, places
  it at the ends of the instance's tables, links it and resumes. The code κ and the tables' first ends are the
  skeleton's, which the host takes from the guest it read (`app/host/link.mjs` programOf, the data segment
  `linkGuest` attached), so a run reads its root, its guest, the code objects it calls and nothing else of the
  root: no manifest and no second copy of the skeleton. A caller can be told what each run linked and read.
* **What a run reads** (8 Dec, `app/host/working-set.mjs`, the checks' warm-up units from their checkpoints): the
  code digests moved into the skeleton, so the guest grew by 32 bytes a function (23 KB core, 35 KB rust, 45 KB
  javascript), and a run no longer reads a JSON manifest (115, 173 and 227 KB) or the skeleton apart (12 to 23 KB).
  Without the checkpoint's state and the library index, a core run reads 447 KB where it read 550, a rust one 483
  where it read 639, a javascript one 647 where it read 852. A separate binary manifest would have held the same
  digests in one more object the run reads, and the skeleton would still have needed its κ to name the code, so
  binding the digests into the skeleton is the smaller read, and nothing is read twice. `stockGuest` makes a guest with every function linked, from the same code objects, for a stock Verdant
  runtime (`hologram:guest/core-wasm@1` or `@3`).
* **Checkpoint**: the state a session of a root holds after its warm-up units (`app/host/check.mjs`
  warmState), as the guest writes it (`app/guest/src/state.rs`), split into fragments by type and stored by κ
  (`app/host/state.mjs`), the catalog naming its root fragment: the realm its language's prelude leaves and its
  library's bodies, lowered; a run reads the cells, values and bodies it looks at (below).
* **Catalog** (`uor-x/kappa-catalog/1`): language to root κ, library language to its index κ, and session
  root's language to its checkpoint κ.
* `tools/roots.sh STORE OUT`: LexLean takes the semantic snapshot of app/ (every member it imports
  included). For each language, `app/host/roots.mjs` reads that language's `App.Language` variant in its
  place (`app/host/model.mjs`), stores the objects the application reaches and the root
  (`app/host/kappa.mjs`), opens the root, and replays its acceptance vectors and runs real units
  (`app/host/check.mjs`) before the catalog names it.
* `app/host/verdant.mjs`: `openCatalog(path, store).rootFor(language)` opens a root. Each object is
  checked against its κ as it is read. The guest the root names is read from the store, checked against
  its κ, and run as prism-code's runtime runs a guest, linking code on demand. Every answer, least fuel and reading is kept under the κ of its
  inputs by name (`app/host/kappa.mjs` keyOf): no key is versioned by hand.

Roots share most of their objects, since each object is named by its κ. Before the catalog names a
root, the root replays its acceptance vectors and runs the units in app/host/examples/checks.json end
to end on the guest (app/host/check.mjs); with rust, every Rust fixture case also runs on the rust root
and is compared with the tally (rust/fixtures/guest.mjs).

## Library bodies

Rust's core and std bodies (and later the ECMAScript built-ins) are κ objects in the same store. A unit
carries only its own bodies. Agreed with the core/Rust thread on 6 Dec, and decided from the same
principles:

* **The effect names a path.** When a call reaches a missing body, core stops with
  `Outcome.effect "uor.load" [text path] store`, because core knows only the callee's path. Rust's
  natives do the same for a body that a native step needs.
* **A body object is the bytes the app reads.** It is the packed `UorXRust.Mir::Body` (app/host/packed.mjs,
  read by App.Decode.Mir::decodeBody), which is self-contained (records and constructors only), and its κ is the
  κ of those bytes. A κ of anything
  else would not check what is read. The model's code stays `kappa-object/1`.
* **The index belongs to the library, not to the unit.** `uor-x/library-index/2` {bodies: κ} is stored once,
  `bodies` the root of a path trie (below) whose value for each body's path is the body's κ and what it reaches. The catalog names it per language (`libraries`). tools/roots.sh builds it with
  app/host/library.mjs from the member's library modules (Rust's RustLibrary, JavaScript's
  Js.Library), read through LexLean's snapshot: one body per record definition, keyed by the body's
  own `path` field.
* **The app stays a pure request-to-answer function.** prism-code's evaluator guest runs one request
  to its answer and cannot read the store mid-run. So when a test run stops on a load, App.Generate
  answers `load: <path>\n...`, with each missing path once, gathered over every test in the request.
  The host (library.mjs withLibrary) appends one `body` record per path, or an `absent` record when the
  index lacks it, and asks again. App.Load.Rust decodes the bodies into the MIR program before
  lowering. App.Drive::settled reads an absent path as `unlinked path`, as core does. Each round is its
  own request, memoized by κ. Each round adds paths not given before, so the reach of the run bounds
  the rounds. A path asked for twice is refused.
* **Checked.** With the published RustLibrary (47 bodies), the walk fixture's own bodies alone give the same
  vectors as the whole linked program for all 19 of its crate entries. The library loads in three
  rounds. The roots and the example bag are unchanged (the `accept` unit now ships `own`). An entry path
  that is itself a library body is not loaded: core runs only an entry the unit holds, and a unit's
  tests name its own functions.
* **JavaScript.** Js.Library (written by js/frontend/library.mjs) holds one object per prelude function,
  `pf<i>Source`, a `Js.Syntax::Body` (path `js/pf<i>`, the function's syntax, its static callees in `loads`),
  which the host reads through LexLean's snapshot as it reads RustLibrary. App.Load.JavaScript decodes each one and lowers it with
  `Js.Lower::lowerLibrary`. The JS thread measured that printing the lowered core bodies would be
  5x the bytes (40 MB against 7.4 MB), so the object is the syntax and lowering is linear on load.
  The prelude's `js.prelude` host call is answered inside the same run (`App.Language::host`,
  `Eval::resumeEffect`). Js.Number stays exact: its powers reach about 2^2049, which uor-x's guest
  holds (see above).
* **Reach.** The index records, for each body, the other index paths it names (its value's paths): a Mir body's
  string literals as LexLean's IR holds them (a call names its callee's path), and a JavaScript body's
  `loads` (not the paths its functions' stubs name: a run reaches one of those only when it calls a closure
  of it, and loads it then). When a run asks for a path, the host sends everything the path reaches. The first round
  already carries the reach of the paths the caller says the unit names (`withLibrary`'s preload: the
  string literals of a unit's LexLean definitions, or a JavaScript unit's static prelude calls). A run takes one
  round per path it reaches only dynamically, not one per call depth: a JavaScript unit now takes 2
  rounds where it took 20.
* **Rounds continue.** A run stopped at a load is a state of the drive (`App.Session::Stop`: the rounds
  left, the program with the bodies loaded so far, the outcome it stopped on), and the drive is a function
  of that state, the language and the session's bodies (`App.Drive::driveOn`), and a request's answer is a
  function of the unit as read (`App.Language::Loaded`: the runtime, the `App.Model::Source`) and its runs.
  So a session keeps, for a request that answered `load:`, the unit as it read and lowered it and each run
  (`App.Session::Waiting`: the ask, the runtime, the unit, the JavaScript prelude's own stopped run when the
  prelude stopped first, the runs), and only for the next step. That step is either a *load reply*,
  `uor-x-load 1\n` followed by the `body` and `absent` records the round adds (`App.Container::reply`), which
  continues what waits (`App.Export::answerReply`), or any other request, which drops it and is read from
  the start. A reply names no request, so it can only continue the one the session answered last, and no
  other request ever reads what was kept. The reply grows the kept unit by its records alone
  (`App.Language::more`): Rust decodes the new MIR bodies, appends them to the MIR and their lowering to the
  unit's program (lowering is per body, `UorXRust.Lower::bodyTo`, so this is the program `lower` gives for
  the whole request); JavaScript decodes and lowers the new bodies into the session's bodies; every
  language appends the absent paths. Then each kept run continues where it stopped (`App.Drive::continued`),
  as a run's own load does when the session already holds the body: a finished run is kept as it is, and
  nothing runs or is read twice. A load's body comes from the language (`App.Language::library`):
  JavaScript's from the session's decoded bodies, Rust's from the unit's lowered program. A run that is
  begun again from the start passes through the same state, since the bodies it found before are found
  again, so a continued run ends where a rerun ends (`a_kept_stop_continues_as_a_rerun`,
  app/equations/App/Drive), and a reply answers as the request with its records does
  (`a_reply_continues_as_a_rerun_with_the_body`, `..._without_an_absent_body`, app/equations/App/Export;
  a reply with nothing waiting is refused as the stateless entry refuses it). The stateless entry
  (`App.Export::run`) keeps nothing, so its rounds still send the whole request and run from the start
  (`withLibrary` gives a dispatch both, and `continuing` makes a session's step take the reply), and its
  answers are unchanged.
  A Rust run that stops inside a native step (a MIR body the step needs) is continued at that step, where a
  rerun with the body would not have stopped: the outcome is the same, and only the fuel spent around the
  load differs (core's fuel law).
* **A round reads only what it brings** (8 Dec, guest steps on the profiling guest, each session from its
  catalog's checkpoint, answers byte-identical before and after and to the stateless entry's). Before, every
  round sent the whole request and the session read it whole again: the Walk unit's second round decoded the
  unit's MIR program and every body record and lowered them all, 451,080 steps and 49,664 bytes, to find that
  only an absent record was new; now its reply is 38 bytes and the round takes 13,047 steps (the vectors'
  printing). Over the 64 JavaScript corpus programs that take more than one round, the 324 rounds after the
  first went from 181.1 to 131.5 million steps (about 153 thousand per round no longer spent decoding and
  lowering the script and checking every body sent before) and from 6.08 MB to 0.72 MB sent;
  `unicode/04-normalize`'s six later rounds from 10.43 to 9.82 million steps and 361 KB to 120 KB,
  `objects/17-integrity-and-reflection`'s eighteen from 9.45 to 2.68 million steps and 529 KB to 11 KB. The
  whole corpus went from 339.6 to 290.0 million steps. What a later round costs now is its new bodies and
  the evaluation they let continue.
* **Lowering stays in the session.** A lowered body could be a κ object the host fetches instead of the syntax
  it is lowered from. Measured on `unicode/04-normalize`'s later rounds: their 120 KB of bodies cost 193
  thousand steps to decode and 432 thousand to lower. A lowered core body is 3.5 times the bytes of its packed
  object (*A checkpoint holds no body*, below), so fetching lowered bodies would read 420 KB and spend about 675
  thousand steps decoding them, more steps and 3.5 times the bytes. Rust is further from it: the Walk unit's
  first round spends 329 thousand steps decoding MIR and 64 thousand lowering it, and the natives read the MIR
  bodies anyway (`UorXRust.Natives`), so lowered objects would add bytes without saving the decode. A library
  object stays the syntax the front end gives, its κ independent of how uor-x lowers it, and a session lowers
  each body once, when it is first sent.
* **The index is a trie of κ objects** (`app/host/trie.mjs`, 8 Dec). A flat map of every path is read whole by
  every run, so what a run read grew with the library (57.6 KB for the prelude's 549 bodies) even once its bodies
  came on demand. The index is a path-compressed trie over each path's UTF-8 bytes, branching by byte, in which
  every node is its own κ object naming its children by κ: a store holds it as a Merkle tree, and a lookup reads
  only the nodes on its path's way down, each once per opened trie. A node with a path ending at it carries the
  value: the κ of the object the path names and the paths that object names. The same paths give the same nodes,
  so the same root κ, with no fan-out or page size to choose: a node has as many children as its paths have next
  bytes. A node is binary (`app/guest/format.json` `trie`: counts in LEB128, every κ a raw digest), because a
  node is mostly the κ of its children: as canonical JSON the same tries are 3.0x the bytes (javascript's 550
  nodes, 45.6 KB against 137.2 KB; rust's 73, 7.7 KB against 21.2 KB), which is what a lookup reads.
  Measured with `app/host/working-set.mjs`: from its checkpoint, the js-true unit reads 459 bytes of the index
  where it read 57,583, and the rust accept unit 466 where it read 10,211; without one, js-true reaches 40
  bodies and reads 60 nodes, 10.5 KB. Libraries of growing size are module graphs of the javascript corpus
  files linked over the prelude (`js/harness/guest/library-sizes.mjs`): js-true, without a checkpoint, reads

  | library bodies | body bytes | index or graph bytes read, flat | index or graph bytes read, trie |
  | --- | --- | --- | --- |
  | 549 | 458,044 | 57,583 | 10,526 |
  | 551 | 458,600 | 58,008 | 10,966 |
  | 572 | 463,651 | 60,245 | 11,144 |
  | 622 | 479,019 | 64,529 | 10,938 |
  | 673 | 497,853 | 69,999 | 10,938 |
  | 813 | 535,390 | 83,877 | 11,037 |
  | 1,066 | 618,917 | 109,447 | 11,202 |
  | 1,316 | 698,720 | 133,754 | 11,334 |

  the same 40 bodies (94,954 bytes) in every one: flat, it read the index and the graph's whole `symbols` map;
  on the trie, what it reads stays what it reaches.
* **Checkpoint.** A session's checkpoint holds what its warm-up reached, not the whole library: the realm the
  prelude leaves and the bodies the warm-up's runs loaded. Every later unit fetches the bodies it reaches
  through withLibrary, from the store. Measured on 8 Dec against the whole-library checkpoint: the
  JavaScript checkpoint went from 3,037,962 to 940,760 bytes (its warm-up fetches 40 of the prelude's 549
  bodies, 95 KB of 458 KB); a corpus program fetches 9.7 bodies on average (at most 108), 7.3 KB of the
  458 KB, in 2.7 rounds where it took 1, and its session answer takes 106 ms where it took 139. Its core
  evaluation is the same as in one round (`unicode/04-normalize`: 6.26 million steps in 9 rounds, 6.25
  million in 1); what a load adds is decoding and lowering the bodies fetched, once per session (1.4 of its
  10.8 million steps). Every answer is byte-identical.
* **A checkpoint holds no body.** Decoded by part (`App.Session::Cache` as state.rs writes it), the 940,760 bytes
  were 334 KB of lowered core bodies the realm kept for every later run (`Realm.loaded`: the 31 bodies the
  prelude's top level called, its own top level `js/pf0` among them), 124 KB of the session's decoded bodies
  (keyed by their payloads, 96 KB of packed bytes) and 480 KB of the realm's heap (1,762 cells: 590 function
  objects, 515 prototype objects, the global object's 455 properties, 4,205 properties in all). A lowered body
  is 3.5 times the bytes of the packed object it is lowered from, and every unit read all 40 whether its runs
  reached them or not. So a body is a κ object and nothing else: the realm is its store, the answer it stops with
  and its fuel (`App.Session::Realm`), and a run that calls a prelude function loads its body as it loads any
  library body. A session keeps the bodies it decodes while a request's rounds continue (each load reply
  adds to them), and once the request is answered keeps only the realm (`App.Session::answered`, from
  `App.Export::tested`): what is kept across requests is what no request carries. The JavaScript checkpoint is
  449,011 bytes, the realm's heap alone, and a unit's guest evaluation is as it was (`json/01`: 2.44 million
  steps either way; `unicode/04`: 10.87 million where it took 10.78; `arrays/11`, which reaches the bodies of
  the prelude's sort, 2.78 million in 5 rounds where it took 2.25 million in 3).
* **A list is one value of a state.** What is left is the realm's heap, and most of its bytes were list cells: a
  JavaScript object's fields, a property's entry, a Braun tree's node and a string's units are core tuples, each a
  `List` of values, and the state wrote every `List.cons` as a value of its own (its tag and two positions), so a
  list of n elements took n + 1 values. A state now writes a list as the one value it is to the program (format.json
  `state.numbers.kind` `list`, magic `UXS2`): its elements' positions, read back as the cells it was. Equal lists
  are still one value, so the bytes stay canonical and equations.mjs still reads equality as one position. The
  JavaScript checkpoint is 322,893 bytes (40,578 values where it took 61,812).
* **Measured** (8 Dec, at 4ec28e7, the corpus's 181 programs, each run once at its least fuel from the checkpoint, its reads
  counted as working-set.mjs counts them). A program read 1,884,894 bytes and now reads 1,217,207: the checkpoint
  940,760 then 322,893; the library index 57,583 then 117 (the path trie above); the bodies 7.3 KB (11 on average)
  then 10.6 KB (27: the prelude's setup functions a run reaches are fetched now, with their reach); its code and the
  guest as they were. It takes 2.77 rounds where it took 2.68. A run's guest steps are as they were but where it
  reaches what the prelude's setup ran (`arrays/11` above). The corpus took 76 s where it took 94 (on a loaded
  machine, 194 s of processor time where it took 162): fuel search's probes below the realm's fuel run the prelude
  again, and now fetch and lower its bodies. What is left is the realm's heap, which every JavaScript run reads
  whole: 1,762 cells, most of them function objects and their prototype objects that a run never touches. Read
  on demand, as code is, it would be the next cut: a cell a κ object of its own that the guest links when a run
  first reads it.
* **Values on demand** (the guest's half). A state may name a part of itself by κ (format.json `state`, magic
  `UXS3`: a `kappa` value, the raw digest of a fragment, a state of the same program whose value is that part). The
  guest reads one as a lazy value (`app/guest/src/lib.rs` `V::Lazy`), which it carries, stores, returns and drops
  unread; every lazy value of one κ is one value, so two are equal unread. Every place that looks into a value
  looks through a supplied one and stops at one that is not: a match, a field, `FIRST`/`SECOND`, equality, and each
  primitive and jet that reads a constructor, record or list (`cells_get`, `cells_set`, `cells_put`, the Braun-tree,
  crit-bit, property-store and prototype-chain walks, `pick`, `find_body`, the list primitives). The run stops before
  that step with nothing changed, as at a call whose code is not linked, and the host supplies the fragment
  (`holo_needs`, the place of the κ wanted; `holo_supply`, its bytes, checked against the program's digest) and
  resumes; a jet that stopped part-way runs whole again, as it is pure. `holo_state` writes a lazy value it was
  never given as its κ again and one it was given as the value it is. With no lazy value a run costs what it did
  (8 Dec, minimum of 25 runs each, from the whole checkpoint: unicode/04 336 to 344 ms before, 342 to 357 after;
  Walk, JsTrue and the corpus programs tried within their noise).
* **The checkpoint as κ objects** (the host's half, `app/host/state.mjs`). A session's `state()` is the κ of its root
  fragment: the host reads the guest's bytes by their layout and writes as a fragment of its own the state's value and
  every value of a constructor or structure the cut names; a value with no parts stays in place. The cut is by a
  value's own type alone, never a size nor what holds it: the realm heap's cells (`UorXCore.Syntax::Cells.node`), each
  core data value (`UorXCore.Syntax::Value.adt`, what a cell holds for an object), each core tuple
  (`UorXCore.Syntax::Value.tuple`: the nodes of an object's property store, a crit-bit trie of them, so a lookup reads
  its path), the nodes of the shelf a session keeps its lowered bodies on (`App.Bodies::Shelf.node`) and each body
  (`UorXCore.Syntax::Body`, a structure: told by its field numbers, which the names record). Each fragment is written as
  state.rs writes a state, so one content is one κ; a reference the guest wrote back for a value it never read names a
  fragment of the cut, and the same value written in place is cut to that fragment, so a state's κ does not depend on
  which of its parts a run read. `open(κ)` restores the root fragment, `openRoot` answers `holo_needs` from the store (checked, once per
  opening, as code), the catalog names the root fragment, `joinState` writes a state whole again (`settledState`,
  `host/ondemand-test.mjs`), and `host/fragments-test.mjs` checks runs from the cut against runs from the whole state
  and from a cut at every value: answers and the states left byte-identical.
* **The warm-up keeps the library lowered.** A session keeps the bodies it lowers across requests again
  (`App.Session::answered` keeps them, by path only: a body sent again is decoded for its path, not lowered), and the
  warm-up's first unit is sent the whole library (`app/host/check.mjs` warmState). The JavaScript checkpoint holds the
  realm and all 549 prelude bodies lowered, 2,003,465 bytes whole, as 39,296 fragments (6.57 MB together, root 593
  bytes), and a corpus program loads nothing: one round each.
* **Measured** (8 Dec, main at ee2f802 against this, the corpus's 181 programs each run once at its least fuel from the
  checkpoint, reads counted through a recording store as working-set.mjs counts them; guest steps on the profiling
  guest). The cut was chosen by measuring each part of it on the checkpoint without bodies (324,365 bytes whole):

  | cut | fragments, bytes | a program reads |
  | --- | --- | --- |
  | cells | 1,737, 1,262,993 | 239 fragments, 288,386 bytes |
  | cells, a value two fragments hold cut apart | 3,705, 1,258,554 | 374, 262,816 |
  | cells and the value each holds | 3,462, 1,394,388 | 268, 157,885 |
  | both | 5,200, 1,363,153 | 399, 168,710 |

  The fragments of the cells cut hold 3.9 times the state, but not because they repeat structure: cutting every
  shared value apart leaves them as large (25,585 references of 33 bytes each, 844 KB), and with the bodies kept it
  made 16,815 fragments of 6.09 MB, read 1,048 a program, 378,739 bytes, against 402 and 322,382 without. So a shared
  value is written in each fragment that holds it. Cutting a cell's value from the node is what pays: walking the
  Braun tree (and rebuilding its path when a run allocates, which passes through the oldest cells) reads the nodes,
  not the objects in them. A shelf keyed by the payload too (as before) had a run read 67 shelf nodes of 1.7 KB each,
  their keys, to find bodies it was sent; by path only, 9.6 KB. With the library kept lowered (2,003,465 bytes whole),
  the cells, the value each holds, the shelf and the bodies made 4,648 fragments of 3.81 MB, of which a program read
  345, 204,129 bytes: the objects it looked at were most of it (json/01: 151 KB of 43 objects, the global object alone
  89 KB, read whole by every global lookup). Cutting each core tuple too, the property tries' nodes among them, made
  39,296 fragments of 6.57 MB, of which a program reads 683, 127,653 bytes (json/01: 1,123, 213 KB), the same guest
  steps. Before and after:

  | per program, mean | whole checkpoint | split, library kept lowered |
  | --- | --- | --- |
  | bytes read | 1,366,513 | 1,149,758 |
  | of the checkpoint | 324,365 (1 object) | 127,653 (683 of 39,296 fragments) |
  | library bodies and index | 16,502 | 11,674 |
  | code | 657,705 | 642,586 |
  | rounds | 2.79 | 1 |
  | corpus guest steps | 266.1 million | 206.7 million |

  JsTrue reads 64 of the fragments, 10,147 bytes (working-set.mjs; 97,817 before the tuples were cut). What a program
  still reads of the checkpoint is the heap's paths (json/01: 499 of 1,822 cells, 66 KB), the paths of the property
  tries it looks up (486 of 34,649 tuples, 71 KB), the objects themselves (43 of 1,535, 7 KB) and the bodies it calls
  (16 of 551, 59 KB). Answers are byte-identical and least fuels unchanged (181/181 corpus, 9/9 modules, 208 Rust
  cases, the shapes graph, every root's checks, ondemand-test, the equations).
* **A cut by a value's own type** (8 Dec). The cut above also wrote as a fragment every value a cell holds, wherever
  its type: a rule of the value's holder, not of the value. The same value held only elsewhere stayed in place, so one
  content could be written two ways: a state the guest wrote back with a cell's object still a reference where the
  cell itself was never read, and the same object read in place under a tuple, split to another root κ than the
  whole state did. Cells hold core data values (`Value.adt`: 1,541 of the JavaScript checkpoint's 1,822 cells, the
  rest pointers, uninitialised cells and a few numbers), so the cut now names `Value.adt` itself, wherever it is, and
  has no holders: what is a fragment is a function of the value alone. `host/fragments-test.mjs` checks it: each root's
  checkpoint split, then split again from its root fragment, joined whole, and joined with every other reference read
  and the rest kept (and the reverse), gives the same root κ and fragments, and a run from the cut leaves the state κ a
  run from the whole state does; the cut with holders gave the JavaScript checkpoint another κ from both partial
  joins. Measured as above (the corpus's 181 programs once each at their least fuel; fragments supplied counted by
  `openRoot`'s `told`, guest steps on the profiling guest), against the cut with holders and the other cuts by type
  that hold what cells hold:

  | cut | checkpoint fragments, bytes stored | a program reads, mean | json/01 |
  | --- | --- | --- | --- |
  | with holders (before) | 39,296, 6,569,630 | 682 fragments, 127,060 bytes | 1,122, 212,749 |
  | no `Value.adt` (cells' objects in the nodes) | 37,572, 6,432,823 | 651, 142,838 | 1,075, 245,839 |
  | `Value.adt` (now) | 41,167, 6,611,293 | 748, 129,768 | 1,239, 218,475 |
  | and `Value.pointer` | 42,625, 6,760,799 | 776, 132,440 | 1,284, 222,637 |
  | and `Value.reference`, `Value.closure` | 41,757, 6,653,603 | 767, 131,133 | 1,272, 220,820 |
  | and `Value.pointer`, `Value.int` | 48,804, 7,725,833 | 918, 149,608 | 1,442, 246,183 |

  A program reads 2% more bytes than with holders (the objects a property holds, read apart from the trie node that
  holds them: 96 objects of 12.6 KB where 26 of 4.5 KB were cut, the tuples 44.3 KB where they were 48.4), and the
  same 206.7 million guest steps in all, one round each. JsTrue reads 70 fragments, 10,091 bytes (was 64, 10,147).
  The fragments together are 3.3 times the state whole (6.61 MB for 2.00 MB) as before (6.57): 1.52 MB of it is each
  fragment's head (its magic, program digest and count, 37 bytes), 2.32 MB its 70,421 references (33 bytes each), and
  2.76 MB the values written, where they were 2.94 MB: a value two fragments hold is written in each, and cutting
  every object, not only those a cell holds, writes 175 KB fewer values twice, but costs 1,871 more heads and 4,473
  more references. Answers byte-identical and least fuels unchanged (181/181 corpus, 9/9 modules, 208 Rust cases,
  the shapes graph, every root's checks, ondemand-test, fragments-test, the equations).
* **A run's fresh cells are its own** (8 Dec). A Braun tree branches on an address's low bit, so a cell allocated at
  a fresh address rebuilt the path to it through the oldest cells, a different path for each: a run read old nodes
  only because it allocated. A heap is now two generations (core/INTERFACE.md, Heap): the cells below its base are an
  old tree and those a run allocates a young one, so an allocation's path never crosses an old cell. The realm's
  store is settled when it is checkpointed (App.Drive: its young cells folded into the old tree, which is then
  `cellsOf` its cells, so the checkpoint's κ is a function of its cells however they were allocated), and the jets
  that read a heap cell (walkChain, walkEntry, walkEntryAt, calleeOf) route as `arrayGet` does. Measured as above
  (the corpus's 181 programs once each at their least fuel, the cut by `Value.adt`): a program reads 594 fragments,
  109,515 bytes (was 748, 129,768); json/01 885, 171,013 (was 1,239, 218,475); arrays/11 493 (was 775); unicode/04
  6,301 (was 7,347); 197.9 million guest steps (was 196.9: each heap read compares the address with the base).
  Answers byte-identical.
* **Measured** (7 Dec, `app/host/profile.mjs`, which counts each function's own steps on a profiling build
  of the guest, `tools/guest.sh profile`). The js-true unit went from 20 rounds and 20.0 billion steps
  (18 min) to 2 rounds and 0.39 billion steps (22 s). Two changes did this: reach, and folding constant
  calls at link (`app/host/program.mjs`: a glyph such as `Text::code b"("` is one constant node, not a call
  per byte read). Core's block, statement and value lookups then became one `prim index` each, and the
  guest reads a list in place up to the position asked for, so the same unit now takes 0.20 billion steps
  (12 s). What remains is spread out: the term reader's byte classes (about 40%) and the JS runtime's own
  work. A byte-class table would make the reader cheaper on the guest, but the kernel runs out of memory
  building one in the reader's theorems, so the reader keeps its comparisons.

## Module graph

A program is not one unit of source: it is modules that import each other, its own and its dependencies'. Each
module compiles to κ objects of its own, and a linker resolves the imports by κ (`app/host/modules.mjs`). Decided from
the principles above:

* **A module is what one front end run compiles**: a Rust crate, a JavaScript file. Its bodies are κ objects exactly as
  library bodies are (the packed bytes `App.Decode.*::decodeBody` reads), and one module object names them:
  `uor-x/kappa-module/2` {language, name, bodies: κ, imports: [name]}, `bodies` the root of a path trie (as a library
  index is) whose value for each body's path is its κ and its loads: what the body calls by a name its source fixes.
  `imports` names the modules it needs, by the name the front end resolved them to. A large crate's module object
  stays one small object, and a run reads only the trie nodes on the way to the bodies it reaches.
* **A module names no other module's κ.** Its bodies are the same bytes whatever the modules it imports hold, so a
  change to a dependency re-addresses only the dependency, two programs that share a module share its objects, and
  modules may import each other (cycles) without breaking the Merkle order of κ.
* **The link names every module by κ.** `linkModules` takes the modules and an entry and writes a
  `uor-x/kappa-graph/2` {language, entry, modules: κ, symbols: κ, base, unresolved}, `modules` a trie of each
  module's name to its κ and `symbols` a path trie of each path to the κ of the module that defines it: each import
  resolved to the κ of the module of that name, only the modules the entry reaches, each path defined once (a path two modules
  define, or a module and the base, is refused, as an import no module answers is). `base` is the κ of what the modules
  link against: the language's library index, or another graph, so a dependency set linked once is the base of every
  program that uses it. `unresolved` records the paths a body loads that nothing defines: a run that reaches one reads it
  as `unlinked path`, as core does.
* **A graph is a library.** `openModuleGraph` gives the shape `openLibrary` gives ({label, paths, has, body, reach}),
  so a run loads module bodies through `uor.load` exactly as it loads library bodies (`withLibrary`), and the request's
  answer is kept under the graph's κ. It reads the graph object when opened, the symbol trie's nodes on the way to a
  path, a module object and its trie's nodes on the way to a path of it, and the base the first time a path falls
  through to it: a run reads only the objects it reaches, whatever the program's size.

### Rust crates

* **Rust.** A crate is a module. `uorx-mir modules` (rust/frontend/src/graph.rs) embeds a cargo workspace's crates in
  dependency order, each linked as a library with core and the crates before it, so each body's path is qualified by
  its crate's name and a call into another crate names the body that crate's module defines. A module's bodies are
  packed from LexLean's snapshot as library bodies are; its `loads` are the callee paths of the body's MIR calls, read
  from the IR; its imports are cargo's resolve. rust/examples/graph.mjs links the modules from the entry against the
  rust library index (the base) and runs the entry's tests as a unit whose program holds no body (tools/roots.sh runs
  it after the rust fixtures). For examples/shapes (three no_std crates: a trait and generics in one, their uses and
  implementations in the others, panics raised across crates), all 9 tests give rustc's verdict.

### JavaScript modules

A JavaScript program of many files runs this way (`js/frontend/modules.mjs`, `js/harness/guest/modules.mjs`):

* **A file is a module, each function a body.** TypeScript emits the file as CommonJS (target ES5, the same faithful
  emit as a script), and the front end lowers its top level as node's module wrapper function (`exports, require,
  module, __filename, __dirname`). Every function of it is a `Js.Syntax::Body` of its own under the module's path
  namespace `js/m/<name>/f<i>`, the wrapper `f0`; `name` is the file's path from the program's root, or
  `<package>@<version>/<path>` for a file of a package, as TypeScript's resolution names it. So two modules never
  define one path.
* **A function names its body by path.** `Js.Syntax::Function` has `path : Option String`: a stub, a function whose
  closures run another body, names that body's path (a library object's inner function, another module's wrapper),
  and `Js.Lower` lowers only the functions that name none. The prelude's objects (`js/pf<i>`) and a module's bodies are
  the same kind of object; `Js.Lower::lowerLibrary` lowers either under its `path`.
* **A require is resolved when compiled, never by text.** A `require("<literal>")` of the emit is resolved by
  TypeScript's own module resolution (node's algorithm, to code, not declarations) and compiled as
  `__require(name, wrapper)` (`js/prelude/lib/modules.js`), `wrapper` a stub naming the required module's `f0`. The
  body lists that path in its `loads`, and the module the name in its `imports`, so the link resolves it by κ and the
  host sends the wrapper with the body that requires it. A require of anything but a string literal is an
  `unsupported` node: the run is refused, as a regular expression is.
* **The realm keeps modules as node does.** `__require` keeps each module object by name: a wrapper runs once, every
  require gives its exports, a cycle sees the exports so far, and a module whose wrapper throws is forgotten.
* **The unit carries only the entry script**, whose `main()` requires the entry module and calls its `main()`, under
  the corpus observer. The run's library is the program's graph (`openModuleGraph`), linked against the javascript
  library index, and the first round carries what the entry's wrapper reaches.

## Next

* **Proofs.** Each member proves its theorems with `lexlean verify`. Keyed by declaration κ, a verdict
  belongs beside the object it judges: store prism-code's per-declaration verdicts as κ objects that
  the root names.
* **Publishing.** A root and its objects are what a Verdant catalog pins and verdant-x carries
  (OPFS, IPNS). A holo for holospace is one rendering of a root, built when one is wanted.
