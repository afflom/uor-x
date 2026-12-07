#!/bin/sh
# Verify a proof scope with uor-x's LexLean, setting axiom policies to what Lean observes, until it passes:
#   tools/verify.sh MEMBER [SCOPE.toml]
# A member's whole verification is its kernel scope (lexlean.toml, the default) and, when it has MEMBER/equations,
# its equation scope, evaluated on the guest (tools/equations.sh): with no SCOPE both run. SCOPE equations.lexlean.toml
# runs the equation scope alone.
# Each round verifies and hands LexLean's LLV7005 verdicts to tools/axioms.py. LexLean reports every violation of a module in one
# round. A round with nothing but axiom verdicts goes again; any other failure, or a round that sets no policy,
# stops with LexLean's diagnostics.
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
member=$1; scope=${2:-lexlean.toml}
if [ "$scope" = equations.lexlean.toml ]; then exec sh "$W/tools/equations.sh" "$member"; fi
out=$(mktemp); trap 'rm -f "$out"' EXIT
while :; do
  status=0; sh "$W/tools/lx.sh" "$member" --project "$scope" --diagnostic-format json verify > "$out" || status=$?
  if [ $status -eq 0 ]; then
    echo "$member $scope: verified"
    if [ -z "$2" ] && [ -d "$W/$member/equations" ]; then rm -f "$out"; exec sh "$W/tools/equations.sh" "$member"; fi
    exit 0
  fi
  if python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); sys.exit(0 if d["diagnostics"] and all(x["code"] == "LLV7005" for x in d["diagnostics"]) else 1)' "$out"; then
    python3 "$W/tools/axioms.py" "$W/$member" "$out" || exit 1
  else
    cat "$out"; exit $status
  fi
done
