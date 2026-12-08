#!/bin/sh
# Check a member's equation scope and evaluate its equations on uor-x's evaluator guest:
#   tools/equations.sh MEMBER [STORE_DIR]   (default STORE_DIR: the workspace's store/, gitignored)
# The scope (tools/project.py --equations, which names its file and source root) is checked by LexLean (types,
# elaboration, linked IR), never kernel-verified; app/host/equations.mjs then links each of its theorems as a κ-root
# and evaluates it on the pinned guest, and fails listing every equation whose sides differ.
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
member=$1; store=${2:-$W/store}
set -- $(python3 "$W/tools/project.py" --equations-scope "$W/$member")
[ $# -gt 0 ] || { echo "$member has no equation modules" >&2; exit 1; }
python3 "$W/tools/project.py" --equations "$W/$member"
sh "$W/tools/lx.sh" "$member" --project "$1" check --all
node "$W/app/host/equations.mjs" "$member" "$1" "$2" "$store"
