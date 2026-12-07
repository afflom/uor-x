#!/bin/sh
# Record the axioms Lean observes for each generated definition of the
# Values, Lower, Runtime and Driver modules into authoring/axioms.json (the exact
# axiom policies `lexlean verify` checks), then regenerate those modules.
set -e
here=$(cd "$(dirname "$0")" && pwd)
js=$(cd "$here/../.." && pwd)
cd "$here" && lake env lean AxiomDump.lean
cd "$js" && python3 - "$here/axioms.txt" <<'PY'
import json, sys
ax = {}
for line in open(sys.argv[1]):
    name, axioms = line.rstrip("\n").split("\t")
    parts = name.split(".")
    if len(parts) == 4 and parts[2] in ("Constants", "Values", "Lower", "Runtime", "Driver", "Library"):
        ax[parts[3]] = sorted(axioms.split(","))
json.dump(dict(sorted(ax.items())), open("authoring/axioms.json", "w"), indent=1)
print(len(ax), "definitions with axioms")
PY
rm -f "$here/axioms.txt"
sh "$js/authoring/build.sh"
