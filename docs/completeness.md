# What complete means for uor-x, and the work left

Audited 8 December 2026 against main `0f92e21`, and restructured the same day around core Wasm 3.0 as the machine domain. This is a read-only audit: no code was changed for it.

## The definition

UOR is the frame. uor-x maps programs onto the UOR Atlas, as vTensor maps GGML's backend contract and as
any other domain (LCNF, a file format, a model) is mapped. In UOR's own terms (ADR-058, ADR-059, the
morphism namespace and uor-addr's conformance rules), mapping a domain onto the Atlas means:

1. **A grounding map** from the domain onto UOR data, total over the domain's own established standard,
   which is the authority. For uor-x the authorities are the WebAssembly 3.0 spec (group W), rustc's MIR and ECMA-262 (groups R and J).
2. **One canonical form and one κ-derivation.** κ is the hash of a canonical form a declared model produces,
   not of raw bytes. At tier T2 two forms with one meaning share one κ, because the model's rules normalise
   them to one form. The Atlas, inside E8, is the codomain that κ is read in.
3. **Closure.** A route calls nothing outside the foundation vocabulary, so an unanswered host call or an
   `unlinked` breaks conformance (group M).
4. **A replayable trace and a projection back**, with round-trip coherence: the ontology's completeness
   criterion.
5. **Conformance is pass or fail:** the same κ on every conforming substrate.

### The domains and how they join

* **Core Wasm 3.0 is the machine domain** (group W). It is the floor under everything uor-x touches: rustc
  compiles Rust to it, LexLean production reaches it through Rust (as uor-x's own evaluator guest and every
  prism-code guest do, built for wasm32-unknown-unknown with zero imports), and JS reaches it as an engine
  guest. Its spec is closed and machine-readable: 499 instructions, written in SpecTec, which also emits an
  AST, a Rocq model and the official test suite (62,765 assertions). It has no undefined behaviour and a
  deterministic profile. The register for it (U1, U2) comes from SpecTec's AST, not from hand-written lists.
* **A computation is an object** (straight-wasm's `linkRequest`): a `core-wasm@1` guest with its request
  linked in is one file with zero imports, and opening it computes the answer. Its identity is the guest's
  κ, the request and the response; the file is a derived, reproducible artifact. Zero imports is the
  closure condition, checked mechanically.
* **Rust's MIR and ECMA-262 are source domains** (groups R and J), each with its own meaning, joined to the
  wasm domain by compile edges (group E). A program's source meaning lives in R or J; its executable
  meaning lives in W; the edge says how they relate.
* **The machine** (group M) is the evaluator, loading and proofs that run all of it on Verdant. **The UOR
  mapping** (group U) is the register, canonical forms, κ, projection, trace and substrate independence.

### What the wasm floor costs, stated plainly

* **Trust.** A compile edge from MIR to wasm is rustc with LLVM, and nothing proves it. Until an edge is
  checked per program (translation validation against R's model) or proved, a program's executable
  meaning rests on the compiler's correctness, and its source meaning on R's model alone. JS has no
  compiler to wasm that covers the language: its edge is an engine (QuickJS or another) running as a wasm
  guest, so its executable meaning is that engine's, measured by test262, until J's model checks it.
* **Tier T1.** The κ of compiled wasm depends on the toolchain version, flags and link order. It is a form
  κ. Meaning κ (tier T2) needs a proved canonical form of wasm (W9) and equivalence edges back to the
  source domain (E5).
* **Source-level UB is gone below the edge.** MIR's UB and ECMA-262's abstract operations have been
  compiled away by the time a program is wasm. Questions about them are answered in R and J, not W.

The source domains are complete when each language uor-x reads is modelled whole, by construction, in
LexLean:
The grounding map is complete when each language uor-x reads is modelled whole, by construction, in
LexLean:

* **Rust:** every construct rustc's MIR defines (`rustc_middle::mir`, rustc 1.97.1 as pinned in
  `rust/frontend/src/mir/spec.rs`) has a total semantics in `rust/src` and `core`, for every type it applies
  to. So does every intrinsic, every lang item with no body, and every system call std makes (as a host
  effect). Miri is rustc's reference interpreter for MIR, and its memory model (allocations, provenance,
  bytes) is the reference for the memory items below.
* **JavaScript and TypeScript:** every clause of ECMA-262 16th edition (ES2025) has a model in `js/src/Js`,
  `core` and the prelude, as the spec defines it, plus TypeScript's erasable and emitted syntax. RegExp is
  in scope. The ban on regex covers uor-x's own implementation and tools only.
* **The machine** (core, linker, loading, app): no in-scope program reaches a refusal, an `unlinked`, an
  `undefined` or an unanswered effect except by the program's own meaning (its UB, its panic, its throw).
  Every evaluator property that the interface states is proved.

Tests and examples do not define completeness. A row is open while its semantics is missing or is limited
to the shapes some fixture uses. Agreement with rustc or node is a check on the model, not its definition.

This list is finite because the specs are closed. The Rust library areas (core, alloc, std, and crates
such as `regex`) need no rows of their own. Their bodies are rustc's own MIR, so they run once every MIR
construct, intrinsic, lang item and system call below is modelled. The same holds for npm packages and
ECMA-262. Each library area appears only as a "done when" check under the group that unblocks it.

### How LexLean relates to Rust, and LCNF

Read in LexLean's source at the commit prism-code pins (9ba600d) and Lean 4's (`src/Lean/Compiler/LCNF`):

* `lexlean production` turns a LexLean root into a Rust crate. Certificates A, B and E per root relate the
  Lean definition, LexLean's closed calculus and its own Rust machine (`RustSemantics`: immutable values,
  ownership erased, no `&mut`, heap, traits, generics, floats or unsafe). rustc's agreement is a
  differential test.
* LCNF enters at verification stage 12, "named-root extraction" (SPEC §22.10). LexLean runs Lean's own
  `LCNF.toDecl` at `Phase.base`, with no passes after it, on each root. A LexLean tooling module
  (`language/lcnf-1.2/tooling/src/Extract.lex.tex`) serialises the pure `Decl`/`Code`, against a registry of
  Lean's interface pinned by SHA-256 (LLV7012 on drift). LexLean checks that Lean's runtime closure equals
  its own production closure (LLV7011), and publishes the result as `production/compiler-input.json`. The
  SPEC names this the input for a LexLean-authored compiler that reads Lean only through Lean's own compiler
  front end. The Lean to LCNF to Rust generator today is the external oracle lean4-prod, held as evidence.
* No certificate mentions LCNF, the lowering to the calculus reads LexLean's IR, and LexLean has no LCNF
  semantics. The direction is Lean to LCNF only.

What follows for this definition:

* LCNF is the closed yardstick for LexLean's own Lean-to-Rust path: about 17 pure constructors (`let`,
  `fun`, `jp`, `jmp`, `cases`, `return`, `unreach`; literal, erased, projection, constant and variable
  values) plus externs. That is the path for uor-x's own model, not for the programs it reads.
* Pure LCNF has no places, addresses, borrows, raw pointers, bytes or unwinding, and effects only as
  monads. A user's Rust or JS program reaches LCNF only as data run by an interpreter (the interpreter's
  LCNF, the same for every program) or by functionalisation, which today (Aeneas) covers safe Rust and
  not std's own bodies. So user programs stay defined by rustc's MIR and ECMA-262, as above.
* For κ naming meaning: LCNF is one more domain to map onto the Atlas, with its own canonical form. It
  cannot be the canonical form for programs: it is deterministic only for one Lean version, options and
  attribute set, its passes are heuristic, its hash is not alpha-invariant, and `implemented_by`/`extern`
  make it an execution class, not a kernel meaning. The program domain's canonical form is core's normal
  form by `UorXCore.Laws` (group U), which can borrow LCNF's design: A-normal form, join points, cases on
  variables, erased types and alpha-normal ids. Meanings across domains (a core program and its LCNF, say)
  are joined by proven equivalence edges.

## Totals

| Group | Open items |
|---|---|
| W Core Wasm 3.0, the machine domain | 12 |
| E Compile edges from the source domains to wasm | 7 |
| R Rust MIR, a source domain | 58 |
| J ECMA-262 and TypeScript, a source domain | 69 |
| M The machine (core, linker, loading, app, proofs, tools) | 33 |
| U The UOR mapping: canonical form, κ, projection, trace, register | 9 |
| **Total** | **188** |

Where the audit stands now, by row of each spec (n/a rows are MIR variants that cannot occur in the
phase uor-x reads, or that rustc has removed):

| Spec | Rows | Modelled | Partial | Missing | n/a |
|---|---|---|---|---|---|
| MIR constructs | 164 | 63 | 50 | 21 | 30 |
| Rust types, memory, linkage, library areas | 155 | 49 | 46 | 56 | 4 |
| ECMA-262 + TS | 183 | 80 | 40 | 63 | 0 |
| Machine paths | 129 | 74 | 29 | 26 | 0 |

Of the 188 items below, the 160 in R, J and M are those partial and missing rows merged by the work that closes them; the 9 in U come from UOR's mapping requirements, and the 19 in W and E from the wasm floor. Each group
can go to its own thread. The dependencies between groups are noted where they exist.

---

## W. Core Wasm 3.0, the machine domain

- [ ] W1 Pin the authority: the WebAssembly spec repository at a commit, with SpecTec's sources and the core test suite, and a drift check against it.
- [ ] W2 Generate the register (U1) from SpecTec's AST: every syntax form, instruction, validation rule and execution rule as a unit with one status.
- [ ] W3 A LexLean model of the abstract syntax and binary format (decoding and encoding), total, generated from or checked against SpecTec.
- [ ] W4 Validation: the type system, as a LexLean decision procedure, for every rule in the register.
- [ ] W5 Execution: every instruction (numeric, vector/SIMD, reference, GC structs and arrays, tables, memory incl. memory64 and multi-memory, control incl. tail calls and exception handling), as one total evaluator.
- [ ] W6 Instantiation and linking: imports, exports, start, element and data segments; linking named modules as wasm-merge does, so uor-x's own linker (M3) is this model.
- [ ] W7 The deterministic profile: NaN canonicalisation and relaxed-SIMD choice 0, so every run has one answer.
- [ ] W8 The official test suite run against the model as a check (all 62,765 assertions), with every failure a defect in the model.
- [ ] W9 A canonical form of wasm modules for meaning κ: rewrites (dead code, local renaming, block normalisation and others) each proved to keep the module's meaning in W5.
- [ ] W10 The computation object: (guest κ, request) linked into a zero-import module, its κ, and its response, as κ objects; the linked file as a derived artifact.
- [ ] W11 Imports as the host boundary: every import a guest may have (WASI or Prism worlds) mapped to an effect op with an answerer or a typed refusal (with M2.1).
- [ ] W12 The model runs on Verdant beside native execution, and agreement between the two is checked per run, as jets are checked against their definitions.

Threads and shared memory are not part of Wasm 3.0 and are out of this domain until the spec includes them.

## E. Compile edges from the source domains to wasm

- [ ] E1 The Rust edge: rustc's wasm targets pinned (wasm32-unknown-unknown for import-free guests, a WASI target where std's system layer is needed), with toolchain version and flags recorded in the κ of everything compiled.
- [ ] E2 std's system layer through the edge: every WASI import std makes is an effect in W11 (replaces R7.2 for the executable meaning).
- [ ] E3 The JS edge: a JS engine compiled to wasm as a pinned guest, with the program as its request. Executable JS meaning is that engine's until E5 checks it against J.
- [ ] E4 The LexLean edge: LexLean production to Rust to wasm, recorded as a chain of certified steps (certificates A, B, E, then E1).
- [ ] E5 Checking an edge per program: the source model (R or J) and the wasm model (W) agree on the program's result and effects, run on Verdant. A program is in tier T2 only through a checked edge.
- [ ] E6 Equivalence edges between a source-domain κ and a wasm κ, as κ objects (with U5).
- [ ] E7 Projection back across an edge: from a wasm κ to the source κ it was compiled from (with U6).

## R. Rust MIR, a source domain

These items give Rust its source meaning. With the wasm floor, a Rust program runs through E1 without them; they remain what E5 checks the compiled program against.

### R1. Memory: allocations, bytes and provenance (blocks R2, R3, R7)

Today a value is a tree and a pointer is a path into frame locals (`rust/src/Mir.lex.tex:127-144`). Replace
that with allocations of bytes and pointers of (allocation, offset, metadata), as Miri does, with layouts
derived in the model.

- [ ] R1.1 Pointer equality and order (`Mir.lex.tex:858-859`, `core/src/Eval.lex.tex:400-404`). It blocks every slice iterator (`NonNull::eq`).
- [ ] R1.2 Pointer offset, `arith_offset`, `ptr_offset_from` across one allocation, bounded by it (`Eval:386-390`, `Mir:2218`, `Mir:2643`).
- [ ] R1.3 Pointer to integer and back (expose, with-exposed-provenance, `addr`), with real addresses (`Mir:1875-1944`).
- [ ] R1.4 Slices as (base, start, length): subslices, `split_at`, `from_raw_parts` of a subrange (`Mir:1591`, `Mir:2651`).
- [ ] R1.5 `Subslice` places as views that alias, not copies (`Mir:1336-1340`).
- [ ] R1.6 `str` as UTF-8 bytes: deref, length, `as_bytes`, `from_utf8`, `&str` constants (`Mir:1320`, `Mir:1606`).
- [ ] R1.7 Slice and str arguments held in a caller's memory and borrowed (rust/README.md "Open work").
- [ ] R1.8 Unions as overlapping bytes, with field names kept (`embed.rs:2983`). This also fixes `MaybeUninit`.
- [ ] R1.9 Layout for every type in the model: enum tag and niche encoding, `repr(C)`, `repr(transparent)`, `repr(packed)`, `repr(align)`, pattern types. Today layouts come only from types the dump probed (`layouts.rs`).
- [ ] R1.10 Alignment, modelled and checked.
- [ ] R1.11 Transmute for every layout, with pointer bytes keeping provenance (`Mir:3377`, `Mir:3389`).
- [ ] R1.12 Byte-level copies between differently typed views (`copy`, `copy_nonoverlapping`, `write_bytes`; `Mir:2514`).
- [ ] R1.13 Pointer metadata carried in the pointer: `PtrMetadata`, `ArrayToPointer` (to element 0), `PtrToPtr` and Unsize metadata changes, custom DSTs (`Mir:1591-1607`).
- [ ] R1.14 Deref of an integer-derived pointer, and of a fat pointer held as a tuple or ADT (`Eval:379-383`).
- [ ] R1.15 `StorageLive` and `StorageDead` reset and invalidate storage; `PlaceMention` evaluates its place (`Mir:3892`).
- [ ] R1.16 Constants from any typed allocation: non-integer slices, indirect aggregates of every layout, and any other `Const.other` (`embed.rs:2521-2612`).
- [ ] R1.17 `Discriminant` gives 0 for non-enums, and enum discriminants come from rustc's layout, not the crate's source (`Eval:1404-1470`, `embed.rs:2958`).

### R2. Heap and alloc (needs R1)

- [ ] R2.1 Allocator natives `__rust_alloc`, `__rust_dealloc`, `__rust_realloc`, `__rust_alloc_zeroed` onto core's heap (`Rvalue.allocate` exists; the lowering never emits it, `Lower.lex.tex:90`).
- [ ] R2.2 `Box`: deref of a Box as a place (`Mir:1318`), and `BoxDerefTransmute`.

**Done when:** `Vec`, `String`, `BTreeMap`/`BTreeSet`, `VecDeque`, `BinaryHeap`, `LinkedList`, `Rc`/`Weak`, `Arc` and `format!` run from alloc's own MIR, with no further work of their own.

### R3. Drop, panics and unwinding (needs R2)

- [ ] R3.1 A `Drop` terminator runs drop glue and `Drop::drop`. Today it is a jump (`Mir:3794`, `Lower.lex.tex:417`).
- [ ] R3.2 `panic_impl` and the other `core::panicking` entry points raise a panic with a payload. Today `panic!`, `unwrap` and `expect` end `unlinked`.
- [ ] R3.3 Cleanup blocks are kept and unwind edges lowered to core's `Call.unwind`/catch (`embed.rs:3543-3570`, `Lower.lex.tex:363`).
- [ ] R3.4 `UnwindResume`, `UnwindTerminate`, and `UnwindAction` Continue, Cleanup, Unreachable and Terminate, including aborting on a panic in a no-unwind context.
- [ ] R3.5 `catch_unwind` and panic payloads (`Box<dyn Any>`; needs R4.1).

**Done when:** `RefCell` guards, `Rc` counts and `Vec` deallocation run from library MIR.

### R4. Dispatch, generics and linking of library bodies

- [ ] R4.1 `dyn Trait`: vtables built at Unsize coercions, dyn method calls, upcasting, `vtable_size` and `vtable_align` (`Mir:2697`). This unblocks `fmt` (`&mut dyn Write`) and `Any`.
- [ ] R4.2 Trait-bound calls inside library bodies resolved per instance (`<A as Allocator>::allocate`, `<F as FnMut>::call_mut`, `Step` for ranges). Today these stay `Callee.bound` against an empty dictionary.
- [ ] R4.3 `Callee.bound` resolved through loads: a load reply can add dictionary entries (`Eval:1873-1876`, `Eval:1902-1903`).
- [ ] R4.4 `ClosureFnPointer`: a closure coerced to a fn pointer can be called (`Mir:3690`).
- [ ] R4.5 Comparison and hashing of function values (`Mir:860`, `Eval:624-631`), and calls through a `&fn` or an integer-derived fn pointer (`Eval:1855-1899`).
- [ ] R4.6 A trait method used as a function value at a type parameter (README "Still open").
- [ ] R4.7 Associated constants of user traits at a type parameter, `<T as Trait>::C`.
- [ ] R4.8 Glob uses and glob re-exports (`frontend/src/mir/core.rs:290`).
- [ ] R4.9 One instance shared across crates, and library types printed by re-export across crates (README:243-246).
- [ ] R4.10 Projections and opaque types (`impl Trait`) resolved in generic layouts.

**Done when:** `for i in 0..n`, slice iterators and adapters, `Option`/`Result` methods and closures passed to library functions run from core's MIR.

### R5. The rest of the MIR syntax

- [ ] R5.1 Coroutines: `Yield`, `CoroutineDrop`, resuming, and `CoroutineClosure` (async, gen, async closures).
- [ ] R5.2 `TailCall` (`become`).
- [ ] R5.3 `WrapUnsafeBinder`, `UnwrapUnsafeBinder`, `Reborrow`.
- [ ] R5.4 `Repeat` with any constant count (`embed.rs:3082-3098`).
- [ ] R5.5 Inline asm with zero or several outputs and const, sym and label operands (`embed.rs:1049-1110`).
- [ ] R5.6 The parser names each `AssertKind` exactly. Today an unknown message falls to `InvalidEnumConstruction` (`parse.rs:955`).
- [ ] R5.7 The nightly variants, once the pinned toolchain has them: `ProjectionElem::PhantomDeref`, `AssertKind::NullReferenceConstructed`.
- [ ] R5.8 `ThreadLocalRef` as a per-thread global (with R7.4).
- [ ] R5.9 Promoted constants, confirmed by construction rather than assumed (`embed.rs:265-274`).

### R6. Intrinsics: rustc's whole list

Today about 80 are modelled and an unknown one is `unlinked` (`Mir:2722`). Generate the list from rustc's
`core::intrinsics` as the variant lists are generated in `spec.rs`, and model each.

- [ ] R6.1 Integer: `carrying_mul_add`, `disjoint_bitor`, `unchecked_funnel_shl`/`shr`, `carryless_mul`.
- [ ] R6.2 Bits: `rotate_left`, `rotate_right`.
- [ ] R6.3 Memory: `write_via_move`, `typed_swap_nonoverlapping`, `volatile_copy_*`, `volatile_set_memory`, `unaligned_volatile_*`, `nontemporal_store`.
- [ ] R6.4 Types: `needs_drop`, `type_id`, `type_name`, `variant_count`, unsized `size_of_val`/`align_of_val`.
- [ ] R6.5 Hints: `assume` gives UB when false; `likely`, `unlikely`, `cold_path`, `is_val_statically_known` modelled natively.
- [ ] R6.6 Atomics: every `atomic_*` intrinsic (others are undefined today, `Mir:2416`), with orderings.
- [ ] R6.7 Floats: `minnum`, `maxnum`, `minimum`, `maximum`, `fmuladd`, `f*_fast`.
- [ ] R6.8 Floats with no exact form in core (`sin`, `cos`, `exp`, `log`, `pow`, `powi` and the rest): modelled in LexLean as the JS prelude models fdlibm, not bound to a host.
- [ ] R6.9 Pointers: `ptr_guaranteed_cmp`, `const_allocate`, `ptr_mask` in full.
- [ ] R6.10 Control: `catch_unwind` (with R3), `breakpoint`, `va_arg`.

### R7. std, host effects and crates

- [ ] R7.1 Link std as core and alloc are linked (`rust/fixtures/link.sh:28` links core and alloc only).
- [ ] R7.2 std's system layer as host effects through core's `Callee.host` (`Outcome.effect`, `Eval::resumeEffect`): stdout and stderr, fs, env, process, time, entropy. Today Rust emits no host call, so the effects facet is always empty for Rust.
- [ ] R7.3 One host contract for effects shared by Rust and JS (with M2).
- [ ] R7.4 Threads: `thread::spawn`, `Mutex`, `RwLock`, `Once`, `Condvar`, `mpsc` and `thread_local!` over a model of threads in core (interleavings as the program's own nondeterminism, chosen by the host).
- [ ] R7.5 Crates from a registry: `examples/graph.mjs:57-58` refuses any dependency outside the workspace. Embed registry crates as κ modules.

**Done when:** `println!`, `HashMap` and the `regex` crate run from their own MIR.

---

## J. ECMA-262 and TypeScript, a source domain

These items give JS its source meaning. Through E3 a JS program runs on an engine guest without them; they remain what E5 checks that engine's results against.

### J1. Lower ES2025 directly, not TypeScript's ES5 emit

`frontend/front.mjs` compiles to ES5 and CommonJS, so ES2015+ semantics come from TypeScript's lowering and
its helpers, and `faithful.mjs` repairs four of their deviations. Lowering the ES2025 syntax tree directly
in `Js.Lower` closes every item in this group by construction.

- [ ] J1.1 Class methods non-enumerable, not constructors, and with no `prototype` (A27). The same for object-literal methods (A25).
- [ ] J1.2 Derived constructors: `this` unbound until `super()`, `extends null` (A35).
- [ ] J1.3 `new.target` threaded through [[Construct]] (A34), and `new C(...args)` as construct with a list (A9).
- [ ] J1.4 Subclassing built-ins (Error, Array, Promise, Date, Map) keeps the subclass prototype (A36).
- [ ] J1.5 Function name inference, NamedEvaluation and SetFunctionName (A38).
- [ ] J1.6 Default parameters in their own scope, and `length` stops at the first default (A6).
- [ ] J1.7 Object spread as CopyDataProperties (A10).
- [ ] J1.8 Tagged templates: frozen strings and raw arrays, per site (A12).
- [ ] J1.9 Generators as suspended frames, with %GeneratorFunction%, %GeneratorPrototype% and `yield*` per spec (A39, C62).
- [ ] J1.10 `async`/`await` per Await (§27.7.5.3) with %AsyncFunction% (A40).
- [ ] J1.11 Async generators, `for await`, AsyncFromSyncIterator, %AsyncGeneratorFunction% (A41, C63, B28).
- [ ] J1.12 ES module records: linking before evaluation, live bindings, TDZ on imports, cyclic records, in the κ graph linker (A53).
- [ ] J1.13 Module namespace exotic objects (B15).
- [ ] J1.14 `import.meta` (A54).
- [ ] J1.15 Top-level `await` (A56).
- [ ] J1.16 `import()` with any specifier (A55).
- [ ] J1.17 JSON modules and import attributes (A57).
- [ ] J1.18 `accessor` fields, and `const enum` across files (A66).

### J2. Sloppy mode and code from strings

- [ ] J2.1 A strictness flag per function: `this` coerced to the global object, implicit globals, legacy octal literals, directive prologues (A47, A60).
- [ ] J2.2 Mapped `arguments` objects (A48, B11).
- [ ] J2.3 `with` and object environment records, with @@unscopables (A23, B23).
- [ ] J2.4 A JavaScript parser in the model, so code from strings is read by construction (needed by J2.5 and J2.6).
- [ ] J2.5 Direct and indirect `eval` (A44, C4).
- [ ] J2.6 The `Function`, `AsyncFunction` and `GeneratorFunction` constructors (A45, C11).

### J3. Object model

- [ ] J3.1 Proxy and `Proxy.revocable`: every internal method through a trap dispatcher (B16, C65).
- [ ] J3.2 Reflect, all 13 functions (C64).
- [ ] J3.3 Bound function exotic objects (B12, C12).
- [ ] J3.4 Primitive wrapper objects: Boolean, Number, String, Symbol and BigInt (B13, C16).
- [ ] J3.5 @@hasInstance in `instanceof`, and `Function.prototype[@@hasInstance]` (B19, C14).
- [ ] J3.6 @@species in Array and ArrayBuffer methods (B21, C48).
- [ ] J3.7 @@isConcatSpreadable (B22).
- [ ] J3.8 `Function.prototype.toString` gives the source text (B26).
- [ ] J3.9 Array methods generic over array-likes: ToObject, LengthOfArrayLike, IsCallable, `fromIndex`, ToIntegerOrInfinity (B29, C46, C47).
- [ ] J3.10 `Function.prototype.apply` with CreateListFromArrayLike (C13).

### J4. Built-ins

- [ ] J4.1 `encodeURI`, `decodeURI`, `encodeURIComponent`, `decodeURIComponent` (C5).
- [ ] J4.2 Annex B `escape`, `unescape`, `substr`, the 13 HTML methods, `__proto__` and the `__defineGetter__` family (C6, C10, C41, C43).
- [ ] J4.3 `Object.hasOwn`, `Object.groupBy` (C8).
- [ ] J4.4 `EvalError`, `URIError`, Error `cause`, AggregateError options (C20-C22).
- [ ] J4.5 `String.raw` (C36).
- [ ] J4.6 `repeat`, `includes`, `startsWith`, `endsWith` per §22.1.3 (C38).
- [ ] J4.7 `Math.f16round` (C30).
- [ ] J4.8 `Number.prototype.toLocaleString` (C26).
- [ ] J4.9 Iterator helpers (ES2025): `Iterator`, `Iterator.from` and the 11 prototype methods (C59).
- [ ] J4.10 `Promise.try` (C61).
- [ ] J4.11 WeakRef and FinalizationRegistry (C56).
- [ ] J4.12 `JSON[@@toStringTag]` (C58).
- [ ] J4.13 Locale-sensitive functions in ECMA-262's own terms (`localeCompare`, `toLocaleUpperCase`/`LowerCase`, Date `toLocale*String`; C34, C40). ECMA-262 lets an implementation without ECMA-402 define them, so the model defines them for the root locale and stops sending them to the host. ECMA-402 (Intl) is a separate spec and is not part of this definition.

### J5. RegExp (§22.2), modelled in LexLean

- [ ] J5.1 Pattern grammar and early errors, including named groups, duplicate named groups and modifiers (C68).
- [ ] J5.2 Matcher semantics as the spec's continuations: captures, backreferences, lookaround, greedy and lazy quantifiers, Canonicalize (C69).
- [ ] J5.3 The `u` and `v` modes: code points, `\p{…}`, set notation, string properties, with Unicode property tables and case folding as data (C70).
- [ ] J5.4 RegExp literals lowered to RegExpCreate (A61).
- [ ] J5.5 The RegExp constructor, `source`, `flags`, the flag getters, `lastIndex`, `toString` (C71).
- [ ] J5.6 `exec`, `test`, match indices, sticky and global, the @@match family, %RegExpStringIteratorPrototype% (C72).
- [ ] J5.7 String `match`, `matchAll`, `search`, and `replace`/`replaceAll`/`split` with a RegExp, dispatched through the @@ symbols (C73, B24).
- [ ] J5.8 `RegExp.escape` (C74).
- [ ] J5.9 Annex B RegExp syntax and `RegExp.prototype.compile` (C67).

### J6. BigInt and binary data

- [ ] J6.1 BigInt values over core's unbounded integers, literals, and the §6.1.6.2 operations (A49, C27).
- [ ] J6.2 TypedArrays, all 12 kinds and %TypedArray% (C49).
- [ ] J6.3 ArrayBuffer, resizable, transfer, detached (C50, B14).
- [ ] J6.4 DataView, including Float16 (C52).
- [ ] J6.5 SharedArrayBuffer and Atomics (C51).

### J7. Host

These are what a host gives a program, not ECMA-262. They are listed because real packages need them.

- [ ] J7.1 Clock, randomness and local time zone answered (C29, C32, C33, D7). Today `__host` stops the run: `App.Language::host` answers only the prelude checkpoint (`app/src/App/Language.lex.tex:112-118`). Shared with M2.
- [ ] J7.2 A task queue with timers (`setTimeout`, `setInterval`, `setImmediate`) beside the microtask queue (D2, D3).
- [ ] J7.3 `queueMicrotask`, `structuredClone`, `console` (D4-D6).
- [ ] J7.4 Unhandled rejection tracking (D14).
- [ ] J7.5 Package resolution with `exports` and `imports` maps, ESM-only packages, and a stated answer for `node:` built-ins (D10).
- [ ] J7.6 `require(expr)`, `require.resolve` and `require.cache`, resolved at run time against the graph through `uor.load` (D11, `front.mjs:317-319`).
- [ ] J7.7 `__filename` and `__dirname` as paths (D12).
- [ ] J7.8 I/O as capability-scoped host effects: fs, process, Buffer, TextEncoder/Decoder, URL, fetch (D8).

---

## M. The machine

### M1. Fuel

- [ ] M1.1 An `exhausted` run resumes from its store, and the host loops until the run finishes. docs/runtime.md:84-86 says it does; no code does.
- [ ] M1.2 No default fuel derived from the unit's byte length (`app/src/App/Container.lex.tex:249`). M1.1 makes it unnecessary.
- [ ] M1.3 `Outcome.effect` carries the remaining fuel, and App.Drive resumes loads and effects with it (`Drive.lex.tex:59, 62, 89, 92`).
- [ ] M1.4 `driveOn`'s rounds bounded by step fuel alone, so `native` or `effect` is never a final answer (`Drive:46-48, 84-85`).

### M2. Effects

- [ ] M2.1 Every `Callee.host` op has an answerer, or a typed refusal that names it, in App.Language and the host loop (`kappa.mjs`, `library.mjs`). Shared with J7.1 and R7.2.
- [ ] M2.2 The effects facet names each operation, for JS (today only `js/host`) and Rust (today empty).

### M3. Linker and modules

- [ ] M3.1 Paths that nothing in a graph defines are reported when the graph is linked, not first met as `unlinked` at run time (`app/host/modules.mjs:127`).
- [ ] M3.2 A separate refusal for "decoding or lowering failed" and "language not served" (`App/Export.lex.tex:40-62`).
- [ ] M3.3 State records carry their structure, so two structures with the same fields can both be cut (`app/host/state.mjs:59-70`).
- [ ] M3.4 The `load:` answer is a record container, not lines of text (`library.mjs:136-138`; `check.mjs:32, 86`).
- [ ] M3.5 App.Holo names its session; `sessionOf` stops guessing it from types and name prefixes (`app/host/program.mjs:826-845`).
- [ ] M3.6 The on-demand worlds (`uor-x:guest/on-demand@1`, `@3`) upstreamed to Verdant Engine, so a stock Verdant runs uor-x's roots.
- [ ] M3.7 A memory64 guest world for programs past wasm32's 4 GiB (`link.mjs:146`).
- [ ] M3.8 Float formats whose exponent exceeds u32 (`app/guest/src/float.rs:21-22`).

### M4. Proofs

- [ ] M4.1 The fuel law for the loop that runs: `runStore`/`runFrame` equal `Laws::runFixed`, or the law proved for them directly (`Laws:56-59` against `Eval:2280-2321`).
- [ ] M4.2 The local fast paths `assignLocal` and `jumpLocal` agree with the general step (stated in core/INTERFACE.md).
- [ ] M4.3 Every place path reaches the same value: `stepsHere`/`derefHere` against `locateSteps` (stated in INTERFACE.md).
- [ ] M4.4 Braun heap laws for every address and value, including the two generations (`Checks:147-212, 447-483`, examples today).
- [ ] M4.5 `pow2 = pow2Unary` and `floatPowTen` for every n (`Checks:376-441`).
- [ ] M4.6 IEEE-754 operations proved against a specification of the standard (`core/src/Float.lex.tex`).
- [ ] M4.7 Each jet proved equal to its definition (today digest-pinned and random-tested; `program.mjs:343, 538`).
- [ ] M4.8 The fuel law for App.Drive across natives, loads and effects (needs M1.3).
- [ ] M4.9 A faithfulness law per language: the lowering into core agrees with that language's own model (Rust's `Mir.evaluate`, which today is proved per fixture case only).
- [ ] M4.10 prism-code's kernel path accepts every member (it refuses all five as of 0.11.14; docs/runtime.md:112-117).
- [ ] M4.11 LexLean ask 1: the observed axiom sets in a failed verify's JSON (docs/lexlean-asks.md).
- [ ] M4.12 LexLean ask 2: a titles glossary for source packages (docs/lexlean-asks.md).
- [ ] M4.13 Proof verdicts per declaration as κ objects, named by the root (docs/kappa-root.md:456-458).

### M5. Tools and outputs

- [ ] M5.1 `rename_strings` renames on the structured term, not printed text. It is a hand text scanner today (`rust/frontend/src/embed.rs:5194-5233`).
- [ ] M5.2 SPDX reads npm lockfile v1 (`App/Read/Npm.lex.tex:215-219`), yarn.lock and pnpm-lock.yaml, and licences of non-root Cargo packages (`App/Read/Cargo.lex.tex:122`).
- [ ] M5.3 A manifest that fails to parse is reported, not read as an empty structure (`App/Model.lex.tex:85-105`).
- [ ] M5.4 The coverage facet counts the library bodies a run reaches (`Generate.lex.tex:95-100`).
- [ ] M5.5 Publishing: catalog pins, verdant-x OPFS and IPNS, holo rendering (docs/kappa-root.md:459-461).
- [ ] M5.6 Fix the docs that disagree with the code: rust/README.md:178 (209 identity cases; there are 167), README:244-246 (alloc is linked now), the README's description of Drop as a jump, and docs/kappa-root.md:426 (9 shapes tests; there are 13).

---

## U. The UOR mapping

What makes the grounding map (R, J, M) a mapping onto the Atlas in UOR's sense.

- [ ] U1 A register over every unit of each authority: every MIR variant, intrinsic, lang item and std system call, and every ECMA-262 clause, each with one status (live, n/a with its reason, retracted). Generated from the authority itself (as `spec.rs` is from rustc), not written by hand, with a drift check. This turns this document into an audit.
- [ ] U2 A two-way audit, as LexLean's audit of its UOR Atlas example does: every live unit has exactly one declaration in the model, every declaration answers to a unit, and the build fails otherwise. Completeness is then the audit passing, not a reading of this list.
- [ ] U3 The canonical form of the source domains: core's normal form (the wasm domain's is W9), by rewriting with the laws in `UorXCore.Laws`, alpha-normal (no binder names or fresh ids), with the rule set named in the form. Each rewrite proved to keep meaning.
- [ ] U4 κ at tier T2: the κ of a program is the hash of its canonical form, so programs equal under the laws share one κ. Today's κ (BLAKE3 over a definition's closure, docs/kappa-root.md) is tier T1, the form. Keep both, as form κ and meaning κ, with the hash and the model named in the κ, in uor-addr's prefixed form.
- [ ] U5 Proven equivalence edges as κ objects: a proof that two canonical forms mean the same, addressed by κ, for meanings the normal form does not join (including edges to other domains' forms, such as LCNF).
- [ ] U6 A projection back from the canonical form, with round-trip coherence proved: from a κ object to the source domain (MIR, JS) and back to the same κ.
- [ ] U7 Closure: every route uor-x takes is expressed in the foundation vocabulary. core's constructors, the natives and the effect operations each registered as UOR terms (the fold of ADR-019), and no call leaves that vocabulary (with M2.1).
- [ ] U8 A trace for each run that replays without uor-x's own checks (TC-05): the run's sequence of κ states on Verdant, replayable by any conforming substrate.
- [ ] U9 Substrate independence: the κ of a form and of a run's result is the same on every conforming runtime, and nothing in it depends on the evaluator guest's encoding (state magic, packed layouts, jet digests).

Not counted, because UOR defines it and uor-x consumes it: the reading of a κ in Atlas coordinates. ADR-059
makes the Atlas the codomain of κ-derivation, and TR-22 records that its code is deferred. uor-x reads κ
through uor-foundation's operations when that lands.

## How the groups depend on each other

* R1 comes first for Rust. R2 needs it, R3 needs R2, and R7's library checks need R1 to R4.
* M1 and M2 come first for the machine. J7.1, R7.2 and M4.8 rest on them.
* J1 is the largest JS item and is independent of the rest. J5 (RegExp) and J6 (BigInt, binary data) are independent and can start at once.
* M4 can run beside everything else, except M4.8 after M1.3.
* W1 to W3 and U1, U2 come first of all: the pinned spec, the register from SpecTec's AST and the audit. W4 to W8 follow; W9 and W10 need W5.
* E1 and E3 can run now on what exists; E5 needs W5 and the matching source model.
* U1 and U2 also make the R and J lists mechanical. U3 needs M4.1 to M4.3, U4 needs U3, U5 and U6 need U4, and U7 needs M2.1.
