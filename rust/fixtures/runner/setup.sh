#!/bin/sh
# Build the fixtures runner: copy the Lean that `lexlean build` generates for
# the fixtures proof scope (rust/fixtures.lexlean.toml) into this Lake project,
# with the LexLean runtime library it imports, and compile it. LexLean runs
# through tools/lx.sh: the LexLean prism-code pins (tools/lexlean.sh), and the
# Lean toolchain it names, which lean-toolchain here repeats.
set -e
here=$(cd "$(dirname "$0")" && pwd)
rust=$(cd "$here/../.." && pwd)
tools=$(cd "$rust/../tools" && pwd)
# The directory a build wrote, from LexLean's JSON command result.
built() { python3 -c 'import json, sys; print(json.load(sys.stdin)["artifacts"][0])'; }
build=$(sh "$tools/lx.sh" rust --project fixtures.lexlean.toml --diagnostic-format json build | built)
# The runtime library ships with LexLean's source, beside the binary
# tools/lexlean.sh builds; it is a LexLean project of its own, built in a copy.
lexlean=$(sh "$tools/lexlean.sh")
library="$(dirname "$(dirname "$lexlean")")/src/language/runtime-1.2/library"
[ -f "$library/lexlean.toml" ] || { echo "setup.sh: no LexLean runtime library at $library" >&2; exit 1; }
runtime=$(mktemp -d)
trap 'rm -rf "$runtime"' EXIT
cp -r "$library/." "$runtime/"
"$lexlean" --project "$runtime/lexlean.toml" lock >/dev/null
runtimeBuild=$(cd "$runtime" && "$lexlean" --diagnostic-format json build | built)
rm -rf "$here/LexLeanRuntime" "$here/UorXCore" "$here/UorXRust"
cp -r "$runtime/$runtimeBuild/modules/LexLeanRuntime" "$here/"
cp -r "$rust/$build/modules/UorXCore" "$rust/$build/modules/UorXRust" "$here/"
cd "$here" && lake build
