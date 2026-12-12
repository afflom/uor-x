# What complete means for uor-x, and the work left

8 December 2026, rewritten for the plan in docs/plan.md (with docs/simd-scaling.md): a compiler from a package to width-independent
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
3. **Nothing reshapes data on the path.** κ names width-free canonical content; memory channels,
   checkpoints and transport frames hold that content in host-derived, lane-aligned blocks, with padding
   outside κ. Anything that gathers, scatters or reserialises between the κ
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
| L The lane rule language | 0 |
| C Compiling packages to lane rules | 13 |
| W Load-time width and backends | 2 |
| B Blocks: κ, memory, transport | 0 |
| P Prism and Verdant | 6 |
| A Atlas operations that do real work | 3 |
| X Retiring the scalar machinery | 8 |
| T Tools and outputs | 3 |
| **Total** | **35** |

The audits of 8 December (MIR 164 rows, Rust types and library 155, ECMA-262 183, machine paths 129) remain
the inventory of what a package can contain. Under this plan they are the rows of the registers in C1 and C2,
not separate work items: a construct lowers once, and every library that uses it compiles.

---

## L. The lane rule language

- [x] L1 Define the rule language as a closed LexLean model whose combinators are prism's seven operators (docs/uor-answers.md section 2), with lanes, masks, columns, blocks, fixed-order reductions and host imports at block boundaries. It has a total semantics in which the width is a parameter. Done: `lanes/src` (Rule, Ops, Lane, Run), contract `lanes/INTERFACE.md`.
- [x] L2 The width-1 instance as the reference semantics. Done: `Run::run 0`, run as an application by the scope `lanes/reference.lexlean.toml` on the Verdant guest (`app/host/lanes/reference.mjs`).
- [x] L3 Prove that every width gives the same result as width 1, including masked tails and fixed-order reductions. Done: `Run::widthFree` and `Run::runWidthFree`, kernel-verified (strip-mining by `stripIsPerform`, block-major sweeps by `interchange`).
- [x] L4 Integer lanes at every width the packages need, and float lanes as IEEE bit patterns, both reusing `base/src/Bits` and `base/src/Float`. Done: `lanes/src/Ops.lex.tex` over base's Bits and Float; the equation scope `lanes/equations` checks them on the guest.
- [x] L5 Divergent control flow: lanes that split under predicates and converge again (if-conversion, masked loops), and the lane axis taken from what the rule maps over, so irregular programs run one request per lane. Done: per-lane kernels with masked block-major sweeps, coproduct by masks, `firstAdmit`; one request per lane.
- [x] L6 Dynamic dispatch and indirect calls as a lane-uniform table lookup over the candidates, under masks. Done: `Term.dispatch` (a lane-uniform lookup over candidates, `noCandidate` out of range) and `Term.call` with MIR unwind actions.
- [x] L7 A register of the rule language's own constructs, each with its semantics and its proof of width independence, audited in both directions. Done: `lanes/REGISTER.md` (`lanes/register/audit.mjs --check` in tools/verify.sh): every constructor, all seven prism operators and all 18 PrimitiveOps.

## C. Compiling packages to lane rules

- [ ] C1 The Rust register, generated from `rust/frontend/src/mir/spec.rs`: every MIR variant, intrinsic and lang item, each with its lowering or an open status. The build fails on an unregistered construct.
- [ ] C2 The JS register, generated from ECMA-262's clauses (the specification's own structure), with the same rule.
- [ ] C3 The Rust lowering: MIR to lane rules. Places and pointers become block offsets, using rustc's own layouts (`layouts.rs`, `mir/layout.rs`). Aggregates become columns, drops and unwinding become masked control flow, and `dyn` uses L6.
- [ ] C4 Rust's libraries (core, alloc, std) compiled by the same lowering from their MIR. No hand natives. std's system calls become host imports at block boundaries.
- [ ] C5 Crates from a registry compiled as packages in the cargo graph (`graph.rs`). Today `examples/graph.mjs` refuses any dependency outside the workspace. Progress: rust/intake's cargo build takes registry crates' MIR from their metadata; `rust/intake/tests/registry` (itoa, smallvec, hashbrown, regex) is checked against cargo test (`packages registry`) and waits on C1's open rows and C13.
- [ ] C6 The JS front end targets the TypeScript compiler's ES2025 output, not its ES5 emit. The ES5 choice served the retired hand runtime.
- [ ] C7 The JS lowering: syntax to lane rules, with objects as columns of property blocks and closures and generators as block-held state. The semantics are Boa's (`boa_engine`, compiled by C3/C4), driven from the C6 intake without Boa's parser or interpreter loop. docs/js-lowering.md has the design and what blocks Boa today (`rust/intake/tests/js_engine`).
- [ ] C8 The JS built-ins, including RegExp (§22.2, through `regress`), BigInt and binary data, are Boa's, compiled through C3/C4 and held to the register by Boa's own clause links (docs/js-lowering.md). No hand prelude.
- [ ] C9 JS packages and modules compiled through package resolution (`exports` maps, ES modules), with dynamic `require` and `import()` resolved against the compiled graph.
- [ ] C10 Effects (clock, randomness, I/O) as host imports declared by the compile, each with an answerer or a typed refusal. Progress: the intake declares every foreign item a package reaches (signature, ABI); the register `rust/intake/IMPORTS.md` is generated from what the target's std reaches (`packages imports_register`); the allocator, errno and C string/memory calls lower in-lane, stdio, clocks, randomness, arguments and environment are answered by `app/host/lanes/imports.mjs`, exit and abort end the lane, the rest are typed refusals. Packages compile for `wasm32-wasip1` with `+simd128` (the plan's portable baseline), so `cfg(target_arch)` picks each crate's portable path; C math functions resolve to the `libm` sources `compiler_builtins` carries and are compiled like the rest (`rust/intake/src/driver/link.rs`); cargo's runs, the oracle, run under node's WASI with the width-1 run's request (`rust/intake/tests/wasi.mjs`), and the `#[should_panic]` tests libtest skips on wasm run on the host. `rust/intake/tests/effects` matches cargo test at width 1; the std binary `rust/intake/tests/std` (`packages std_program`) waits on C1's open intrinsics. Open: a filesystem from the request; WASI's `args_get` (std's `env::args`) built in-lane.
- [ ] C11 Column layout chosen by the compiler (array of structs to struct of arrays), derived from rustc's layouts and the JS shapes the compile sees, with no fixed sizes.
- [ ] C12 A hand-written kernel (such as a uor-matmul GEMM) admitted as one implementation of a rule's κ, held to it like a jet: by the agreement guard, until it is proved.
- [ ] C13 MIR vector types and `simd_*` intrinsics (`repr(simd)`, `core::arch`, `portable_simd`), so Rust that already uses SIMD maps onto rules instead of being scalarised.

## W. Load-time width and backends

- [x] W1 A width query shaped like `vsetvli`, `take(n)`: "I have n elements left; how many will you take?". It is answered by the environment: RVV `vsetvli`, SVE `whilelt` with `cntb`, an AVX-512 k-mask, 16 bytes on wasm `v128`, a WebGPU subgroup times its dispatch. Done: each backend answers `take` from what its environment reports (`app/host/lanes/width.mjs`; native `width.rs` reads AVX-512/AVX2/SSE2, SVE `cntb`/NEON, RVV `vlenb`; wasm `v128`; WebGPU subgroup × workgroup × dispatch from `device.limits`).
- [x] W2 Strip-mining with predicated tails, so any n runs at any width. Done: `strips(n, take)` in `app/host/lanes/rule.mjs`, the last strip predicated; every backend runs any n at any take (`identity.mjs` replays takes 1 to full width).
- [x] W3 Guests name rules by κ and answer plans (the rule's κ and its operands' κ). The host runs a plan at native width and returns canonical bytes, following prism-code's `src/webgpu.mjs`, with the agreement guard until each lowering family is proved. Done on the host: `app/host/lanes/plan.mjs` stores a rule and its channels by κ (blocks' content form), answers a plan at a backend's full width, holds it to the width-1 reference by channel κ (a difference throws), keeps the answer under κ({of, plan}), and answers a guest's plans in rounds (`withPlans`). Verdant's own plan capability is P2.
- [x] W4 Native x86 and ARM backends. Done: `app/host/lanes/native/` (Rust; x86_64 runs here, aarch64 and riscv64 build), held to the reference by `native-test.mjs` and `identity.mjs`.
- [x] W5 A WebGPU subgroup backend. Done: `app/host/lanes/webgpu.mjs` (WGSL from `wgsl.mjs`, prism-code's `webgpu.mjs` plan and readback rules); `wasm.mjs` adds wasm simd128. Kernels with memory, calls and unwinding run on all three (`execute.mjs`, `execute-test.mjs`).
- [x] W6 Width 1 for hosts without vectors: the reference semantics, not a separate evaluator. Done: the width-1 instance is `Run::run 0` on the reference (`app/host/lanes/reference.mjs`), not a separate evaluator.
- [ ] W7 Byte-identity acceptance: every compiled package replayed at every width available on each target, plus width 1, with any difference failing the build. Progress: `app/host/lanes/identity.mjs` replays the rule corpus at every take each backend has, plus width 1 (3393 runs across native, wasm simd128 and WebGPU agree); compiled packages join it as C lands them.
- [ ] W8 Frame rate per environment measured per backend, so a regression in throughput fails like a wrong answer.

## B. Blocks: κ, memory, transport

- [x] B1 A canonical content form that is width-free: elements in index order, fixed-width fields per typed column, and variable-width data in its own column. κ is BLAKE3 over it, and BLAKE3's own chunk tree is the only tree. No block size enters κ. Done: `blocks/src/Content` (LexLean, verified) and `app/host/blocks/content.mjs`: a b-bit element is ⌈b/8⌉ little-endian octets, variable data is `ends` plus data, a channel set is a manifest (`uor-x/channels/1`).
- [x] B2 Physical blocks derived on each host: the alignment unit is the largest of the vector byte width, the cache line and the GPU coalescing unit, all queried, and padding lies outside κ. Done: `app/host/blocks/host.mjs` `hostUnits` (vector bytes per backend from `app/host/lanes/width.mjs`, the OS's cache line, WebGPU's `minStorageBufferOffsetAlignment`), `blocks/src/Layout` `largest`/`alignedLength`.
- [x] B3 Memory channels are typed columns, aligned to the host's unit, with no tree heaps. Rules read and write channels whole, so there are no gathers or scatters. Done: `app/host/blocks/channel.mjs` (`Arena`, `Channel`, `layoutChannels`; an arena may be a `WebAssembly.Memory`), whole-column typed-array views, κ over content only.
- [x] B4 Checkpoints and session state are channels (they replace the tree-heap state in `app/host/state.mjs`). Done: `app/host/blocks/shred.mjs`: any LexLean type as columns (struct of arrays; sparse arms on the lane axis, dense below; recursive types as post-order node tables), so a channel of lanes' `Rule::State`/`Rule::Cell` is a checkpoint. `state.mjs` retires with the evaluator (X6, X7).
- [x] B5 Transport frames are whole BLAKE3 subtrees of κ, checked as they arrive. A frame is the largest that fits the transport's own spec limit (RFC 8831's 16 KiB for WebRTC). This replaces verdant-x's 4,600-byte IPNS parts and Verdant's stitch literals (2,700-byte chunks, 4,096-byte wire frames). Done: `app/host/blocks/tree.mjs` (BLAKE3's tree from its spec, held to prism-code's `blake3`), `frame.mjs` (transports and their spec limits; ordered streams carry no header, unordered ones the least index, addressed ones none), `blocks/src/Layout` `frameBytes`. verdant-x's adoption path is in `publish.mjs`'s header.
- [x] B6 One content form everywhere, with no encode or decode between the κ store, memory and the wire. A receiver whose alignment unit differs from the sender's makes one aligned copy. This retires LEB128 packing (`packed.mjs`) for runtime data. Done: the one form above is what the κ store, channels and frames hold; a receiver copies each verified frame once into its aligned destination. `packed.mjs`'s remaining uses feed the evaluator guest and retire with it (X3, X7).
- [x] B7 Subtrees are loaded on demand by κ when a rule first reads them. This keeps the on-demand idea and drops per-value fragments. Done: `app/host/blocks/slice.mjs` `openContent(κ, source).read(start, end)` fetches only the frames covering the range and the parent nodes on their paths, each checked against κ.
- [x] B8 Reduction trees: the left-balanced binary tree over element indices, the shape of BLAKE3's chunk tree, for every reduction and scan, floats included. Done, kernel-verified in `lanes/src/Run`: `treeColumnIsTree` (every tree reduction is `tree combine (height n)`), `treeIsLeftSizeSplit` (it splits at `UorXBlocks.Tree::leftSize n`, BLAKE3's split), `treePads`, and `scanIsPrefixTrees` (scan element i is the tree over the first i+1 elements). The combine is any `Op2`, floats included, so the order is fixed by the shape.

## P. Prism and Verdant

- [ ] P1 The holo carries the compiled rules and the block manifest, and names the targets it was compiled for. Progress, on the host: `app/host/lanes/holo.mjs` `storeHolo` writes a `uor-x/lanes-holo/1` κ object that names, by κ only, the stored kernel's root (kernel-store.mjs), an entries table (per entry the κ of the `Rule.start` rule that starts the kernel, stored as plans' rules are, and the κ of the channel it starts from, its index), the channel manifest of the data it carries, and its targets (the backends and widths it was checked on, `backendWidths`, and the guest profile). `openHolo` checks the holo, entries, targets, kernel root and data manifest against their κ and reads no function, static, rule or column until asked (`lanes/holo-test.mjs`). An entry's rule names the kernel by reference (plan.mjs: a plan's rule holds no kernel, each `Rule::Kernel` in it an index into the plan's kernel roots), so it is a few columns whatever the package's size, and one object for every holo. Left: Prism's own holo (`App.Holo`, prism-code) carrying this manifest, and the facets (P3).
- [ ] P2 The guest's portable baseline is `+simd128` under the wasm deterministic profile. Today uor-x's guest turns post-MVP features off and prism-code's guests have no SIMD. Verdant Engine gains the plan capability (W3), upstreamed.
- [ ] P3 Facets from the compiled form: coverage (from C1/C2's registers), effects (from C10's imports), vectors, behaviour (prints the rules), SPDX and the BagIt bundle.
- [ ] P4 Census restated over compiled results, cut loose from the evaluator.
- [ ] P5 A computation as an object: a compiled package and its request linked into one closed module whose opening computes the answer (straight-wasm's `linkRequest` pattern), with its κ and response stored as blocks. Progress, on the host: `holo.mjs` `storeComputation` links a holo's entry and a request (its channels by κ, and what the host answers imports from) into one `uor-x/lanes-computation/1` κ; `openComputation` runs the host's drive with every step (start, foldN slices, resume with the imports' replies, settle) a plan (`plan.mjs`): on a backend at its full width, held to the width-1 reference, kept by κ. The settled channels and each lane's stdout and stderr are stored as blocks and the answer bound under the computation's κ, so opening it again reads it. On kernels built in the test, the answer is one κ on native and wasm simd128 and at any slice. The executor is given the opened stored kernel (functions loaded as lanes reach them) and the reference its materialized value. Compiled packages (rust/intake `tests/cases` and `tests/effects`, slice 256): 22 of 26 entries give, on native and on wasm simd128, the outcome, detail, stdout, stderr and end `rust/intake/tests/lanes.mjs` gives at width 1, with one answer κ on both; `effects`' `rust_allocator_keeps_bytes` does on native (338 s) and outran 25 minutes on wasm. Left: `cases`' `index_out_of_bounds` and `slice_out_of_bounds` and `effects`' `c_allocator_keeps_bytes`, whose sweep programs are past what `rule.mjs` prints as one string ("Invalid array length" from `shown`, through native.mjs `ruleBytes`; the allocator entry's wasm run ran out of memory).
- [ ] P6 prism-code's kernel path accepts the LexLean members (it refuses all of them as of 0.11.14), so the proofs in L3 are checked by the Prism gate.

## A. Atlas operations that do real work

- [ ] A1 A byte's class as a per-element bit computation (docs/uor-answers.md section 1). LexLean theorems over all 256 bytes cover three facts: it is onto the 96 classes with fibres of 4 and 2, it equals the α-resonance partition, and it is equivariant under σ, τ and μ.
- [ ] A2 σ, τ and μ as their byte lifts (Gray steps on bit pairs, a swap of bits 4 and 5; τ⁴ = xor 0x4E) and as lane permutations on class-ordered columns, with a modular checksum (R96 style) as a canonical-tree reduction.
- [ ] A3 A class layout with the 3-fold modality as an axis of its own, so that the power-of-two axes take the host's width and predicated tails cover any width that doesn't divide them.

## X. Retiring the scalar machinery

Order, from the dependencies: X1, X2, X3, then the rest.

- [ ] X1 Split the core package: keep `Bits` and `Structure` (cut Bits' import of Syntax), and retire Syntax, Eval, Laws, Checks, CensusChecks and core/INTERFACE.md. The split is done: `base/` (`UorXBase`, base/INTERFACE.md) holds Bits (with `Signed`), Float and Structure and imports nothing; lanes imports base, not core. The retirement waits on X2 and X3.
- [ ] X2 Repoint Census, facets Coverage and Vectors, and App Generate/Model/Container/Export at compiled results. Drop `Source.program` and `fuel`.
- [ ] X3 Regenerate codecs (`tools/gen_codecs.py`) for the new types, and retire App.Decode.{Core,Mir,Js}.
- [ ] X4 Retire the hand MIR model: `rust/src/{Mir,Lower,Natives,Testing,RustLaws,Smoke}`, every generated MIR module, `rust/frontend` embed's `Mir::Body` target (it adapts to C3), `mir/link.rs`, `fixture.rs` and `model.rs`.
- [ ] X5 Retire the hand ECMA-262 model: `js/src/Js`, `js/authoring`, `js/prelude`, `js/frontend/{prelude,library,modules}.mjs`.
- [ ] X6 Retire App Drive, Session, Bodies, Language* and Load*, and fuel everywhere (Container, check.mjs, roots.mjs, working-set.mjs).
- [ ] X7 Retire uor-x's own linker (`app/host/modules.mjs`, `link.mjs`) and the evaluator guest (`app/guest`, `tools/guest.sh`, `profile.mjs`, the jets in `program.mjs`).
- [ ] X8 Rewrite docs/runtime.md, docs/kappa-root.md and the READMEs to the plan.

## T. Tools and outputs

- [ ] T1 `rust/frontend/src/embed.rs` `rename_strings` is a hand text scanner over printed terms. Replace it with renaming on the structured term as part of C3.
- [x] T2 SPDX reads npm lockfile v1, yarn.lock, pnpm-lock.yaml and non-root Cargo licences, and reports a manifest that fails to parse instead of reading it as empty. Done: `app/src/App/Read/{Yaml,Yarn,Pnpm,Index}`, `Npm` v1 tree, `Cargo` licences per carried Cargo.toml; `Facets.Spdx::Unread` names each manifest that does not parse; lookups share one balanced tree (`App.Read.Index`), n log n.
- [ ] T3 LexLean ask 1, observed axiom sets in a failed verify's JSON (docs/lexlean-asks.md).
- [ ] T4 LexLean ask 2, a titles glossary for source packages (docs/lexlean-asks.md).
- [x] T5 Publishing: catalog pins, verdant-x OPFS and IPNS (with B5). Done: `app/host/blocks/publish.mjs` (raw BLAKE3-CID blocks, a `uor-x/published/1` manifest and CAR for IPFS; IPNS record room derived in `ipns.mjs` as 6,287 bytes, so 4 KiB frames; prism-code's `opfsStore`; catalog pins).

## Order

* L1 to L3 come first: the rule language and its width-independence proof are what everything compiles to.
* Every size is derived (from a spec, the rule, its data or the host). Nothing waits on outside input.
* X1 to X3 can run beside L, because they only split and repoint.
* C1 and C2 next, since the registers make C3 to C9 mechanical. B1, B2 and W1 can start beside them.
* C3 and C4 (Rust) and C6 to C8 (JS) follow L. W2 to W7 follow C3. B3 to B7 follow B2.
* A, P and T can run when their inputs exist; A1 is settled in docs/uor-answers.md.
