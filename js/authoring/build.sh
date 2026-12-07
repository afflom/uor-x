#!/bin/sh
# Regenerate the generated modules (Js.Library and the runner's table from the
# prelude, by frontend/library.mjs) and write lexlean.toml: its entrypoints are
# every module under src/, its [limits] derived from the sources by
# tools/limits.py.
set -e
js=$(cd "$(dirname "$0")/.." && pwd)
cd "$js"
for g in constants values lower runtime driver; do python3 authoring/gen_$g.py >/dev/null; done
node frontend/library.mjs >/dev/null
cd "$js/.." && python3 tools/project.py js UorXJs uor-x-js core=core
