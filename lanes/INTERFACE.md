# lanes: the lane rule language (UorXLanes)

What uor-x compiles a package to (docs/plan.md, docs/completeness.md group L). A rule is first-order data, so a
Verdant guest can hold, hash and run it; its κ never names a width. Every width computes the bytes width 1
computes, and that is proved once for the whole language (`Run::widthFree`, verified by `tools/verify.sh lanes`).

## Modules

| Module | Holds |
|---|---|
| `Rule` | The data: element types, values, faults, outcomes, per-lane programs (kernels), lane state, cells, and the rule term. |
| `Ops` | Element semantics of every operation, on bit patterns, reusing `UorXBase.Bits` and `UorXBase.Float`. |
| `Lane` | One lane: operands, statements, memory, calls, dispatch, effects, one block. |
| `Index` | A left-balanced tree (BLAKE3's shape) over a list for lookup by position in O(log n): `build`, `lookup`, `size`; `lookupBuilt` proves lookup is the list walk `nth`. |
| `Run` | Every width: work items, the masked sweep, strip-mining, left-balanced trees, the rule's semantics `eval extra rule mask channels` at width `extra + 1`, and the proofs. |

## Data (`Rule`)

* `Ty`: `integer bits signed`, `float exponent fraction` (IEEE 754 binary), `boolean`, `address bytes` (a
  pointer's size from rustc's target layout). Bit counts come from the package, never from us.
* `Value`: `word n` (a bit pattern), `pointer allocation offset` (provenance is the allocation), or `loose address`
  (an address with no provenance, `ptr::without_provenance`; it can't be dereferenced).
* `Outcome`: `ok value`, `raised value` (panic, JS throw), `faulted fault` (typed: `unreachable`, `noBlock`,
  `noRegister`, `noChannel`, `noCandidate`, `noAllocation`, `outOfBounds`, `notAWord`, `notAPointer`,
  `exposedAddress`, `uninitialized`, `readOnly`, `freed`, `terminated`, `notUnwinding`). A fault poisons its lane
  only.
* `Kernel`: a per-lane program: `functions`, each a `Function {blocks}` (each block `statements` then a
  `terminator`, like MIR basic blocks; block 0 is the function's entry, block targets are local to the function),
  an `entry` function, and `statics`: read-only `Static {align, bytes}` allocations (constants, string literals)
  that every lane points into without a copy. Mutable statics and thread-locals are per-lane allocations the code
  makes. A kernel is a graph: each `Function` and each `Static` is its own κ object, calls name a callee by
  function index, and a host loads a function on first reach. `Run::linked` lays the functions end to end
  (targets relocated, callees replaced by their entry blocks; a callee past the last function gives the fault
  `noBlock`) and `Run::entryBlock` is the entry function's first block, so the lane semantics and every width
  theorem are unchanged by how blocks are found.
* Memory: a lane's `memory` is a list of `Allocation {base, bytes, live}`. Allocation indices below the number of
  statics name the kernel's statics. Every allocation has a deterministic address: statics are laid out from the
  first address after null in order, each aligned, and a lane's allocations follow from its `top`, each at
  `alignUp(top, align)`; the same at every width. A `Byte` is `plain n`, `piece allocation offset part` (a
  pointer's bytes keep provenance) or `uninit`; reading `uninit` as a word is the fault `uninitialized`.
  * `Stmt`: `unary`, `binary`, `ternary` (fma, select), `pick dst channel index` (read any column at a per-lane
    index, mod its length), `lookup dst table index` (out of range gives 0), `allocate dst size align` (bytes
    start `uninit`), `free pointer` (the allocation is dead: later use is the fault `freed`), `advance` (pointer
    plus a signed offset), `address dst pointer` (`ptr.addr()`, no exposure needed), `withAddress dst pointer
    address` (`ptr.with_addr`), `fromAddress dst address` (exposed provenance: the live allocation whose bytes
    hold the address, else one the address is one past the end of, else a `loose` value; so an address where one
    allocation ends and the next begins names the next), `load ty pointer`, `store ty pointer value`, `copy target source count`
    (memmove semantics), `fill target byte count`, `compare dst ty a b count` (unsigned bytewise, −1/0/1 in
    `ty`), `caught dst` (the value being unwound, in a cleanup or catch block; reading it does not end the unwinding,
    so a cleanup block may read it and still `resumeUnwind`). Converting a pointer to an
    integer gives its address; an integer to a pointer resolves it like `fromAddress`.
  * `Term`: `goto`, `branch`, `switch`, `call callee args result next unwind` (callee is a function index), `dispatch selector callees args
    result next unwind` (dyn and fn pointers: a per-lane index into a candidate table; out of range is the fault
    `noCandidate`), `effect operation args result next` (a host import: the lane waits), `return`, `raise`,
    `resumeUnwind` (MIR's UnwindResume), `unreachable`. `unwind` is MIR's unwind action: `continue` (propagate
    to the caller's frame), `cleanup block` (the caller continues there, holding the raised value),
    `terminate` (the fault `terminated`), `unreachable`.
* `State`: one lane's checkpoint: `index`, `block`, `registers`, `stack` of `Frame`s (each with its unwind action), `memory`, `top` (the next free address), `raising` (the value being unwound), `status`
  (`running`, `waiting operation args result next`, `done outcome`). Session state is a channel of these.
* `Cell`: a column element, `outcome o` or `lane state`. A channel is a `List Cell`; a rule maps channels to
  channels.

## Element semantics (`Ops`)

Agreed with the width/backends thread: integers wrap mod 2^bits; `div`/`rem` are total as RISC-V V defines them
(x/0 = all ones, x rem 0 = x, MIN/−1 = MIN, MIN rem −1 = 0, truncating); `succ`/`pred` step by one and `pow` is
base^exp mod 2^bits (uor-foundation's PrimitiveOps; on floats, like the other bit ops, they act on the pattern); shift and rotate amounts are taken mod
bits, `shr` is arithmetic when signed; comparisons give 0/1 words (masks on hosts); `cmp` gives −1/0/1 in the
operand's type (IEEE totalOrder for floats); `addOverflows`/`subOverflows`/`mulOverflows` give the flag a
checked MIR op needs beside the wrapped value. Floats round to nearest-even, every NaN result is the canonical
quiet NaN (Wasm 3.0 deterministic profile), `min`/`max` are IEEE 754-2019 minimum/maximum; float to int
truncates and saturates with NaN to 0; `bitcast` keeps bits. A pointer converts only to a pointer: anything else
is the fault `exposedAddress`.

## The rule term: prism's seven operators (docs/uor-answers.md section 2)

| Constructor | Operator | Meaning over lanes |
|---|---|---|
| `compose inner outer` | compose | `outer` after `inner`; the mask carries over while the lane count is kept |
| `parallel split left right` | parallel_compose | `left` on the first `split` channels and `right` on the rest, outputs side by side; each side keeps the mask when its lane count is the mask's, else runs every lane |
| `product left right` | partition_product | both on the same channels, `left`'s columns then `right`'s |
| `coproduct tag left right` | partition_coproduct | tag column; `left` runs masked to lanes whose tag is 0, `right` to the rest, outputs merged lane by lane, the shorter arm padded |
| `foldN count kernel source` | fold_n | `count` masked sweeps of a kernel over a channel of lane states |
| `treeFold op ty source` | tree_fold | the left-balanced tree over the active lanes' indices |
| `firstAdmit test` | first_admit | `test`'s first column decides each lane; the earliest admitted index, or the lane count when none is |

Leaves: `columns at` (route channels), `start kernel args` (a lane per element, registers from the argument
channels), `settle source` (finished lanes to their outcomes), `resume source replies` (answer waiting lanes only: an
`ok` reply is the effect's result, a `raised` reply raises at the effect, unwinding through the lane's frames like
`raise`, a `faulted` reply faults the lane; a lane that is not waiting keeps its state whatever its reply),
`permute source map` (`affine scale shift` or `gather channel`, indices mod n), `scan op ty source` (element i
is the left-balanced tree over 0..i: the binary digits of i + 1 as aligned perfect runs, largest first, folded
from the right).

## Width (`Run`)

* `eval extra rule mask channels` runs at width `extra + 1`; `run extra rule channels` with every lane active.
  The width-1 instance, `eval 0`, is the reference semantics.
* Strip-mining: lanes go in chunks of the width in index order; the last chunk's missing lanes are inactive
  (`Work.idle`) and produce nothing. Within a chunk a kernel step runs block-major: each block applies, under
  the mask "this lane was at this block when the sweep began", to every lane of the chunk.
* Trees: each level pairs neighbours (the odd last element is carried up), each level strip-mined; this is
  BLAKE3's left-balanced tree. Scans use the perfect levels. Kernel-verified: `treeColumnIsTree` (the
  level-by-level reduction is `tree combine (height n)`, which splits at 2^(depth-1)), `treeIsLeftSizeSplit`
  (for two or more cells that split is `UorXBlocks.Tree::leftSize n`, each side at depth `height n - 1`) and
  `treePads` (a deeper tree over fewer cells is the same tree), so the shape is BLAKE3's at every node; and
  `scanIsPrefixTrees` (scan element i is `tree combine (height (i+1))` over the first i+1 cells, per lane `laneIs`).
* Width-1 reference: `Run::reference rule mask channels` (and `runReference`, what the reference app answers)
  steps each lane straight to its own block, found in `blockIndex kernel` (an `Index` over `linked kernel`), so a
  sweep costs the lane's block, not the kernel's size. Kernel-verified equal to `eval 0` (`referenceIsEval`,
  `runReferenceIsRun`), through `sweepFinds` (a block-major sweep runs exactly the lane's block),
  `directIsPerform` and `foldDirectIsSweeps`. Kernel statics are a `Lane::Statics {placed, table, count}`: an
  allocation index below `count` is looked up in the table in O(log statics), any other in the lane's memory
  after them, so lane memory access does not walk the statics.
* Theorems: `interchange` (block-major sweep = lane-major), `chunkIsPerform`, `stripIsPerform` (any chunk size
  with masked tails = one work item at a time), `stripAtWidthFree`, the per-leaf lemmas, `widthFree` and
  `runWidthFree`: `eval extra rule mask channels = eval 0 rule mask channels` for every rule.

## Hosts and effects

A rule is total: it does not loop. Running a program to completion is the host's drive: apply
`foldN count kernel` with a count the host picks (its slice, like `FOLD_UNROLL_THRESHOLD`), answer `waiting`
lanes with `resume`, repeat until `settle` leaves no lane. A finished lane is untouched by further sweeps, so the
count never changes bits.

A compiled Rust package declares its effects: each foreign item it reaches is an import with its signature and ABI,
and the register `rust/intake/IMPORTS.md` (generated from what the target's `std` reaches) gives each one a lane
lowering (the allocator, errno, `memcpy`, and C math compiled from `libm`'s Rust: no host round trip), a host answerer (`app/host/lanes/imports.mjs`:
stdio, clocks, randomness, the request's arguments and environment), an end (`exit`, `abort` as outcomes) or a typed
refusal naming the import. A wasm import is named `module::field` (`wasi_snapshot_preview1::random_get`), and a
libc constant that is a static's address (wasi-libc's clocks) is answered by which static it is. The reference drive calls the host's answer as `answer(operation, args, lane, index)`; a
reply is a `Rule.resume` reply or `{outcome}`, which ends the lane with that outcome.

## Imports and owners

lanes imports `UorXBase` (Bits with its `Signed`, and Float; base/INTERFACE.md), not core, and `UorXBlocks.Tree`. blocks owns the canonical
content form and BLAKE3's tree shape (`UorXBlocks.Tree.leftSize`); lanes defines the reduction fold.
