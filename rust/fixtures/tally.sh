#!/bin/sh
# Run every fixture case and unit test by code, and write outcomes.json: per
# case, the outcome through core, and each evaluator that gives another (UORust's
# MIR evaluator; core run with library bodies loaded on demand); and fuel.json,
# the fuel each case was measured to need (authoring/fixtures.py states the
# theorems with it). The runner (runner/RustRun.lean) is a Lake project over the
# fixtures scope's build, which runner/setup.sh makes; collect.py writes both
# files and prints the summary.
set -e
here=$(cd "$(dirname "$0")" && pwd)
export PATH=/usr/local/elan/bin:$PATH ELAN_HOME=${ELAN_HOME:-/usr/local/elan}
sh "$here/runner/setup.sh" >/dev/null
run=$(mktemp)
trap 'rm -f "$run"' EXIT
"$here/runner/.lake/build/bin/rustrun" > "$run"
python3 "$here/collect.py" "$run"
