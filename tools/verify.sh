#!/bin/sh
# Verify a proof scope with uor-x's LexLean, setting axiom policies to what Lean observes, until it passes:
#   tools/verify.sh MEMBER [SCOPE.toml]
# A member's whole verification is its kernel scope (lexlean.toml, the default) and, when it has MEMBER/equations,
# its equation scope, evaluated on the guest (tools/equations.sh): with no SCOPE both run. SCOPE equations.lexlean.toml
# runs the equation scope alone.
# A round that LexLean refuses with nothing but axiom-policy verdicts (LLV7005, each at its declaration's span) hands
# them to tools/axioms.mjs, which gives each refused declaration the next policy to try, and goes again. LexLean
# reports every policy it refuses in one round. Any other failure, or a round that sets no policy, stops with
# LexLean's diagnostics.
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
member=$1; scope=${2:-lexlean.toml}
if [ "$scope" = equations.lexlean.toml ]; then exec sh "$W/tools/equations.sh" "$member"; fi
out=$(mktemp); tried=$(mktemp -u); trap 'rm -f "$out" "$tried"' EXIT
while :; do
  status=0; sh "$W/tools/lx.sh" "$member" --project "$scope" --diagnostic-format json verify > "$out" || status=$?
  if [ $status -eq 0 ]; then
    echo "$member $scope: verified"
    if [ -z "$2" ] && [ -d "$W/$member/equations" ]; then rm -f "$out" "$tried"; exec sh "$W/tools/equations.sh" "$member"; fi
    exit 0
  fi
  if node -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).diagnostics; process.exit(d.length && d.every((x) => x.code === "LLV7005") ? 0 : 1)' "$out"; then
    node "$W/tools/axioms.mjs" "$member" "$scope" "$out" "$tried" || exit 1
  else
    cat "$out"; exit $status
  fi
done
