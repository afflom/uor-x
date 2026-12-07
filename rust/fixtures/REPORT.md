# Fixture identity report

Each case runs one MIR body twice: lowered to core and run by
`UorXCore.Eval` through Rust's first-order natives (`Natives::evaluate`, via
`runRust`), and by UORust's own evaluator (`Mir::evaluate`), both with the
fuel the case was measured to need (`fuel.json`). `tally.mjs` runs every case
on uor-x's evaluator guest and writes `outcomes.json`, marking any case whose
outcomes differ; `lexlean --project fixtures.lexlean.toml verify` proves the
same equalities (the `<Mod>Theorems` modules) in Lean's kernel. `link.sh`
embeds each fixture, its cases in `<fixture>/cases.json`; all but core-bool
are embedded with Rust's `core` library linked, so calls into `core` run
`core`'s own MIR.

* core-bool: UORust tests/fixtures/core (4 generic bool methods), which is
  core itself, run with no arguments.
* walk: UORust tests/fixtures/mir-path, with core linked; bodies with
  non-scalar parameters run with no arguments, so most stop at their first
  read of an argument they were not given.
* corpus: inputs/corpus/src/lib.rs, bodies written for this check, boundary-value inputs.
* accept: inputs/accept, a unit with its own tests (below).

| fixture | cases | returned | panicked | exhausted | ub | undefined | unlinked | passes | fails |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| accept | 25 | 14 | 5 | 0 | 0 | 0 | 0 | 6 | 0 |
| core-bool | 4 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| corpus | 118 | 105 | 9 | 0 | 4 | 0 | 0 | 0 | 0 |
| walk | 67 | 8 | 0 | 0 | 41 | 10 | 8 | 0 | 0 |

214 cases; 0 differ from UORust's evaluator.

## Outcomes other than returned, panicked or a passing test

* core-bool, 4: ub: a switch on a value that is not a scalar
* corpus, 2: ub: a read of an uninitialized value
* corpus, 1: ub: a dereference of an uninitialized pointer
* corpus, 1: ub: a read of a place that holds no value
* walk, 31: ub: a dereference of an uninitialized pointer
* walk, 8: undefined: a generic argument whose layout the layout table does not hold
* walk, 7: ub: a read of an uninitialized value
* walk, 2: ub: a discriminant_value without a pointer to an enum and its result type
* walk, 2: unlinked: <&[u32] as IntoIterator>::into_iter
* walk, 2: unlinked: saturating_add
* walk, 1: ub: a transmute to a pointer of uninitialized bytes
* walk, 1: undefined: UnOp::PtrMetadata of a value that is not a pointer to an array
* walk, 1: undefined: an offset of a pointer the memory model does not place
* walk, 1: unlinked: <&[u8] as IntoIterator>::into_iter
* walk, 1: unlinked: <Self as cmp::PartialOrd<Rhs>>::partial_cmp
* walk, 1: unlinked: BTreeSet::<String>::new
* walk, 1: unlinked: core::num::<impl u32>::MIN

## accept: a unit's own tests

`inputs/accept` is a crate with seven `#[test]`s (two `#[should_panic]`, one
`#[ignore]`d). `uorx-mir dump --tests` builds it as its test target, keeps the
test functions, drops the harness (descriptors, their thunks, `main`) and
writes `tests.json`; `embed` copies it to `accept/` and writes the unit's
module from it.
`UorXRust.AcceptUnit` (written by the front end) holds the unit's
`Structure` (package, lib target, modules, effects = `Census.hostCalls` of the
lowered program, tests), and `UorXRust.AcceptTheorems` (written by
`authoring/fixtures.py`) proves for each of the six tests that run

    Census.passes (Testing.runOne fuel program test) = true

that is, each test body run through core with the Rust natives (`runRust`) returns, or
raises a panic exactly when it expects one. The ignored test is left out.

Primitive integer constants (`u32::MAX`, `i64::MIN`, `BITS`) are written
by the front end as the literal MIR prints, since core's source declares
them through a macro.
