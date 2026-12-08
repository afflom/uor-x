# SIMD scaling: from wasm v128 to any lane width

Research note, 8 Dec 2026. Read-only study; no code changed. Alex's ask was "simd1028 and beyond",
clarified as **arbitrary width with no cap**. So every fixed width below (wasm's 128, SVE's 2048,
RVV's 65536, a 32-lane warp) is treated as one instance a Prism must run on, never as a ceiling.

Labels: **[seen]** checked in code (file:line) or a primary source (URL). **[inferred]** is our
reasoning, not yet checked by building or running anything.

## 1. The thesis, restated as requirements

A Prism compiled from a crate or package is pure SIMD: uniform rules over lanes. For that to hold
at *any* width W:

1. **A rule's κ does not mention W.** A rule is written over an abstract lane count; W is bound
   only when a host runs it.
2. **A value's κ does not mention W.** κ names canonical content; the lane-aligned layout a host
   uses is a derived view of it, not what is hashed.
3. **Results do not depend on W.** Any operation whose result could depend on how elements are
   grouped into lanes (reductions, FP min/max/FMA, scans) has its grouping fixed by the rule, over
   element indices, not by the hardware's lanes.
4. **W, alignment and block size are read from the environment**, never written as literals
   (Alex's no-magic-numbers rule).
5. **Tails are predicated.** n need not be a multiple of W; the rule says what inactive lanes hold.

BLAKE3 is the existence proof for (1)–(3) [seen: prism-code `src/blake3.mjs:26-27`]: its chunk
tree (1 KiB chunks, binary Merkle) is fixed by the spec, while implementations hash 4, 8, 16 or
more chunks per instruction depending on the machine. The tree is canonical; the parallel degree
is free. Every Prism rule needs the same split. [inferred]

## 2. Path by path: how far each scales

| Path | Width available | Width discovery | Tails | Scales without cap? |
| --- | --- | --- | --- | --- |
| wasm SIMD (`v128`) | exactly 128 bits | none needed | scalar or masked by hand | No: fixed at 128 |
| wasm relaxed-simd | 128 bits | none | same | No; also non-deterministic across hosts |
| wasm flexible-vectors | runtime length (draft) | `vec.<t>.length` | open question | In principle yes; Phase 1, unimplemented |
| Arm SVE/SVE2 | 128..2048 in 128 steps | `cntb`, `rdvl` | `whilelt` predicates | Up to 2048 per register |
| Arm SME/SME2 | streaming VL (512 on M4) | `rdsvl` | predicates | Separate mode; fast only for outer products |
| RISC-V V | VLEN up to 65536 bits, LMUL up to 8 | `vsetvli` returns vl | vl itself shrinks | Widest ISA; `vsetvli` is the model to copy |
| AVX-512 / AVX10.2 | 128/256/512 | CPUID | k-mask registers | 512 fixed per ISA level |
| GPU subgroup (WebGPU/Vulkan) | 8..64 lanes × 32 bits, × workgroups × dispatch | `subgroup_size`, adapter min/max | SIMT masking | Yes in aggregate: width is lanes × threads × cores |

### 2.1 WebAssembly [seen unless marked]

- `v128` is standard since 2021 (Wasm 2.0) and shipped everywhere, Safari since 16.4
  (https://github.com/WebAssembly/proposals/blob/main/finished-proposals.md,
  https://web-platform-dx.github.io/web-features-explorer/features/wasm-simd). Alignment on
  `v128.load` is a hint (2^align ≤ 16) and never traps
  (https://webassembly.github.io/spec/core/valid/instructions.html).
- No engine widens `v128` code to wider registers by default. V8 has an experimental
  Turboshaft "revectorize" pass pairing 128-bit ops into 256-bit AVX2, behind a build flag and
  `--experimental-wasm-revectorize` (https://groups.google.com/g/v8-dev/c/K5p-8NIKLUM/m/v-eixuEDAAAJ).
  SpiderMonkey uses VEX encodings for 128-bit ops only (https://bugzilla.mozilla.org/show_bug.cgi?id=1708743).
  Cranelift lowers `v128` onto RVV at a fixed vl and onto AVX-512 encodings of 128-bit registers.
- Relaxed SIMD is in Wasm 3.0 (Sept 2025). Its ops (relaxed madd, min/max, swizzle, dot,
  laneselect) pick one of several legal results per host, so their outputs are not portable and
  must not feed κ. Wasm 3.0's **deterministic profile** fixes them
  (https://webassembly.github.io/spec/core/appendix/profiles.html); Wasmtime exposes it as
  `relaxed_simd_deterministic`. completeness.md W7 already asks for this profile.
- **Flexible vectors** is the only proposal for vectors wider than 128 bits, and is at **Phase 1**
  (https://github.com/WebAssembly/proposals). The draft has `vec.i8..vec.f64` with a runtime
  length query; masks and `set_length` are open; an SVE-like redesign with mask types is PR #27,
  revived after ~3 years dormant (https://github.com/WebAssembly/flexible-vectors/pull/27). No
  engine implements it (Wasmtime lists it unimplemented; SpiderMonkey bug 1865164 unassigned).
  There is no "SIMD256" proposal. Wide-arithmetic (Phase 4) is scalar 128-bit integer only.
- Memory64 is in Wasm 3.0 but costs 10–100%+ (explicit bounds checks) and pages stay 64 KiB
  (https://spidermonkey.dev/blog/2025/01/15/is-memory64-actually-worth-using.html). Custom page
  sizes (Phase 3) allow only 1 B or 64 KiB.
- wasm and the GPU: `wasi:webgpu` 0.3.0-rc is Phase 2; wasm calls the GPU, it does not run on it.

**Conclusion [inferred]:** inside wasm, 128 bits is the ceiling today and for the foreseeable
future. A width-agnostic rule can still *run* on wasm by strip-mining at 128 bits, but going
wider has to leave wasm: a host lowering (section 4).

### 2.2 Scalable CPU ISAs [seen unless marked]

- **SVE/SVE2**: VL any multiple of 128 up to 2048; predicates via `whilelt`; first-faulting loads;
  FADDA is the ordered FP sum; gathers "scale poorly with VL"
  (https://alastairreid.github.io/papers/sve-ieee-micro-2017.pdf). Shipping VLs: A64FX 512,
  Neoverse V1 2×256, Grace/V2 and NVIDIA Vera 128
  (https://nvidia.github.io/grace-cpu-benchmarking-guide/developer/vectorization.html). Apple M4
  has no plain SVE but SME with streaming VL 512 and a 4 KB ZA tile
  (https://github.com/tzakharko/m4-sme-exploration). [inferred] Mainstream SVE has settled on 128;
  width above that lives in SME units, which are fast for outer products into ZA and slow for
  plain streaming vector ops.
- **RISC-V V 1.0**: VLEN a power of two up to 2^16 = 65536 bits, LMUL groups up to 8 registers,
  `vsetvli` returns the vl the hardware grants (it may be less than asked), tail/mask policy is
  undisturbed or agnostic (https://docs.riscv.org/reference/isa/v20260120/unpriv/v-st-ext.html).
  RVA23 makes V mandatory. Shipping: SiFive X390 VLEN 1024 (https://www.sifive.com/cores/intelligence-x390),
  SpacemiT K3 VLEN 1024 (vendor-adjacent source). **`vsetvli` is the right shape for a Prism's
  width query:** "I have n elements left, how many will you take?" [inferred]
- **x86**: AVX10 rev 3.0 (Mar 2025) made 512-bit mandatory in AVX10.2
  (https://cdrdv2-public.intel.com/849709/356368-003-intel-avx10-technical-paper.pdf); Nova Lake
  ships AVX10.2 on P and E cores. AMD Zen 5 has native 512-bit paths and no AVX frequency
  offset (https://www.numberworld.org/blogs/2024_8_7_zen5_avx512_teardown). AMX tiles are 1 KB.
- **GPUs**: subgroup sizes are 32 (NVIDIA, Apple), 32/64 (AMD RDNA/CDNA), 8/16/32 (Intel).
  WebGPU subgroups shipped in Chrome 134 with `subgroup_size` and `subgroupAdd/Shuffle/Ballot`
  (https://developer.chrome.com/blog/new-in-webgpu-134). [inferred] For a Prism a GPU is the
  widest lane machine available: one rule over lanes × invocations × workgroups, width in the
  millions, with the subgroup size a runtime value exactly like VL.

### 2.3 How a width-agnostic rule maps onto each [inferred]

One rule representation, four lowerings:

- **Strip-mine with predication.** `while remaining > 0: w = take(remaining); apply rule to w
  lanes; advance`. `take` is `vsetvli` on RVV, `whilelt` + `cntb` on SVE, a k-mask on AVX-512, the
  constant 16 bytes on wasm v128 with a masked or scalar last step, and dispatch geometry on a GPU.
- **Element-wise rules** (map, zip, select, compare, bitwise, integer and IEEE-exact arithmetic)
  lower to any width with identical results. This is most of what a Prism should be.
- **Reductions and scans** are fixed by the rule as a canonical tree over element indices (as
  BLAKE3 fixes its chunk tree). A host evaluates that tree with whatever width it has; FADDV-style
  "whatever order the hardware likes" is not allowed for floats.
- **Permutations** are expressed as index maps over elements, not as byte shuffles within a
  register. Fixed 16-byte `pshufb`/`tbl` tables are a 128-bit idea and do not carry over.
- **Atlas structure.** The Atlas has 96 classes (index 24s+8d+l), with σ (shift by 24, order 4),
  τ (context rotation, order 8) and μ (modality reflection) as its symmetries [seen:
  UOR-Foundation/atlas-core `Classes.lex.tex:8-22,121-153`]. σ and τ are fixed cyclic rotations, so
  they lower to lane-uniform permutations. 96 = 3·2⁵ is not a power of two, while every ISA width
  is. So the layout should carry the 3-fold modality as its own axis (3 × 32, or 3 × (4 × 8)) and
  let the power-of-two axes take the derived width; a width that does not divide an axis is a
  predicated tail like any other. The belt (48 pages × 256 bytes = 12,288) is a separate structure
  with no proven link to the E8 instance (atlas-core README).

## 3. What Verdant, prism-code and uor-x impose today [seen]

Repos: verdant-engine (VE), prism-code 0.11.14 (PC, the version uor-x pins in
`app/host/package.json:7`), uor-x (UX).

- **Engine.** Guests run in the host JS engine's `WebAssembly` (`PC/core.mjs:30,53`,
  `VE/site/worker-runtime/core.mjs:13,32`, `UX/app/host/link.mjs:80-86`). There is no wasmtime or
  custom engine, and **no feature allow- or deny-list**: a guest with `v128` would validate.
- **Imports.** core-wasm worlds grant imports only by explicit capability (`PC/core.mjs:34`), and
  uor-x refuses any import at all (`UX/app/host/link.mjs:83`). The program linker requires exactly
  one memory (`PC/journey/model-guest.mjs:275`). So a guest cannot today call out to a host SIMD
  or GPU routine.
- **World contracts.** core-wasm@1 exports `memory`, `holo_alloc`, `holo_run -> i64` packing
  `offset<<32 | length` (`PC/core.mjs:1-15,61-63`); @2 adds `holo_step` with big-endian u32
  framed responses (`PC/session.mjs:6-8,81-104`); @3 adds κ checkpoints (`:18-65`). Limits are
  declared per app, not fixed. **No alignment is promised** for buffers.
- **The uor-x guest is scalar.** Target `wasm32-unknown-unknown`, Rust 1.97.1
  (`UX/app/guest/rust-toolchain.toml`); rustflags turn post-MVP features *off*
  (`UX/app/guest/.cargo/config.toml:8`: `-bulk-memory,-reference-types,-multivalue,-sign-ext,
  -nontrapping-fptoint`); `+simd128` is never set; no SIMD intrinsics in source.
- **wasm32 widths baked in.** `PAGE = 65536` (`UX/app/guest/src/lib.rs:91`, `UX/app/host/link.mjs:33`);
  program words u32 and `Node` = 4×u32 `repr(C)` (`lib.rs:78,2410-2425`, `program.mjs:81`); result
  ABI packs 32|32 into u64 (`UX/app/host/kappa.mjs:441-453`); an i32.const data offset is patched
  (`link.mjs:146-151`). Numbers have no ceiling: i64 fast path, then i128, then u32-limb bignums
  (`lib.rs:457-504`, `int.rs:17`).
- **Jets.** A definition whose closure digest (BLAKE3 over the canonical declarations it reaches)
  matches a table entry is compiled to a guest primitive (`PC/journey/model-guest.mjs:64-120`;
  uor-x's ~60 jets in `UX/app/host/program.mjs:265-326`). The model fixes the meaning; the jet is a
  faster implementation held to the reference evaluator by tests ("tested, not proved",
  `model-guest.mjs:10-11`). A drifted jetted definition is refused (`program.mjs:342-344`). **Jets
  run inside the guest**, so today they are bounded by what wasm32 can do.
- **Data layout.** Packed values are LEB128 byte streams (`UX/app/host/packed.mjs:1-19`), trie and
  state formats are byte-oriented (`format.json:45-51`): nothing is lane-aligned.
- **κ.** prism-code κ is BLAKE3 over whole objects, unchunked (`PC/archive.mjs:102`). Verdant's
  `KappaTransitionCache` keys by SHA-256 (`VE/crates/verdant-core/src/runtime_monoid.rs:330-355`).
- **Transport.** WebRTC kernel messages are 16 KiB (`VE/site/stitch-kernel.mjs:7,14-16`);
  `STITCH_L5_LIMITS` fixes `chunkBytesMax` 2700, `wireBytesMax` 4096 and 16 MiB budgets
  (`VE/site/stitch-swarm.mjs:10-24`). These are literals, not derived from lanes.
- **SIMD/GPU hooks that exist but are unused.** `BrowserCapabilities.wasm_simd_available`
  (`VE/crates/verdant-core/src/runtime.rs:22-23`) is never read. prism-code's `src/webgpu.mjs` is
  the right template: "A guest never calls the GPU. It answers a plan" (WGSL plus its BLAKE3
  address, invocation count, u32 buffers); the host admits it under the `model/webgpu-bridge`
  rules, dispatches it, and compares the readback word for word with the CPU result (`agree`,
  `differ`, `not-run`). Nothing imports it yet.
- **MIR has no vector type.** `Ty` is int, bool, char, unit, float, other
  (`UX/rust/src/Mir.lex.tex:113-123`); no `repr(simd)` or `simd_*` intrinsics are modelled, so Rust
  `core::arch`/`portable_simd` code cannot be lowered yet. Integer widths are already parametric
  (`Ty.int bits signed`), and pointer width is read from rustc (`rust/frontend/src/dump.rs:311-329`).

## 4. Where a Prism exceeds 128 bits and keeps the same κ [inferred]

The key fact from section 3: **κ names the model definition (its closure digest) and canonical
bytes, never the machine code that computes it.** The evaluator guest's κ already changes on every
rebuild without changing any model κ. So any implementation that returns the same bytes is free to
use any width. Three routes, in order of reach:

1. **Guest v128 (128 bits, now).** Enable `+simd128` in `app/guest`, under the deterministic
   profile (no relaxed ops). Model κ unchanged; the evaluator's pinned κ changes once. Ceiling 128.
2. **Host lowering of rules (any CPU width).** A rule primitive the guest does not execute but
   *answers as a plan*: the κ of the rule plus the κ of its operands. The host runs it with its
   native width (SVE/RVV/AVX-512 via a native host, or wasm v128 in a browser), and returns the
   canonical bytes. This needs one capability import (or a stop-and-resume effect, which the
   app already uses for `uor.load`), so no new guest machinery.
3. **GPU lowering (width in the millions).** The same plan, lowered to WGSL, through the
   `webgpu.mjs` pattern. Readback is compared with the CPU path until agreement is proved.

In all three the trust argument is the jet argument: the model fixes the meaning, the lowering is a
faster implementation. Today that is "tested, not proved"; for κ to stay honest at every width,
each lowering family needs either a proof that it computes the rule (one proof per rule *family*
and lowering, not per width) or the agreement guard on every run.

## 5. Lane-aligned memory and transport at large widths [inferred unless marked]

- **Alignment from the host.** Linear memory placement is not specified by wasm; lane alignment is
  only what the module does with its own offsets. A host's alignment unit is the largest of: its
  vector byte width (VL/8), its cache line (64 B x86/most Arm, 128 B Apple M and AMD RDNA, 256 B
  A64FX [seen]), and its GPU coalescing unit (32 B sectors on NVIDIA, 128 B on RDNA [seen]). All of
  these are queryable; none should be written down.
- **κ blocks sized from the width, without κ depending on it.** Hash canonical content with a fixed
  tree (as BLAKE3 does); let the *physical* block be the derived alignment unit, with padding that
  is never hashed. Then the same κ names the value on a 128-bit wasm host and a 65536-bit RVV host,
  and each stores it in its own layout. completeness.md U9 already requires κ to be independent of
  packed layouts.
- **Transport.** Frames should carry whole lane blocks so a receiver maps them without
  reserialising. The fixed constants in Verdant's stitch layer (2700-byte chunks, 4096-byte wire,
  16 KiB WebRTC messages) are the first things to derive: WebRTC's 16 KiB is an RFC 8831 interop
  limit [seen], the others are literals. Since the canonical form is width-free, sender and
  receiver may have different widths; each realigns into its own layout on receive only if their
  alignment units differ, and that is a copy, not a re-encode.
- **LEB128 packed values** cannot be lane-aligned. A lane-aligned format needs fixed-width fields
  per typed column (structure of arrays), with variable-width data in its own column.

## 6. The real limits at any width [seen where cited, otherwise inferred]

- **Cross-lane shuffles.** A full permute's cost grows with width (Zen 5 VPERMI2B: 3 / 4 / 4.9 cycles
  at 128 / 256 / 512 bits [seen]). Rules should prefer fixed-pattern rotations (the Atlas σ, τ)
  and block-local permutes; arbitrary index maps become gathers.
- **Reductions.** A tree reduction takes log2(W) steps; an ordered FP reduction is linear in W. With
  the tree fixed by the rule, cost is O(log n) depth regardless of W, but the result never depends
  on W. FADDA is unavailable in SVE streaming mode [seen].
- **Gather/scatter** run at about one element or one line per cycle per port and do not scale with
  width [seen: SVE paper]. Lane-aligned κ layouts exist to avoid them.
- **Irregular control flow.** Lanes that diverge run both paths under a mask (SIMT and SVE alike).
  Rule-per-lane programs where each lane takes a different branch degrade toward scalar. This is
  where compiled MIR/JS control flow meets the thesis hardest: the evaluator stepping one program
  is inherently scalar; SIMD applies across many independent values or requests, or inside
  data-parallel library bodies.
- **Memory bandwidth.** Per-core DRAM bandwidth is a few bytes per cycle, far below what one 512-bit
  FMA stream consumes; only cache-resident or reused data (SME ZA, GPU shared memory) gains from
  width. Width helps compute-bound rules; memory-bound rules are limited by the roofline.
- **Determinism.** Relaxed SIMD, unordered FP reductions and FP min/max/NaN differences across
  hosts break κ of results. Use the deterministic profile and canonical trees.

## 7. Answers

**How far each path scales.** wasm: 128 bits, fixed, with flexible vectors at Phase 1 and
unimplemented. SVE: 2048 bits per register (shipping mostly 128, 256, 512). RVV: 65536 bits, times
LMUL 8 (shipping up to 1024). x86: 512. GPUs: 32 or 64 per subgroup, but effectively unbounded across
a dispatch. With the rule representation width-free, none of these is a ceiling for a Prism: each
is a value of W the host reports.

**What blocks wider than 128 today.**
1. Wasm has no type wider than `v128`, and the uor-x guest does not even enable `v128`.
2. Guests import nothing, so no jet can run outside the guest; all jets run as wasm32 code.
3. The data formats are byte streams (LEB128), not lane-aligned columns.
4. MIR has no vector type and no SIMD intrinsics.
5. The world ABIs and the guest are wasm32 throughout (u32 words, 32|32 result packing, 64 KiB pages).
6. Transport chunk sizes are literals.

**What uor-x would need.**
1. A width-free rule form in the model: element-wise rules, canonical reduction trees, permutations
   as index maps, and an explicit predicate for tails.
2. A host width query modelled on `vsetvli` ("given n, how many lanes now?"), answered from the
   environment: SVE `cntb`, RVV `vsetvli`, CPUID, WebGPU subgroup size, or 16 bytes on wasm.
3. A plan-answering capability so the guest emits κ-addressed rule plans and the host executes them
   at native width, following `prism-code/src/webgpu.mjs`, with the agreement guard until each
   lowering family is proved.
4. A lane-aligned κ object format: canonical hashed content, derived physical alignment, padding
   outside κ.
5. `+simd128` in the guest under the deterministic profile, as the portable baseline.
6. MIR vector types and `simd_*` intrinsics (completeness R6), so Rust code that already uses SIMD
   maps onto rules instead of being scalarised.
7. memory64 (completeness M3.7) where values exceed 4 GiB, accepting its bounds-check cost.
8. Derived transport chunking in Verdant's stitch layer.

**Not answered here.** The straight-wasm 0.2.0 rule-30 sample was not reachable: the npm package
returns 404 and the only repository that holds it (`maurathat/prism-ide-harness`) is not readable
from this session. Whether it emits `v128` and how it parameterises width is unknown.
