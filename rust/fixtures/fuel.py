#!/usr/bin/env python3
"""fuel.py LOG OUT: collect tally's measured fuel lines ("fuel FIXTURE CASE N")
into OUT as {fixture: {case: fuel}}."""
import json, sys
fuel = {}
for line in open(sys.argv[1]):
    if line.startswith('fuel '):
        _, fx, case, n = line.split()
        fuel.setdefault(fx, {})[case] = int(n)
json.dump(fuel, open(sys.argv[2], 'w'), indent=1, sort_keys=True)
