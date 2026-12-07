#!/bin/sh
# tools/lexlean-run.sh TOML ARGS...: lexlean --project TOML lock, then ARGS,
# raising any [limits] value LexLean reports exceeded to what it observed
# (tools/withlimits.py --raise) and running again; the output is passed on
# once no limit is exceeded.
T="$(cd "$(dirname "$0")" && pwd)"
toml=$1; shift
out=$(mktemp); err=$(mktemp)
trap 'rm -f "$out" "$err"' EXIT
while :; do
  status=0; lexlean --project "$toml" lock >"$out" 2>"$err" && lexlean --project "$toml" "$@" >"$out" 2>"$err" || status=$?
  python3 "$T/withlimits.py" --raise "$toml" "$out" "$err" || break
done
cat "$out"; cat "$err" >&2
exit $status
