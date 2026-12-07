#!/bin/sh
# Verify a proof scope with uor-x's LexLean, setting axiom policies to what Lean observes, until it passes:
#   tools/verify.sh MEMBER [SCOPE.toml]
# Each round writes the member's src/ from its authoring sources (tools/lexsrc.py, where it has them), verifies,
# and hands LexLean's LLV7005 verdicts to tools/axioms.py. LexLean reports every violation of a module in one
# round. A round with nothing but axiom verdicts goes again; any other failure, or a round that sets no policy,
# stops with LexLean's diagnostics.
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
member=$1; scope=${2:-lexlean.toml}
out=$(mktemp); trap 'rm -f "$out"' EXIT
while :; do
  [ -d "$W/$member/authoring" ] && python3 "$W/tools/lexsrc.py" "$W/$member" >/dev/null
  status=0; sh "$W/tools/lx.sh" "$member" --project "$scope" --diagnostic-format json verify > "$out" || status=$?
  [ $status -eq 0 ] && { echo "$member $scope: verified"; exit 0; }
  if python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); sys.exit(0 if d["diagnostics"] and all(x["code"] == "LLV7005" for x in d["diagnostics"]) else 1)' "$out"; then
    python3 "$W/tools/axioms.py" "$W/$member" "$out" || exit 1
  else
    cat "$out"; exit $status
  fi
done
