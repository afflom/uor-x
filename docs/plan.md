# The plan: a compiler from a package to width-independent lane rules

8 December 2026. This replaces the plan in `research/uorust-prism-lexlean.md` (a language-neutral program
core with an evaluator) as uor-x's direction. docs/completeness.md is the finite list of work it implies, and docs/simd-scaling.md is the study
of how far each SIMD path scales that it builds on.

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
* **Transport today is not lane-aligned.** verdant-x splits payloads into 4,600-byte IPNS parts, which is not a multiple of 16. Nothing in Verdant is called a "memory channel"; the plan derives what one is ("Layout", below).

## The pipeline

1. **Intake (carries over).** For Rust, rustc's own output: MIR dumps, rustc's layouts (`rust/frontend/src/layouts.rs`, `mir/layout.rs`; in the intake, rustc_public's `LayoutShape` per type, `rust/intake/src/intake.rs`, from which `rust/intake/src/columns.rs` derives the column layout), the cargo graph (`graph.rs`), canonical paths (`mir/paths.rs`). For JS and TS, the TypeScript compiler's output (`js/frontend/front.mjs`). For both, the manifest readers (`app/src/App/Read`). uor-x reads what the toolchains produce and models no language by hand.
2. **Lane rules (new).** One closed rule language, modelled whole in LexLean, with a total semantics over
   an abstract lane count. Each construct a package uses lowers to it:
   * control flow becomes predicates: if-conversion, and masked loops whose tails are predicated like any
     other inactive lane;
   * aggregates become columns (array of structs to struct of arrays);
   * pointers become element offsets into columns;
   * permutations become index maps over elements, not byte shuffles inside a register;
   * every reduction or scan is a canonical tree over element indices, fixed by the rule, never by the
     hardware's lanes (below).

   A rule is a κ object, and its κ never mentions a width. The width-1 instance is the reference
   semantics. A proof per rule family that every width computes the width-1 result is what lets one κ run
   at any width.
3. **The host picks the width, the way `vsetvli` does.** A rule is run by strip-mining:
   `while n > 0: w = take(n); apply the rule to w lanes under a predicate; advance`. `take` is answered by
   the environment: `vsetvli` on RISC-V V, `whilelt` with `cntb` on SVE, a k-mask on AVX-512, 16 bytes on
   wasm `v128` (flexible vectors is at phase 1), and the subgroup size times the dispatch on a GPU. Nothing
   in the rule or its κ caps the width.
4. **Guests name rules by κ; hosts run them.** A guest doesn't execute a wide rule itself. It answers a
   plan: the rule's κ plus its operands' κ. The host runs the plan at its native width and returns
   canonical bytes. This follows prism-code's `src/webgpu.mjs` ("a guest never calls the GPU; it answers a
   plan"), where a readback is compared word for word with the CPU result. A hand-written kernel, such as
   uor-matmul's, is one implementation of a rule's κ, held to it the way jets are held to their
   definitions: by the agreement guard on every run until the lowering family is proved. The guest
   itself runs under the wasm deterministic profile with `+simd128` as the portable baseline.
5. **Blocks (new):** below, "Layout".
6. **Prism (adapts).** The holo carries the rules and the block manifest. The facets (SPDX, effects, coverage, vectors) and the BagIt bundle come from the compiled form.

## Layout: κ, memory channels and transport, each derived

No size below is chosen. Each one comes from a spec, the rule, its data or the host.

* **κ is width-free.** κ hashes canonical content: the elements in index order, with fixed-width fields per
  typed column and variable-width data in a column of its own. BLAKE3 is the hash, and its own chunk tree
  (fixed by the BLAKE3 spec) is the only tree in it, so κ never mentions a block size or a width.
  BLAKE3 is also the pattern for the whole design: a tree fixed by the spec, and a degree of parallelism
  left free to each implementation.
* **A physical block is derived on each host and is never hashed.** Its alignment unit is the largest of
  the host's vector byte width, its cache line and its GPU coalescing unit, all of them queried. Padding
  up to that unit lies outside κ. The same κ is a 16-byte-aligned layout on a wasm host and a 1024-byte
  one on a VLEN-8192 RISC-V host.
* **Memory channels are columns.** A channel is one typed column, contiguous and aligned to the host's
  unit. The compiler's column layout (array of structs to struct of arrays) gives a program's channels.
  Rules read and write channels whole, so there are no gathers or scatters.
* **The lane axis comes from the rule.** It is whatever the rule maps over: the elements of a column, or
  independent requests. A program whose control flow is irregular runs one request per lane, and many
  requests fill the width. A data-parallel body runs its elements across lanes. Divergence within a width
  is handled by predicates.
* **Reduction trees are derived.** A reduction's canonical tree is the left-balanced binary tree over
  element indices (the shape of BLAKE3's chunk tree), so it has no parameter. Its result is the same at
  every width, and floats included.
* **Transport frames are whole subtrees of κ.** A frame carries content in BLAKE3 chunks and subtrees, so
  each frame is checked against κ as it arrives and is laid into the receiver's channel without
  re-encoding. Its size is the largest whole subtree that fits the transport's own limit: for WebRTC data
  channels that is RFC 8831's 16 KiB interop limit, a spec value. When sender and receiver have different
  alignment units, receiving is one aligned copy, not a decode. verdant-x's 4,600-byte IPNS parts and
  Verdant's stitch constants (2,700-byte chunks, 4,096-byte wire frames) are literals, and this rule
  replaces them.
* **Checkpoints and session state are channels,** stored and moved the same way.

## Where the Atlas and wasm do real work

* **wasm** is the portable baseline (`v128`, 128 bits, under the deterministic profile). Wider runs
  leave wasm through the host plan (pipeline step 4). It is not the centre.
* **The Atlas** does work where its operations are uniform over lanes:
  * σ (a shift of 24, order 4) and τ (a context rotation, order 8) are fixed cyclic rotations, so they
    become lane-uniform index-map permutations;
  * μ (a modality reflection) is a per-element map;
  * reductions modulo m (an R96-style checksum) are canonical trees like any other.

  96 = 3·2⁵ isn't a power of two, while every ISA width is. So a layout over classes carries the 3-fold
  modality as an axis of its own, and the power-of-two axes take the host's width, with predicated tails
  where a width doesn't divide them. Fixed 16-byte `pshufb` or `tbl` tables are a 128-bit idea, so they
  aren't the form.

  The byte-to-class map, the seven operators and the Atlas ISA are settled in docs/uor-answers.md. A byte's
  class is a per-byte bit computation (bit i is the E8 coordinate eᵢ, bit 0 is ignored, bits 4 and 5 give the
  modality), and σ, τ and μ lift to bit operations on bytes. The seven operators are prism's composition
  operators, and they are the rule language's combinators. uor-x's compiled output is the Atlas ISA. The E8
  embedding, the 12,288-cell complex and the Hopf tower explain the structure but do no work in the compiler.

## What carries over, adapts or retires

* **Carries over** (about 15,000 lines):
  * the rustc-reading half of `rust/frontend`: dump, parse, ir, spec, layouts, layout, graph, paths, expand, structure;
  * the TS front end: `front.mjs`, `faithful.mjs`;
  * `App/Read` and `App/Bundle`, plus host `bag.mjs`;
  * `core/src/Structure` and `core/src/Bits`, moved out of "core" (now `base/`, X1);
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
  * `core/src/Float`, needed for float lanes (now `base/src/Float`).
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

A κ is the hash of canonical content, and the same κ at every width is the identity rule.

## Settled by UOR study

docs/uor-answers.md answers the three points that were open here. Each answer comes from UOR's sources by
derivation and is checked over every case:

* **The map from a byte to its class.** The α-resonance and label statements are one partition: 32 classes
  of 4 bytes and 64 of 2. The class is computed from the byte's bits, and atlas-core's E8-equivariant
  identification numbers it as 24·h₂ + 8·d + ℓ. `b mod 96` is a lossy stand-in that the generators can't act
  on.
* **The seven operators** are prism's (ADR-026): compose, parallel_compose, fold_n, tree_fold, first_admit,
  partition_product and partition_coproduct. Each has a width-free lane meaning, and σ, τ and μ are separate
  maps on classes.
* **The Atlas ISA** is hologram-compute's unbuilt future backend. Its instruction set is forced to be the
  18 `PrimitiveOp`s, the Atlas maps and the seven operators over lanes of any width, which is uor-x's lane
  rule language.

Everything in the plan is now settled by derivation from a spec, the rule, its data, the host or UOR's
structure.
