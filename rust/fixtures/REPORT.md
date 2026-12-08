# Fixture identity report

Each case runs one MIR body twice: lowered to core and run by
`UorXCore.Eval` through Rust's first-order natives (`Natives::evaluate`, via
`runRust`), and by UORust's own evaluator (`Mir::evaluate`), both with the
fuel the case was measured to need (`fuel.json`). `tally.mjs` runs every case
on uor-x's evaluator guest and writes `outcomes.json`, marking any case whose
outcomes differ; `lexlean --project fixtures.lexlean.toml verify` proves the
same equalities (the `<Mod>Theorems` modules) in Lean's kernel. `link.sh`
embeds each fixture, its cases in `<fixture>/cases.json`: a case is a run of
one of the crate's own bodies. All but core-bool are embedded with Rust's
`core` and `alloc` libraries linked, so calls into them run their own MIR, each
library body lowered when a run first calls it.

* core-bool: UORust tests/fixtures/core (generic bool methods), which is
  core itself, run with no arguments.
* walk: UORust tests/fixtures/mir-path, with core and alloc linked. It is a
  lifting fixture: nothing in the crate calls its bodies with values, so a
  body with a non-scalar parameter is not run with arguments and stops at its
  first read of one (the ub rows). What running them needs is open work; see
  ../README.md, "Open work".
* corpus: inputs/corpus/src/lib.rs, bodies written for this check, boundary-value inputs.
* accept: inputs/accept, a unit with its own tests (below).

| fixture | cases | returned | panicked | exhausted | ub | undefined | unlinked | passes | fails |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| accept | 25 | 14 | 5 | 0 | 0 | 0 | 0 | 6 | 0 |
| core-bool | 4 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| corpus | 113 | 102 | 9 | 0 | 2 | 0 | 0 | 0 | 0 |
| walk | 25 | 8 | 0 | 0 | 17 | 0 | 0 | 0 | 0 |

167 cases; 0 differ from UORust's evaluator.

## Outcomes other than returned, panicked or a passing test

* core-bool, 4: ub: a switch on a value that is not a scalar
* corpus, 1: ub: a dereference of an uninitialized pointer
* corpus, 1: ub: a read of a place that holds no value
* walk, 15: ub: a dereference of an uninitialized pointer
* walk, 2: ub: a read of an uninitialized value

## accept: a unit's own tests

`inputs/accept` is a crate with its own `#[test]`s (some `#[should_panic]`, one
`#[ignore]`d). `uorx-mir dump --tests` builds it as its test target, keeps the
test functions, drops the harness (descriptors, their thunks, `main`) and
writes `tests.json`; `embed` copies it to `accept/` and writes the unit's
module from it.
`UorXRust.AcceptUnit` (written by the front end) holds the unit's
`Structure` (package, lib target, modules, effects = `Census.hostCalls` of the
lowered program, tests), and `UorXRust.AcceptTheorems` (written by
`authoring/fixtures.py`) proves for each test that runs

    Census.passes (Testing.runOne fuel program test) = true

that is, each test body run through core with the Rust natives (`runRust`) returns, or
raises a panic exactly when it expects one. The ignored test is left out.

Primitive integer constants (`u32::MAX`, `i64::MIN`, `BITS`) are written
by the front end as the literal MIR prints, since core's source declares
them through a macro.
