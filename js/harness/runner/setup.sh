#!/bin/sh
# Build the corpus runner: copy the Lean that `lexlean build` generates for
# the js package (with core) into this Lake project and compile it. LexLean
# runs through tools/lx.sh: the LexLean prism-code pins (tools/lexlean.sh), and
# the Lean toolchain it names, which lean-toolchain here repeats.
set -e
here=$(cd "$(dirname "$0")" && pwd)
js=$(cd "$here/../.." && pwd)
sh "$js/../tools/lx.sh" js build >/dev/null
d=$(ls -td "$js"/.lexlean/build/*/ | head -1)
rm -rf "$here/UorXCore" "$here/UorXJs"
cp -r "$d/modules/UorXCore" "$d/modules/UorXJs" "$here/"
cd "$here" && lake build
