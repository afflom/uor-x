# How uor-x runs: Verdant, with prism-code

uor-x has one runtime, Verdant. Nothing in uor-x compiles, certifies or evaluates a program by
any other path.

## The three parts and what each does

| Part | Role for uor-x |
| --- | --- |
| **prism-code** (npm) | The builder and the gate. LexLean and Lean's kernel run as WebAssembly, and each is admitted only by its BLAKE3 κ-label. `check` proves every theorem and caches each verdict under the κ of the declaration and everything it rests on, so a change re-proves only what it touches. `build` writes one holo: the model's semantic snapshot as data, the pinned evaluator guest (`guest/evaluator.wasm`) and the acceptance vectors, which are replayed before the holo is accepted. |
| **Verdant Engine** (afflom/verdant-engine) | The runtime. Its locked worker runtime (`site/worker-runtime`, prism-code's runtime vendored by SHA-256) verifies a holo, instantiates the guest and answers `dispatch` and `acceptance`; only identities and results cross the worker boundary (`site/guest-worker.mjs`). It adds stepping sessions (`hologram:guest/core-wasm@2`, `holo_step`), checkpoints named by κ (`core-wasm@3`), capsules and catalog pins named by κ, and a κ transition cache (`runtime_monoid.rs`). |
| **verdant-x** (afflom/verdant-x) | The container on Verdant Engine: a helper's identity, its storage (IndexedDB, OPFS), its transport (IPNS) and the host effects a guest may not perform itself. |

## uor-x as a Verdant application

1. **κ objects and κ-roots, not packages** (`docs/kappa-root.md`). Every definition uor-x runs is a
   κ object in a κ store, and the objects form a Merkle graph. Each language has a κ-root naming the
   pinned evaluator guest, `App.Holo`'s text application and its entry
   (`dispatch = App.Export::run`). A request is `<media type>\n<unit container>`, and the answer is the
   facet's bytes or a typed refusal. Making a root compiles the objects it reaches, each function to a code
   object of its own (prism-code's `encodeProgram`, split), and links a skeleton of them to the guest with
   `linkGuest`; a run links each function's code when it first calls it, so it reads only the code it reaches. A catalog names each root
   by κ, as Verdant's catalog pins do. A unit loads only what its language's root reaches, so a Rust
   unit never reads a JavaScript object, and objects the roots share are stored once.
2. **One evaluator.** Inside a root, `UorXCore.Eval` is the only evaluator. Language steps are
   first-order: a native call stops with `Outcome.native`, and the app's `drive` dispatches it by
   name to `UorXRust.Natives` or `UorXJs.Js.Runtime` and resumes (natives read no fuel). The guest runs no
   closures. It is prism-code's evaluator guest with integers as wide as their values (`app/guest`,
   `docs/kappa-root.md`): Verdant is the base, and its 128-bit cap is not a limit of uor-x.
3. **Everything κ-addressed.**
   * A unit container is named by its κ, and so are every object, every root, each function's code, the skeleton and the
     linked guests, which the root names.
   * An answer is cached under the κ of the guest and of the request (with the checkpoint, the library and
     the bodies sent first, for a session), as Verdant's transition cache does: a conversion already made is
     fetched, not repeated.
   * A library body (Rust core and std, the ECMAScript built-ins) is stored once by κ. A program
     that calls one stops with the resumable effect `uor.load`. `App.Drive` continues it in place with the
     body (`Eval::continueWith`) when the language holds it (the session's decoded JavaScript bodies, the Rust
     bodies the unit carries, lowered as it is read), and otherwise answers `load: <path>`, and the host sends the body from the
     store. No program carries a copy, and in a session a load never re-runs a program: the next round
     continues the runs the last one stopped.
   * **Sessions and checkpoints.** A root whose model offers a session (`App.Holo` step and initial) is
     also linked for Verdant's checkpoint world (`hologram:guest/core-wasm@3`, `app/host/link.mjs`). The
     session state is `App.Session`'s cache: the realm the language's prelude leaves (JavaScript's, up to its
     `js.prelude` checkpoint); the library bodies its runs reached, lowered, keyed by path (the warm-up sends the
     whole library, so a checkpoint holds every body lowered once); and, while a request's rounds continue, the
     unit as the session read it and each of its runs where it stopped. The guest writes the state canonically
     (`app/guest/src/state.rs`), and the host splits it into fragments by a value's own type: the realm's heap
     cells, core data values and tuples, the body shelf's nodes and the bodies (`app/host/state.mjs`), so a state
     has one κ, its root fragment's, and a run reads only the fragments it looks into. `app/host/roots.mjs` warms
     one session per root on its checks, and the catalog names that checkpoint; every unit starts from it and
     fetches the bodies it reaches beyond it from the store. A session's load round sends only the records it adds,
     as a load reply (`App.Container::reply`), which continues the runs the last round stopped with the unit as
     the session read it (`App.Export::step`), so a round reads and lowers only its new bodies.
     A session's answer is still the stateless entry's to the whole request (`App.Export::run` is the step from
     the empty cache, whose rounds send the whole request and run again from the start).
   * **Jets.** The root's code is compiled with a jet table (`app/host/program.mjs` JETS): definitions whose closure has
     a pinned digest run as one guest primitive. prism-code's are sha256 and sha512. uor-x's are base's
     powers and bit lengths, core's heap (a Braun tree of cells) and its lookup of a body by path; base's IEEE
     arithmetic (`float_add`, `float_sub`, `float_mul`, `float_div`, `float_round` and the format's constants,
     generic in the format's `e` and `m`, `app/guest/src/float.rs`); JavaScript's arrays and strings (Braun
     trees of tuples, and their building from a list), its ratio rounding, UTF-8 decoding, property-key
     matching and the property trie's walk and insertion; the facets' writing of a string literal (Facets.Text
     lexString); the reading of a packed value's numbers (App.Decode.Packed natAt); and core's step in the top
     frame's own locals (`assign_local`, `jump_local`: Eval assignLocal and jumpLocal, which stepFrame and
     evalTerminator try before their general path; core/INTERFACE.md lists the definitions they freeze). Each reproduces its
     definition's value for every input, and is checked against the model on random inputs. A jet may take, after
     the arguments, constructor tags, field numbers, the model's own constants, or the model's own definitions
     applied to its arguments (`extra`; the float jets take their rounding widths so), so the guest holds none of
     the model's numbers. A program that calls a jetted definition whose digest changed is refused, so
     the change is seen and pinned again.
4. **Bounded requests.** A program is converted one unit at a time and the host assembles the bag
   (`data/<unit>/<media type>`). A long evaluation runs on a fuel budget and resumes, so no single
   request has to hold a whole program.
5. **Proofs where they belong.** Lean's kernel proves the laws: routing, fuel, the heap, resume,
   and the readers' round trips. A closed equation that only computes (on text above all, through
   `prim utf8_encode`) is an equation check that the guest evaluates (`tools/equations.sh`,
   `app/README.md` "Equation checks"): Verdant is the runtime, so what it computes is what is
   checked. Examples on whole programs are acceptance vectors that the guest replays. Nothing is
   proved by evaluating a large input in the kernel, and nothing produces a monolithic certificate.

## What this replaced

* The rust-std production export (`production-request.json` and the `runCore`, `runRust` and
  `runJavaScript` roots). Its certificates were 35 MB or more, and checking them exhausted 15 GB.
* The LexLean 0.4.0 export rewrites (`tools/certifiable.sh` and the scripts it ran).
* The Lean `#eval` runner (`tools/run-model.py`). A root answers the example bag in 3.8 s, and in
  0.5 s from the κ store.
* A second toolchain. The members verified with LexLean 0.4.0 on Lean v4.32.1 while the roots ran on
  prism-code's LexLean (v4.32.2), with copies kept in step by hand: a closure writer, a limits deriver,
  Lean-runtime copies, scratch verify loops, regex readers of LexLean text. Now `tools/lexlean.sh` builds
  natively the LexLean commit prism-code runs as WebAssembly, so the members, the roots and prism-code read
  every model with one LexLean and one Lean, and every tool takes structure from LexLean's own output (its
  semantic snapshot and JSON diagnostics).

* Holos as packages: one holo of 17.3 MB, then one per language (5.7, 10.1 and 11.7 MB), each
  carrying its own copy of the shared code and a semantic snapshot about ten times its program's size.
  A root names objects instead, and objects are stored once.

## Where each check runs

* `tools/roots.sh` builds the κ objects and roots. LexLean takes the semantic snapshot of app/ (every
  member it imports included). For each language, `app/host/roots.mjs` reads that language's
  `App.Language` variant in its place, stores the objects the application reaches and the root, then
  replays the root's acceptance vectors and runs real units before `catalog.json` names it. The same
  sources give the same κ.
* Each member proves its own theorems with `lexlean verify`, beside the definitions they are about.
  prism-code's kernel path does not lower product types yet, so theorems stay in the members.
* Each member's equation scope (`MEMBER/equations/`, where it has one) runs on the guest:
  `tools/verify.sh MEMBER` verifies the kernel scope and then runs `tools/equations.sh MEMBER`.

## Open

* Every member verifies with native LexLean at the commit prism-code pins (Lean v4.32.2). prism-code's own kernel path (`prism-code check`) still
  refuses each member before proving anything, as of 0.11.14, reporting "a limit of this prover, not
  a verdict": core function types, facets `utf8_encode` over String, app products, rust mutual
  recursion, js pair types. Proofs stay in each member's `lexlean verify` until it covers these.
