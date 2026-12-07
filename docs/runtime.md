# How uor-x runs: Verdant, with prism-code

uor-x has one runtime, Verdant. Nothing in uor-x compiles, certifies or evaluates a program by
any other path.

## The three parts and what each does

| Part | Role for uor-x |
| --- | --- |
| **prism-code** (npm) | The builder and the gate. LexLean and Lean's kernel run as WebAssembly, and each is admitted only by its BLAKE3 κ-label. `check` proves every theorem and caches each verdict under the κ of the declaration and everything it rests on, so a change re-proves only what it touches. `build` writes one holo: the model's semantic snapshot as data, the pinned evaluator guest (`guest/evaluator.wasm`, 27,916 B) and the acceptance vectors, which are replayed before the holo is accepted. |
| **Verdant Engine** (afflom/verdant-engine) | The runtime. Its locked worker runtime (`site/worker-runtime`, prism-code's runtime vendored by SHA-256) verifies a holo, instantiates the guest and answers `dispatch` and `acceptance`; only identities and results cross the worker boundary (`site/guest-worker.mjs`). It adds stepping sessions (`hologram:guest/core-wasm@2`, `holo_step`), checkpoints named by κ (`core-wasm@3`), capsules and catalog pins named by κ, and a κ transition cache (`runtime_monoid.rs`). |
| **verdant-x** (afflom/verdant-x) | The container on Verdant Engine: a helper's identity, its storage (IndexedDB, OPFS), its transport (IPNS) and the host effects a guest may not perform itself. |

## uor-x as a Verdant application

1. **κ objects and κ-roots, not packages** (`docs/kappa-root.md`). Every definition uor-x runs is a
   κ object in a κ store, and the objects form a Merkle graph. Each language has a κ-root naming the
   pinned evaluator guest, `App.Holo`'s text application and its entry
   (`dispatch = App.Export::run`). A request is `<media type>\n<unit container>`, and the answer is the
   facet's bytes or a typed refusal. Opening a root links the objects it reaches with prism-code's
   `encodeProgram` and `linkGuest`, and runs them with prism-code's runtime. A catalog names each root
   by κ, as Verdant's catalog pins do. A unit loads only what its language's root reaches, so a Rust
   unit never reads a JavaScript object, and objects the roots share are stored once.
2. **One evaluator.** Inside a root, `UorXCore.Eval` is the only evaluator. Language steps are
   first-order: a native call stops with `Outcome.native`, and the app's `drive` dispatches it by
   name to `UorXRust.Natives` or `UorXJs.Js.Runtime` and resumes (natives read no fuel). The guest runs no
   closures. It is prism-code's evaluator guest with integers as wide as their values (`app/guest`,
   `docs/kappa-root.md`): Verdant is the base, and its 128-bit cap is not a limit of uor-x.
3. **Everything κ-addressed.**
   * A unit container is named by its κ, and so are every object, every root and the linked guest.
   * An answer is cached under κ(root) and κ(request), as Verdant's transition cache does: a
     conversion already made is fetched, not repeated.
   * A library body (Rust core and std, the ECMAScript built-ins) is stored once by κ. A program
     that calls one stops with the resumable effect `uor.load`, and the host continues it with the
     body from the store (`Eval::continueWith`). No program carries a copy.
4. **Bounded requests.** A program is converted one unit at a time and the host assembles the bag
   (`data/<unit>/<media type>`). A long evaluation runs on a fuel budget and resumes, so no single
   request has to hold a whole program.
5. **Proofs where they belong.** Lean's kernel proves the laws: routing, fuel, the heap, resume,
   and the readers' round trips. Examples on whole programs are acceptance vectors that the guest
   replays. Nothing is proved by evaluating a large input in the kernel, and nothing produces a
   monolithic certificate.

## What this replaced

* The rust-std production export (`production-request.json` and the `runCore`, `runRust` and
  `runJavaScript` roots). Its certificates were 35 MB or more, and checking them exhausted 15 GB.
* The LexLean 0.4.0 export rewrites (`tools/certifiable.sh` and the scripts it ran).
* The Lean `#eval` runner (`tools/run-model.py`). A root answers the example bag in 3.8 s, and in
  0.5 s from the κ store. `tools/lean-compile.py` stays only for `tools/axioms-all.py`.

* Holos as packages: one holo of 17.3 MB, then one per language (5.7, 10.1 and 11.7 MB), each
  carrying its own copy of the shared code and a semantic snapshot about ten times its program's size.
  A root names objects instead, and objects are stored once.

## Where each check runs

* `tools/roots.sh` builds the κ objects and roots. For each language, `tools/closure.py` writes the
  declarations App.Holo reaches as one LexLean project without theorems, linking in that language's
  `App.Language` variant. prism-code locks it, LexLean takes its semantic snapshot, and
  `app/host/roots.mjs` stores the objects and the root, then replays the root's acceptance vectors
  before `catalog.json` names it. The same sources give the same κ.
* Each member proves its own theorems with `lexlean verify`, beside the definitions they are about.
  prism-code's kernel path does not lower product types yet, so theorems stay in the members.

## Open

* The members still verify with LexLean 0.4.0 on Lean v4.32.1. The roots already run on prism-code's
  LexLean (v4.32.2). Moving the members' proofs over too means proving through prism-code, since its
  LexLean is the only one on v4.32.2 that reads `lexlean/project/1`. Native LexLean 0.4.4 refuses
  that schema. `tools/prove.sh MEMBER` does this: tools/closure.py assembles the member's scope as
  one project (`member:` mode, theorems kept, [limits] derived), and `prism-code check` proves it
  with Lean's kernel. As of prism-code 0.11.14 (6 Dec), its kernel path refuses all five members
  before proving anything. It reports this as "a limit of this prover, not a verdict":
  - core: function types
  - facets: `utf8_encode` over String
  - app: products
  - rust: mutual recursion
  - js: pair types
  The pin stays at v4.32.1 until a prism-code release covers these. Then the bump is the
  `lean_toolchain` line and `tools/prove.sh` per member.
* Units still carry every body they call. Library bodies (Rust core and std, the ECMAScript
  built-ins) will come from a κ store through `uor.load` once a body store exists. That shrinks
  requests.
