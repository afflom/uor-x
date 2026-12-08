# What complete means for uor-x, and the work left

8 December 2026, rewritten for the plan in docs/plan.md: a compiler from a package to width-independent
lane rules, with κ objects, memory and transport as lane-aligned blocks. The earlier versions of this file
(an evaluator of hand-modelled MIR and ECMA-262 on a programs core, then a wasm machine domain with meaning
tiers) are in git history and are superseded.

## The definition

uor-x is complete when:

1. **Every package compiles.** Every construct that rustc's MIR and the TypeScript compiler's output can
   contain lowers to lane rules. Coverage is a register generated from those specs (MIR's variant lists in
   `rust/frontend/src/mir/spec.rs`, ECMA-262's clauses), not hand-written lists. A construct is open until
   it lowers. RegExp is in scope (the ban on regex covers uor-x's own code only).
2. **Width doesn't change the answer.** The rule language has a total semantics in LexLean, with the width
   as a parameter. Every width gives the same bytes as width 1, proved once for the rule language. So one
   κ runs at any host's full width.
3. **Nothing reshapes data on the path.** κ objects, memory, checkpoints and transport parts are
   lane-aligned blocks of the same bytes. Anything that gathers, scatters or reserialises between the κ
   store, memory and the wire is a defect.
4. **Every host runs at its own width.** The loader reads the host's vectors and instantiates the rules at
   that width, on each declared target.
5. **The scalar machinery is gone.** That is the evaluator, its heaps, fuel stepping, the hand language
   models and uor-x's own linker.

Tests and examples don't define completeness. The node and rustc oracles, and byte-identity across widths,
check it.

## Totals

| Group | Open items |
|---|---|
| L The lane rule language | 7 |
| C Compiling packages to lane rules | 12 |
| W Load-time width and backends | 8 |
| B Blocks: κ, memory, transport | 8 |
| P Prism and Verdant | 6 |
| A Atlas operations that do real work | 3 |
| X Retiring the scalar machinery | 8 |
| T Tools and outputs | 5 |
| **Total** | **57** |

The audits of 8 December (MIR 164 rows, Rust types and library 155, ECMA-262 183, machine paths 129) remain
the inventory of what a package can contain. Under this plan they are the rows of the registers in C1 and C2,
not separate work items: a construct lowers once, and every library that uses it compiles.

---

## L. The lane rule language

- [ ] L1 Define the rule language as a closed LexLean model, with lanes, masks, columns, blocks, fixed-order reductions and host imports at block boundaries. It has a total semantics in which the width is a parameter.
- [ ] L2 The width-1 instance as the reference semantics.
- [ ] L3 Prove that every width gives the same result as width 1, including masked tails and fixed-order reductions.
- [ ] L4 Integer lanes at every width the packages need, and float lanes as IEEE bit patterns, both reusing `core/src/Bits` and `core/src/Float`.
- [ ] L5 Divergent control flow: lanes that split under masks and converge again (if-conversion, masked loops, recursion as masked iteration over a block-held stack).
- [ ] L6 Dynamic dispatch and indirect calls as a lane-uniform table lookup over the candidates, under masks.
- [ ] L7 A register of the rule language's own constructs, each with its semantics and its proof of width independence, audited in both directions.

## C. Compiling packages to lane rules

- [ ] C1 The Rust register, generated from `rust/frontend/src/mir/spec.rs`: every MIR variant, intrinsic and lang item, each with its lowering or an open status. The build fails on an unregistered construct.
- [ ] C2 The JS register, generated from ECMA-262's clauses (the specification's own structure), with the same rule.
- [ ] C3 The Rust lowering: MIR to lane rules. Places and pointers become block offsets, using rustc's own layouts (`layouts.rs`, `mir/layout.rs`). Aggregates become columns, drops and unwinding become masked control flow, and `dyn` uses L6.
- [ ] C4 Rust's libraries (core, alloc, std) compiled by the same lowering from their MIR. No hand natives. std's system calls become host imports at block boundaries.
- [ ] C5 Crates from a registry compiled as packages in the cargo graph (`graph.rs`). Today `examples/graph.mjs` refuses any dependency outside the workspace.
- [ ] C6 The JS front end targets the TypeScript compiler's ES2025 output, not its ES5 emit. The ES5 choice served the retired hand runtime.
- [ ] C7 The JS lowering: syntax to lane rules, with objects as columns of property blocks and closures and generators as block-held state.
- [ ] C8 The JS built-ins compiled from their specification steps through C7, including RegExp (§22.2), BigInt and binary data. No hand prelude.
- [ ] C9 JS packages and modules compiled through package resolution (`exports` maps, ES modules), with dynamic `require` and `import()` resolved against the compiled graph.
- [ ] C10 Effects (clock, randomness, I/O) as host imports declared by the compile, each with an answerer or a typed refusal.
- [ ] C11 Column layout chosen by the compiler (array of structs to struct of arrays), derived from rustc's layouts and the JS shapes the compile sees, with no fixed sizes.
- [ ] C12 A recognised kernel (such as a uor-matmul GEMM) linked in place of generated rules, with its equivalence proved at width 1.

## W. Load-time width and backends

- [ ] W1 Read the host's vectors at load time: wasm `v128`, x86 CPUID (SSE, AVX2, AVX-512), ARM (NEON, SVE vector length), WebGPU `subgroupMinSize`/`subgroupMaxSize`.
- [ ] W2 Instantiate the rules at that width, masking the tails.
- [ ] W3 A wasm simd128 backend for Verdant guests, with relaxed SIMD at its deterministic choice.
- [ ] W4 Native x86 and ARM backends.
- [ ] W5 A WebGPU subgroup backend.
- [ ] W6 A width-1 scalar backend for hosts without vectors. It is the reference semantics, not a separate evaluator.
- [ ] W7 Byte-identity acceptance: every compiled package replayed at every width available on each target, plus width 1, with any difference failing the build.
- [ ] W8 Frame rate per environment measured per backend, so a regression in throughput fails like a wrong answer.

## B. Blocks: κ, memory, transport

- [ ] B1 Derive the block size from the declared targets, as the widest vector among them. It is a typed, named value, never a host's own width, so κ stays host-independent.
- [ ] B2 A κ object is one block or a Merkle node over blocks. Program code, data and checkpoints are all blocks.
- [ ] B3 Memory is columns of blocks, with no tree heaps. Allocation is in blocks.
- [ ] B4 Checkpoints and session state are block sets (replaces the tree-heap state in `app/host/state.mjs`).
- [ ] B5 Transport parts are whole blocks. verdant-x's 4,600-byte IPNS parts become a block multiple.
- [ ] B6 One byte form everywhere. The κ store, memory and the wire share each block's bytes, with no encode or decode between them (retires `packed.mjs`'s packing for runtime data).
- [ ] B7 Blocks are loaded on demand by κ when a lane first touches them, at block granularity (keeps the on-demand idea, drops per-value fragments).
- [ ] B8 A per-block integrity check that is width-independent (see A2), alongside the κ.

## P. Prism and Verdant

- [ ] P1 The holo carries the compiled rules and the block manifest, and names the targets it was compiled for.
- [ ] P2 Verdant runs a guest at the host's width: a SIMD-enabled guest (today prism-code's guests have no SIMD), upstreamed to Verdant Engine.
- [ ] P3 Facets from the compiled form: coverage (from C1/C2's registers), effects (from C10's imports), vectors, behaviour (prints the rules), SPDX and the BagIt bundle.
- [ ] P4 Census restated over compiled results, cut loose from the evaluator.
- [ ] P5 A computation as an object: a compiled package and its request linked into one closed module whose opening computes the answer (straight-wasm's `linkRequest` pattern), with its κ and response stored as blocks.
- [ ] P6 prism-code's kernel path accepts the LexLean members (it refuses all of them as of 0.11.14), so the proofs in L3 are checked by the Prism gate.

## A. Atlas operations that do real work

- [ ] A1 Byte-class tables (a byte's class, σ, τ, μ) as per-lane table lookups (`pshufb`, NEON `tbl`, wasm `swizzle`). This is blocked until UOR fixes the byte-to-class map: the sources give four conflicting statements (docs/plan.md).
- [ ] A2 A modular per-block checksum (R96 style) as a fixed-order reduction, the same at every width.
- [ ] A3 Whole-page alignment. A 256-byte page is a whole number of vectors at every common width, so B1's block size is checked to divide it or be a multiple of it.

## X. Retiring the scalar machinery

Order, from the dependencies: X1, X2, X3, then the rest.

- [ ] X1 Split the core package: keep `Bits` and `Structure` (cut Bits' import of Syntax), and retire Syntax, Eval, Laws, Checks, CensusChecks and core/INTERFACE.md.
- [ ] X2 Repoint Census, facets Coverage and Vectors, and App Generate/Model/Container/Export at compiled results. Drop `Source.program` and `fuel`.
- [ ] X3 Regenerate codecs (`tools/gen_codecs.py`) for the new types, and retire App.Decode.{Core,Mir,Js}.
- [ ] X4 Retire the hand MIR model: `rust/src/{Mir,Lower,Natives,Testing,RustLaws,Smoke}`, every generated MIR module, `rust/frontend` embed's `Mir::Body` target (it adapts to C3), `mir/link.rs`, `fixture.rs` and `model.rs`.
- [ ] X5 Retire the hand ECMA-262 model: `js/src/Js`, `js/authoring`, `js/prelude`, `js/frontend/{prelude,library,modules}.mjs`.
- [ ] X6 Retire App Drive, Session, Bodies, Language* and Load*, and fuel everywhere (Container, check.mjs, roots.mjs, working-set.mjs).
- [ ] X7 Retire uor-x's own linker (`app/host/modules.mjs`, `link.mjs`) and the evaluator guest (`app/guest`, `tools/guest.sh`, `profile.mjs`, the jets in `program.mjs`).
- [ ] X8 Rewrite docs/runtime.md, docs/kappa-root.md and the READMEs to the plan.

## T. Tools and outputs

- [ ] T1 `rust/frontend/src/embed.rs` `rename_strings` is a hand text scanner over printed terms. Replace it with renaming on the structured term as part of C3.
- [ ] T2 SPDX reads npm lockfile v1, yarn.lock, pnpm-lock.yaml and non-root Cargo licences, and reports a manifest that fails to parse instead of reading it as empty.
- [ ] T3 LexLean ask 1, observed axiom sets in a failed verify's JSON (docs/lexlean-asks.md).
- [ ] T4 LexLean ask 2, a titles glossary for source packages (docs/lexlean-asks.md).
- [ ] T5 Publishing: catalog pins, verdant-x OPFS and IPNS (with B5).

## Order

* L1 to L3 come first: the rule language and its width-independence proof are what everything compiles to.
* X1 to X3 can run beside L, because they only split and repoint.
* C1 and C2 next, since the registers make C3 to C9 mechanical. B1, B2 and W1 can start beside them.
* C3 and C4 (Rust) and C6 to C8 (JS) follow L. W2 to W7 follow C3. B3 to B7 follow B2.
* A1 waits on UOR. Everything else in A, P and T can run when its inputs exist.
