#!/bin/sh
# Regenerate the generated modules and write the js proof scopes:
# syntax.lexlean.toml (Js.Syntax alone, which the generators read the
# constructors of from LexLean's snapshot, with core's) and lexlean.toml (every
# module under src/), both from tools/project.py. Then the generators
# (authoring/gen_*.py) and the library (frontend/library.mjs: the Js.Library
# module). A regenerated definition keeps the axiom policy it holds in the
# snapshot of lexlean.toml taken before regenerating; tools/verify.sh js sets
# the policy of one that is new or changed.
set -e
js=$(cd "$(dirname "$0")/.." && pwd)
W="$js/.."
cd "$W"
python3 -c 'import sys; sys.path.insert(0, "tools"); import project
project.write("js/syntax.lexlean.toml", "uor-x-js-syntax", "UorXJs", ["src/Js/Syntax.lex.tex"], [("core", "core")],
              build_root=".lexlean-syntax", lockfile="syntax.lexlean.lock")'
python3 tools/project.py js UorXJs uor-x-js base=base core=core
held=$(mktemp -d); trap 'rm -rf "$held"' EXIT
sh tools/lx.sh core snapshot > "$held/core-lexlean.toml.json"
sh tools/lx.sh js --project syntax.lexlean.toml snapshot > "$held/js-syntax.lexlean.toml.json"
sh tools/lx.sh js snapshot > "$held/js-lexlean.toml.json"
export JS_SNAPSHOTS="$held"
cd "$js"
for g in constants values lower runtime driver; do python3 authoring/gen_$g.py >/dev/null; done
node frontend/library.mjs >/dev/null
