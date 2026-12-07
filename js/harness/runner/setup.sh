#!/bin/sh
# Build the corpus runner: copy the Lean that `lexlean build` generates for
# the js package (with core) into this Lake project and compile it. LexLean
# runs through tools/lx.sh, which keeps the [limits] table derived from what
# it reads. Needs lexlean 0.4.0 and Lean 4.32.1 on PATH.
set -e
here=$(cd "$(dirname "$0")" && pwd)
js=$(cd "$here/../.." && pwd)
export LEXLEAN=${LEXLEAN:-$(command -v lexlean)}
sh "$js/../tools/lx.sh" js build >/dev/null
d=$(ls -td "$js"/.lexlean/build/*/ | head -1)
rm -rf "$here/UorXCore" "$here/UorXJs"
cp -r "$d/modules/UorXCore" "$d/modules/UorXJs" "$here/"
cd "$here" && lake build
