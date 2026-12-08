# The plan: a compiler from a package to width-independent lane rules

8 December 2026. This replaces the plan in `research/uorust-prism-lexlean.md` (a language-neutral program
core with an evaluator) as uor-x's direction. docs/completeness.md is the finite list of work it implies.

## Thesis

uor-x is a compiler. It takes a package (a Rust crate, an npm package) to **uniform lane rules**: one rule
applied the same way in every lane. κ objects, memory and transport are all laid out as **lane-aligned
blocks**, so data is never gathered, scattered or reserialised anywhere along the path from the κ store,
through memory, to the wire.

SIMD is the frame. The aim is the **maximal frame rate in each environment**. The rules do not name a lane
width. A host's width and layout are read from its own vectors when the program loads: wasm `v128` on
Verdant, AVX2 or AVX-512 on x86, NEON or SVE on ARM, a GPU's subgroup. The same κ runs at the full width of
whatever host opens it, and gives the same bytes at every width. Fixing no width is also Alex's rule against
magic numbers.

This week's work tuned a scalar evaluator over tree-shaped heaps (`core/src/Eval.lex.tex`, Braun-tree cells,
fuel stepping). That is the opposite of what a Prism should run, and it retires.

## What exists today, from source

* **All SIMD in the ecosystem is written by hand. Nothing compiles to it.**
  * uor-matmul has per-ISA kernels (wasm simd128, AVX2, AVX-512 VNNI, NEON) behind one `KernelSpec` per backend.
  * hologram-compute has a SIMD dispatch layer.
  * uorc compression has AVX2 and simd128 paths.
  * VerdantUI emits wasm SIMD128 opcodes byte by byte.
* **What LexLean generates is scalar** (`no_std`, `forbid(unsafe_code)`, u64 helpers or `Rc` ADTs), in vTensor and in verdant-engine.
* **No SIMD at all** in prism, uor-addr, prism-code's guest or uor-x's evaluator guest. uor-x's guest build turns wasm features off.

So a compiler from a package to SIMD is new. That compiler is the product.

* **UOR already has the rule that makes width independence safe.**
  * hologram-compute: runtime dispatch "changes speed, never bits" across AVX2, AVX-512, NEON and wasm SIMD128, with one association on every target.
  * uor-matmul: lane width is "decided from the declared alphabet bound ... never by the data", and every factorisation at every width gives the same bytes (README C5, gates CD and CB-05).

  uor-x adopts that rule for whole programs.
* **Width-agnostic programming models to build on:** Highway (`ScalableTag`, `Lanes(d)`, dispatch at first call), ARM SVE and RISC-V RVV (vector-length agnostic), ISPC (SPMD gangs, multi-target dispatch at load) and WebGPU subgroups (`subgroupMinSize` and `subgroupMaxSize` read at run time). Wasm's flexible-vectors proposal is still at phase 1, so wasm hosts use `v128` today.
* **Lane-aligned formats to build on:** Apache Arrow's columnar format aligns and pads buffers to 64 bytes for SIMD. Its buffers are the same bytes in memory and on the wire.
* **Transport today is not lane-aligned.** verdant-x splits payloads into 4,600-byte IPNS parts, which is not a multiple of 16. Nothing in Verdant is called a "memory channel".

## The pipeline

1. **Intake (carries over).** For Rust, rustc's own output: MIR dumps, rustc's layouts (`rust/frontend/src/layouts.rs`, `mir/layout.rs`), the cargo graph (`graph.rs`), canonical paths (`mir/paths.rs`). For JS and TS, the TypeScript compiler's output (`js/frontend/front.mjs`). For both, the manifest readers (`app/src/App/Read`). uor-x reads what the toolchains produce and models no language by hand.
2. **Lane rules (new).** One closed rule language, modelled whole in LexLean, with a total semantics and the width as a parameter. Each construct a package uses is lowered to it:
   * control flow becomes masks (if-conversion, masked loops);
   * aggregates become columns (array of structs to struct of arrays);
   * pointers become block offsets;
   * reductions take one fixed association order, so floats give the same bits at every width.

   The width-1 instance is the reference semantics. A proof that every width gives the same result as width 1 is what makes the κ width-free.
3. **Load-time instantiation (new).** The loader reads the host's vectors and instantiates the rules at that width, with tails masked. The backends are wasm simd128 for Verdant guests (relaxed SIMD at its deterministic choice), native x86 and ARM, and WebGPU subgroups.
4. **Blocks (new).** A κ object is a block, or a Merkle node over blocks. Program state is columns of blocks, and a checkpoint is blocks. A transport part is a whole number of blocks. The bytes of a block are the same in the κ store, in memory and on the wire, so nothing reserialises.
5. **Prism (adapts).** The holo carries the rules and the block manifest. The facets (SPDX, effects, coverage, vectors) and the BagIt bundle come from the compiled form.

## Where the Atlas and wasm do real work, and where they don't

* **wasm** is one backend: `v128` on Verdant. It is not the centre.
* **The Atlas** does work only where its operations are per-lane functions:
  * a byte's class and σ, τ and μ are each one table lookup per lane (a 16-entry shuffle: `pshufb`, NEON `tbl`, wasm `swizzle`) at any width;
  * reductions modulo m (an R96-style checksum per block) give the same bits at any lane count;
  * a 256-byte page is a whole number of vectors at every common width.

  The E8 embedding, the 12,288-cell complex, the Hopf tower and the seven operators as published explain the structure but do no work in the compiler.
* **The sources don't settle UOR's map from a byte to its class.** There are four conflicting statements: `b mod 96` in atlas-12288, an unspecified mix in hologram-cs, an α-resonance evaluation with no values in the Hologram book appendix, and `24·h₂ + 8·d + ℓ` from an unpublished `uor-atlas.md`. So nothing in the plan depends on it until UOR fixes it.

## What carries over, adapts or retires

* **Carries over** (about 15,000 lines):
  * the rustc-reading half of `rust/frontend`: dump, parse, ir, spec, layouts, layout, graph, paths, expand, structure;
  * the TS front end: `front.mjs`, `faithful.mjs`;
  * `App/Read` and `App/Bundle`, plus host `bag.mjs`;
  * `core/src/Structure` and `core/src/Bits`, moved out of "core";
  * facets Text, Spdx and Effects;
  * the κ store and roots: `kappa.mjs`, `roots.mjs`, `tools/roots.sh`;
  * Verdant hosting: `verdant.mjs`, `prism.mjs`;
  * `App.Holo` and the LexLean toolchain scripts;
  * the test inputs: rust fixture crates and dumps, the js corpora, the node oracle.
* **Adapts:**
  * Census, cut loose from Eval;
  * facets Coverage, Vectors, Behaviour and Print;
  * App Generate, Model, Container and Export;
  * host `state.mjs`, which moves from a tree heap to blocks;
  * `gen_codecs.py`;
  * `rust/frontend/src/embed.rs` and `vectors.rs`, which emit lane rules instead of `Mir::Body`;
  * `core/src/Float`, needed for float lanes.
* **Retires** (about 70,000 lines, most of it generated):
  * the scalar middle layer: `core/src/{Syntax,Eval,Laws,Checks,CensusChecks}` and core/INTERFACE.md;
  * the hand MIR model `rust/src/{Mir,Lower,Natives,Testing,RustLaws,Smoke}` and every generated MIR module;
  * the hand ECMA-262 model `js/src/Js`, `js/authoring` and `js/prelude`;
  * App `Drive`, `Session`, `Bodies`, `Language*`, `Load*` and `Decode.{Core,Mir,Js}`;
  * uor-x's own linker: `app/host/modules.mjs`, `link.mjs` and `rust/frontend/src/mir/link.rs`;
  * the evaluator guest `app/guest`, with `profile.mjs` and the jets in `program.mjs`;
  * fuel everywhere.
* **Order** (from the dependencies):
  1. Split the core package so that Bits and Structure stay.
  2. Repoint Census at compiled results.
  3. Regenerate the codecs.
  4. Retire Syntax and Eval.

  Facets and app stop compiling if this order is broken.

## Cut as contrived

* uor-x's own language-neutral programs core as a middle layer.
* Hand-modelled MIR and ECMA-262 semantics.
* uor-x's own linker.
* The meaning tiers (T1/T2, normal-form κ) that earlier drafts of docs/completeness.md invented.

A κ is the hash of a block's bytes, and the same κ at every width is the identity rule.

## Not settled by the sources

* UOR's byte-to-class map (above), the α values, and any meaning of the seven operators for lanes. "Atlas ISA" is named in hologram-compute ADR-043 as a future backend and is never defined.
* What Alex means by "memory channels". The term appears nowhere in Verdant, verdant-x or VerdantUI.
* **Block size.** It must not depend on the host, or κ would. The plan derives it from the declared set of targets: the widest vector any of them has. Arrow's 64 bytes is that rule for AVX-512. A GPU target may raise it.
* Whether "compiled to Prism" means generating SIMD, or linking hand-written kernels such as uor-matmul's for operations the rules recognise. The plan does both: generation is the default, and a recognised kernel is an equivalence proved at width 1.
* How control flow the rules cannot make uniform (irregular recursion, dynamic dispatch with no common shape) is scheduled. The plan's answer is lanes that diverge under masks and converge again, with the cost measured, but no source settles it.
