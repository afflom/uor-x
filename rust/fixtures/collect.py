#!/usr/bin/env python3
"""collect.py RUN: read the fixtures runner's lines (runner/RustRun.lean, one
JSON object per case or unit test) from the file RUN and write, beside this
script, outcomes.json (the lines, in the runner's order) and fuel.json (the fuel
each case was measured to need, {fixture: {case: fuel}}, which
authoring/fixtures.py states the theorems with); print how many cases end in
each kind of outcome, and how many differ."""
import collections, json, pathlib, sys

here = pathlib.Path(__file__).resolve().parent
rows = [json.loads(line) for line in pathlib.Path(sys.argv[1]).read_text().splitlines()]
fuel = {}
for row in rows:
    fuel.setdefault(row['fixture'], {})[row['case']] = row['fuel']
(here / 'outcomes.json').write_text(json.dumps(rows, indent=1) + '\n')
(here / 'fuel.json').write_text(json.dumps(fuel, indent=1, sort_keys=True))
kinds = collections.Counter(row['outcome']['kind'] for row in rows)
for kind, n in sorted(kinds.items()):
    print(n, kind)
print(sum(1 for row in rows if row.get('differs')), 'differ')
