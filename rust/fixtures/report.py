#!/usr/bin/env python3
"""report.py: write REPORT.md from outcomes.json (written by tally.mjs): the
prose below, the table of outcomes per fixture, and the outcomes other than
returned, panicked or a passing test."""
import collections, json, pathlib

here = pathlib.Path(__file__).resolve().parent

HEAD = """# Fixture identity report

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
"""

TAIL = """## accept: a unit's own tests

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
"""

# The table's columns: the kinds of outcome a case or test ends in, in this order,
# then any other kind the outcomes hold.
KINDS = ['returned', 'panicked', 'exhausted', 'ub', 'undefined', 'unlinked', 'passes', 'fails']
# Outcomes the report lists one by one are those of no kind here.
EXPECTED = {'returned', 'panicked', 'passes'}


def what(outcome):
    """An outcome as one line: its kind, then its detail."""
    return outcome['kind'] + (': ' + outcome['detail'] if 'detail' in outcome else '')


rows = json.loads((here / 'outcomes.json').read_text())
by = {}
detail = collections.Counter()
for row in rows:
    kind = row['outcome']['kind']
    by.setdefault(row['fixture'], collections.Counter())[kind] += 1
    if kind not in EXPECTED:
        detail[(row['fixture'], what(row['outcome']))] += 1
differs = sum(1 for row in rows if row.get('differs'))
kinds = KINDS + sorted({row['outcome']['kind'] for row in rows} - set(KINDS))

out = [HEAD, '| fixture | cases | ' + ' | '.join(kinds) + ' |', '| --- ' * (len(kinds) + 2) + '|']
for fx, count in by.items():
    out.append('| %s | %d | %s |' % (fx, sum(count.values()), ' | '.join(str(count[k]) for k in kinds)))
out += ['', '%d cases; %d differ from UORust\'s evaluator.' % (len(rows), differs), '',
        '## Outcomes other than returned, panicked or a passing test', '']
out += ['* %s, %d: %s' % (fx, n, text)
        for (fx, text), n in sorted(detail.items(), key=lambda item: (item[0][0], -item[1], item[0][1]))]
out += ['', TAIL]
(here / 'REPORT.md').write_text('\n'.join(out))
print(len(rows), 'cases,', differs, 'differ')
