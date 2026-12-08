#!/bin/sh
# Verify a proof scope with uor-x's LexLean, setting axiom policies to what Lean observes, until it passes:
#   tools/verify.sh MEMBER [SCOPE.toml]
# A member's whole verification is its kernel scope (lexlean.toml, the default) and, when it has equation modules,
# its equation scope (tools/project.py --equations-scope), evaluated on the guest (tools/equations.sh): with no SCOPE
# both run; naming the equation scope runs it alone.
# A round that LexLean refuses goes to tools/axioms.mjs: when the refusal is nothing but axiom-policy verdicts
# (LLV7005, each at its declaration's span), it gives each refused declaration the next policy to try, and the
# round goes again. LexLean reports every policy it refuses in one round. Any other failure, or a round that sets no policy, stops with
# LexLean's diagnostics.
# A member whose register is drawn from its own snapshot (MEMBER/register/audit.mjs, lanes's) has it audited and checked
# fresh once its kernel scope verifies.
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
member=$1; scope=${2:-lexlean.toml}
equations=$(python3 "$W/tools/project.py" --equations-scope "$W/$member")
if [ -n "$equations" ] && [ "$scope" = "${equations%% *}" ]; then exec sh "$W/tools/equations.sh" "$member"; fi
out=$(mktemp); tried=$(mktemp -u); trap 'rm -f "$out" "$tried"' EXIT
while :; do
  status=0; sh "$W/tools/lx.sh" "$member" --project "$scope" --diagnostic-format json verify > "$out" || status=$?
  if [ $status -eq 0 ]; then
    echo "$member $scope: verified"
    if [ -z "$2" ] && [ -f "$W/$member/register/audit.mjs" ]; then node "$W/$member/register/audit.mjs" --check; fi
    if [ -z "$2" ] && [ -n "$equations" ]; then rm -f "$out" "$tried"; exec sh "$W/tools/equations.sh" "$member"; fi
    exit 0
  fi
  node "$W/tools/axioms.mjs" "$member" "$scope" "$out" "$tried" || { cat "$out"; exit $status; }
done
