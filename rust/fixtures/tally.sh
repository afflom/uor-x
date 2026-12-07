#!/bin/sh
# Run every fixture case by code and write outcomes.txt: per case, the outcome
# through core, and DIFFERS when UORust's MIR evaluator gives another; and
# fuel.json, the fuel each case was measured to need (tools-fixtures.py states
# the theorems with it). Uses the
# fixtures scope's build (lexlean --project fixtures.lexlean.toml build) and a
# lake project at $TALLY (default /root/tally) holding LexLeanRuntime.
set -e
here=$(cd "$(dirname "$0")" && pwd)
tally=${TALLY:-/root/tally}
export PATH=/usr/local/elan/bin:$PATH ELAN_HOME=${ELAN_HOME:-/usr/local/elan}
cd "$here/.."
lexlean --project fixtures.lexlean.toml build >/dev/null
mods=$(ls -td .lexlean-fixtures/build/*/modules | head -1)
python3 "$here/tally.py" "$mods" "$tally"
cd "$tally"
lake build $(sed -n 's/^import //p' Tally.lean) >/dev/null
lake env lean Tally.lean > "$tally/tally.log" 2>&1 || { grep error "$tally/tally.log" | head; exit 1; }
grep " | " "$tally/tally.log" > "$here/outcomes.txt"
python3 "$here/fuel.py" "$tally/tally.log" "$here/fuel.json"
cut -d'|' -f2 "$here/outcomes.txt" | sed 's/:.*//' | sort | uniq -c
grep -c DIFFERS "$here/outcomes.txt" || true
