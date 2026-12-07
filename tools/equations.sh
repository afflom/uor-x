#!/bin/sh
# Check a member's equation scope and evaluate its equations on uor-x's evaluator guest:
#   tools/equations.sh MEMBER [STORE_DIR]   (default STORE_DIR: the workspace's store/, gitignored)
# MEMBER/equations.lexlean.toml (tools/project.py --equations) is checked by LexLean (types, elaboration, linked IR),
# never kernel-verified; app/host/equations.mjs then links each of its theorems as a κ-root and evaluates it on the
# pinned guest, and fails listing every equation whose sides differ.
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
member=$1; store=${2:-$W/store}
python3 "$W/tools/project.py" --equations "$W/$member"
sh "$W/tools/lx.sh" "$member" --project equations.lexlean.toml check --all
node "$W/app/host/equations.mjs" "$member" "$store"
