#!/bin/sh
# The patched boa_engine this package builds with (Cargo.toml's [patch.crates-io]): crates.io's boa_engine 0.22.0,
# checked against its registry checksum, with boa_engine.patch applied, written to ./boa_engine (not committed).
#
# The patch gives Boa what a front end other than its parser needs, and is offered upstream as it stands:
#   Script::from_ast and Module::from_ast: ParseScript and ParseModule from a built boa_ast tree (Boa's scope
#   analysis and optimizer, as Script::parse and Module::parse run them after the parser);
#   Context::next_parser_identifier made public: the per-tree number a tagged template's site identifier carries.
#   CodeBlock::instruction_plan, handler_plan and functions: a code block's instructions, exception handlers and
#   nested code blocks, read-only, for a compiler of the bytecode to other code (docs/js-lowering.md step 3).
#   vm::threaded: Context::run's hook for threaded code (code blocks compiled ahead of time, keyed by bytecode, each
#   instruction its opcode's handler, vm::threaded::handlers::<Opcode>), the interpreter running what has none
#   (code eval, Function or JSON.parse makes at run time).
#   Cargo.toml: the library alone, not also a cdylib (whose output name has no hash, so a build script's build of
#   Boa beside the code's would collide; js/lower/threaded has both). Not for upstream.
#
# Run before cargo builds the package (tests/corpus.rs's harness and rust/intake/tests/packages.rs run it); it does
# nothing when ./boa_engine already holds this patch.
set -e
VERSION=0.22.0
# the registry's checksum of boa_engine-$VERSION.crate (Cargo.lock's `checksum`)
SHA256=5d6aaf7fdc4299df68adb67e1a5440a51d34630a1f5271b9698fd74bc97b60d9
here=$(cd "$(dirname "$0")" && pwd)
out="$here/boa_engine"
patch_file="$here/boa_engine.patch"
[ -f "$out/boa_engine.patch" ] && cmp -s "$out/boa_engine.patch" "$patch_file" && exit 0

cache="${CARGO_HOME:-$HOME/.cargo}/registry/cache"
crate=$(ls "$cache"/*/"boa_engine-$VERSION.crate" 2>/dev/null | head -n 1 || true)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [ -z "$crate" ]; then
  crate="$work/boa_engine-$VERSION.crate"
  curl --fail --silent --show-error --location -o "$crate" "https://static.crates.io/crates/boa_engine/$VERSION/download"
fi
echo "$SHA256  $crate" | sha256sum --check --quiet

mkdir "$work/crate"
tar xzf "$crate" -C "$work/crate" --strip-components=1
# the patch is a diff of two trees, a/ (the crate) and b/ (patched)
(cd "$work/crate" && patch --quiet -p2 < "$patch_file")
cp "$patch_file" "$work/crate/boa_engine.patch"
rm -rf "$out"
mv "$work/crate" "$out"
