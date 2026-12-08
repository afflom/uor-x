# The three UOR questions, answered by derivation

8 December 2026. docs/plan.md left three points open because only UOR could settle them: the byte-to-class
map, what the seven operators mean for lanes, and "Atlas ISA". UOR's sources don't settle any of them in one
place, so this note collects every statement, says why they disagree, and derives the answer the structure
forces. Each claim is marked **[sourced]** (a UOR source says it), **[derived]** (follows from sourced facts,
checked exhaustively where finite) or **[adopted]** (a precedent we take because nothing forces a different
one).

Sources read (shallow clones, 8 Dec): UOR-Foundation atlas-core (2fb8764, 1 Dec 2026), research/atlas-embeddings
(bfccda3), atlas-12288 (aef42a6, archived Oct 2025), uor-framework and its wiki (d08a8c1), prism (8d15db5),
uor-addr, uor-matmul, compression; Hologram-Technologies hologram-compute (58f3116) and Hologram; afflom
UOR-Atlas-UTQC (b971731), vTensor, verdant-engine, atlas-explorer, verdant-resonance, rule30,
frontiers-and-foundations; uor.foundation llms.txt and llms-full.txt.
Not reachable (GitHub 403 or private): UOR-Foundation/f1 (holds `AtlasClasses.lean`), sigmatics,
afflom/Hologram, afflom/AtlasAGI, Hologram-Technologies hologram-docs and hologram-architecture. `uor-atlas.md`
and TF1 are unpublished. No "hologram-cs" mix or Hologram book appendix exists in any reachable source.

## 1. The byte-to-class map

### Every statement

| # | Statement | Where | Layer | Status |
|---|---|---|---|---|
| S1 | `class = b mod 96` | atlas-12288 `lean/UOR/Prime/Structure.lean:42`, `ffi/c/uor_ffi_hybrid.h:54`; atlas-core `Limits.lex.tex:13` | byte | implemented in atlas-12288; atlas-core models it only to prove it loses information (`the_class_of_a_byte_loses_information`: 0 and 96 collide) |
| S2 | resonance R(b) = ∏ αᵢ^bᵢ with α₀ = 1 and the unity constraint α₄α₅ = 1 gives exactly 96 classes | atlas-12288 docs (`faq.md:165`, `Structure.lean:17`, `uor_ffi.h:10`); the Hologram book appendix as cited in plan.md | byte | prose only; no code uses α |
| S3 | label (e₁,e₂,e₃,d₄₅,e₆,e₇), d₄₅ = e₄ − e₅ ∈ {−1,0,1}; 2⁵·3 = 96; extends to 8 coordinates with even parity; edges are Hamming-1 flips "excluding e₇ and bit-0"; the mirror flips e₇ | research/atlas-embeddings `src/atlas/mod.rs:120-153, 205-239, 460` | Atlas vertex | implemented (never applied to a byte) |
| S4 | class index = 24·h₂ + 8·d + ℓ, h₂ < 4, d < 3, ℓ < 8 | atlas-core `Classes.lex.tex:8-12`; UTQC `params.rs:116-124`; uor-matmul `model/constants.toml:38-41` (scope 4, modality 3, context 8); cited from f1 `AtlasClasses.lean` and `uor-atlas.md` | class coordinates | implemented and kernel-checked in atlas-core |
| S5 | an identification of class indices with labels under which σ, τ, μ preserve every edge, σ and τ preserve every E8 inner product, and τ⁴ is E8 negation | atlas-core `work/scripts/gen_equivariant.py:33-60`, `Equivariant.lex.tex` | class ↔ vertex | kernel-checked; atlas-core says it was found by search, not shown canonical |

### Why they conflict

They sit at different layers. S2 and S3 say how a byte's bits become a class (a partition of the 256 bytes).
S4 says how the 96 classes are numbered. S5 joins the numbering to the labels. Only S1 claims to be a whole
byte-to-index map, and it is the one that disagrees with the rest: it gives 64 classes of 3 bytes and 32
of 2, while S2 and S3 give 32 classes of 4 and 64 of 2. No two bytes share a class under both, so S1 is not
a relabelling of the others. atlas-12288's own docs contradict its code (they assert class(255) = 47; the
code gives 63), and atlas-core, the newest synthesis, treats S1 as a stand-in it proves lossy.

### The derivation

1. **[derived] The class must be a function of the byte's bits, one group at a time.** Every UOR operation
   on bytes is bitwise or ring-wise (uor-foundation `PrimitiveOp`); the Atlas generators must act on bytes
   in lanes (section 2); and a residue mod 96 has no bit structure, since 96 = 3·2⁵ does not divide 256.
2. **[derived] 96 = 2⁵·3 from 8 bits forces one dropped bit and one collapsed pair.** A factor 3 can only
   come from a pair of bits whose 4 states fall to 3. The other 6 bits must give 2⁵, so one bit is ignored.
   That is S2 exactly: α₀ = 1 drops bit 0; α₄α₅ = 1 merges (b₄,b₅) = 00 with 11. It is also S3: d₄₅ = e₄ − e₅
   merges e₄ = e₅, and the 8-coordinate parity makes one bit dependent. So **byte bit i is the coordinate eᵢ**,
   and S2 and S3 are one statement.
3. **[derived] The merged pair is the middle modality.** μ (d ↦ 2 − d) must lift to a permutation of bytes,
   so it must map each class to a class with as many bytes. It fixes d = 1 and swaps 0 and 2, so the
   4-byte classes must be d = 1, which is d₄₅ = 0 (S5 also has d₄₅ = d − 1). μ on a byte is then the swap of
   bits 4 and 5.
4. **[adopted] The numbering is S5's.** It is the only identification checked against both the label graph
   and E8. Any other valid one differs from it by an Atlas automorphism, so the structure is the same.

The result, a per-byte bit computation with no table and no division:

```
x  = gray⁻¹(b₁ b₂)      k = gray⁻¹(b₃ b₆)      (gray = 00, 01, 11, 10)
h₂ = (x + k) mod 4      d = b₄ − b₅ + 1        ℓ = 2k + b₇
class = 24·h₂ + 8·d + ℓ                         (bit 0 is ignored)
```

**Checked exhaustively over all 256 bytes:**

* it reaches all 96 classes, with 32 classes of 4 bytes and 64 of 2;
* its partition equals the α-resonance partition of S2 (generic exact rationals, α₀ = 1, α₄α₅ = 1);
* σ, τ and μ preserve every edge of the label graph;
* each generator lifts to a byte bijection made of bit operations:
  * σ is a Gray increment on (b₁, b₂);
  * τ sets b₇ if it is clear, otherwise clears it, Gray-increments (b₃, b₆) and Gray-decrements (b₁, b₂);
  * μ swaps b₄ and b₅;
* τ⁴, which is E8 negation, is `b xor 0x4E` on bytes;
* under S1 neither σ nor μ can lift at all, because they map 3-byte classes to 2-byte ones.

Byte 0 (all coordinates zero, the unity position of S3) is class 8, which is (h₂, d, ℓ) = (0, 1, 0). Its
mirror is class 9. Class 8 holds bytes {0, 1, 48, 49}.

The check program is in the project's shared files (`scratch/uor-answers/derive.py`). In uor-x it becomes
LexLean theorems over the 256 bytes (A1).

## 2. The seven operators

### Every statement

* **[sourced] The seven operators are prism's**, from uor-framework ADR-026
  (wiki `09-Architecture-Decisions.md:2518-2623`):
  * `compose`
  * `parallel_compose`
  * `fold_n`
  * `tree_fold`
  * `first_admit`
  * `partition_product`
  * `partition_coproduct`

  The ADR says "any route reachable through these seven operators applied to substrate-closed primitives is
  prism-closed". uor-foundation's catamorphism evaluates them (`Term::FirstAdmit`, `Term::Recurse`), which
  is the "free monoid with a fold" that plan.md quoted.
* **[sourced] The Atlas generators are a separate set:** σ (`(c + 24) mod 96`, order 4), τ (ℓ + 1 mod 8,
  order 8) and μ (d ↦ 2 − d, order 2), in atlas-core `Classes.lex.tex:18-22` and UTQC `generators.rs:111-115`.
  * They commute and generate Z₄ × Z₈ × Z₂ (order 64).
  * UTQC folds words over {σ, τ, μ, Flow} from the identity.
* **[sourced] No reachable source names Sigmatics' seven** (mark, copy, swap, merge, split, quote, evaluate);
  sigmatics needs credentials.
* **[sourced] Name clashes:**
  * atlas-embeddings uses τ for the e₇ mirror (order 2).
  * UTQC's compiler comments call σ, τ, μ "fusion twist", "S4 transposition" and "conjugation mirror".

### Why they conflict

plan.md mixed two sets: prism's seven composition operators, and the Atlas generators. They are different
things at different layers. The seven compose rules; σ, τ and μ are data maps on classes.

### Lane meaning [derived]

Each operator has a lane meaning that is independent of width. This makes them the rule language's
combinators (L1), so plan.md's line that the seven operators "do no work in the compiler" is withdrawn.

| Operator | Prism meaning | Lane meaning |
|---|---|---|
| `compose(f, g)` | g after f | one fused rule; each lane runs g∘f with no cross-lane traffic |
| `parallel_compose(f, g)` | A × B → C × D | two column groups side by side; f on A's columns and g on B's, in the same lanes |
| `partition_product(A, B)` | sites A + B | a block's columns are A's columns followed by B's (typed columns, B-items) |
| `partition_coproduct(A, B)` | sites max(A, B) + 1 | a tag column plus payload columns padded to the larger side; both arms run under masks and the tag selects (if-conversion, L5) |
| `fold_n(n, init, step)` | bounded iteration | per-lane state stepped n times by a uniform rule; n comes from the rule or the host (ADR-037's `FOLD_UNROLL_THRESHOLD` is a `HostBounds` value, so unrolling is the host's choice and never changes bits) |
| `tree_fold(r, leaves)` | pairwise halving, depth ⌈log₂ n⌉ | the cross-lane reduction, its tree fixed by leaf index and never by width (B-items' left-balanced tree) |
| `first_admit(domain, p)` | first index in ascending order that passes, or exhausted | p evaluated lane-wise over the candidates, then a minimum-index `tree_fold` over the admitting lanes; blocks are scanned in order and the scan stops after the first block with a hit. p is pure, so this equals the sequential short-circuit at every width |

σ, τ and μ on a class column are per-element maps: the bit operations of section 1 on bytes, or the closed
forms above on class indices. On a column laid out by class they are fixed lane permutations:

* σ rotates by 24 lanes;
* τ rotates each 8-lane group;
* μ swaps the d = 0 and d = 2 groups.

None of them needs cross-lane arithmetic. The cross-lane Atlas operations (uor-matmul's projectors, R96-style
sums, uor-addr's lexicographic minimum) are `tree_fold`s.

## 3. "Atlas ISA"

### Every statement

* **[sourced] hologram-compute names "Atlas ISA" only as a future backend:**
  * ADR-043:33 and plan 043:161 ("an alternative executor that consumes the same `CompiledPlan`");
  * ADR-051:190 ("the Workspace type is owned by the backend");
  * ADR-050:42 (backends "conform to the canonical contract").
* **[sourced] It is not built.** SPRINT 5.2 is ticked, but only the CPU and WGPU backends were built
  (Metal exists separately).
* **[sourced] The pieces it would consume:**
  * the `Backend` trait: `dispatch(KernelCall, Workspace)`;
  * `KernelCall`'s 92 variants, the first ten of which are uor-foundation's `PrimitiveOp`s;
  * ADR-054/055: composites desugar to `PrimitiveOp` pipelines, and anything else returns `UnsupportedOp`;
  * KC-7: a backend "changes speed, never bits".
* **[sourced] Elsewhere:**
  * No opcode table, register model or lane model exists anywhere.
  * uor-matmul uses "Atlas" for a number encoding (octet streams; scope 4, modality 3, context 8), not a
    backend.

### The derivation

1. **[derived]** A backend consumes the plan unchanged (ADR-043) and must match the canonical kernels bit for
   bit (ADR-050, KC-7).
2. **[derived]** Composites are `PrimitiveOp` pipelines whose Term tree is their lowering (ADR-055).
3. **[derived]** Prism-closed routes are exactly the seven operators over the primitives (ADR-026).

So the Atlas ISA is the instruction set for that closed vocabulary:

* operand types: lanes of the declared ring (Witt level), class columns and masks;
* data instructions: uor-foundation's 18 `PrimitiveOp`s (neg, bnot, succ, pred, add, sub, mul, xor, and, or,
  le, lt, ge, gt, concat, div, mod, pow), applied lane-wise;
* Atlas instructions: the byte-to-class map and σ, τ, μ, as bit operations or lane permutations (section 1);
* structure: the seven operators, as section 2 lowers them;
* width: a parameter, not part of the ISA. Each host's vector unit (v128, AVX-512, SVE, RVV, a GPU subgroup)
  is one realisation of it.

That is uor-x's lane rule language. **uor-x's compiled output is the Atlas ISA**, and hologram-compute's
future Atlas backend is one consumer of it.

## What changes in uor-x

* plan.md: the three open points are closed here, and the line that the seven operators do no work is
  corrected.
* completeness A1: no longer waits. It is the bit map above, with its theorems over all 256 bytes.
* A2: σ, τ and μ take the byte lifts above, and τ⁴ = xor 0x4E.
* L1: the rule language's combinators are prism's seven operators, as in the table in section 2.
* W: a host backend realises the Atlas ISA at its width.
