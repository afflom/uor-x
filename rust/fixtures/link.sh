#!/usr/bin/env bash
# Write the fixtures the rust package proves: each crate's bodies embedded with
# Rust's core library linked (uorx-mir embed --link core=<dumps>), so calls into
# core (abs_diff, wrapping ops, integer constants, intrinsics) are bodies of the
# program instead of unlinked names. The modules go to ../src (<Crate>Mir/,
# RustLibrary/, <Fixture>Identity, <Fixture>Unit), the JSON to <fixture>/. core's MIR is dumped from rust-src with
# the pinned toolchain (about 30 s, 28k bodies), into a temporary directory.
#
#   ./link.sh            # walk, corpus, accept, core-bool
# Needs rustup's 1.97.1 toolchain with rust-src.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
frontend="$here/../frontend"
src=$(cd "$here/../src" && pwd)
port="$frontend/target/release/uorx-mir"
(cd "$frontend" && cargo +1.97.1 build --release -q)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rs=$(rustc +1.97.1 --print sysroot)/lib/rustlib/src/rust/library
# core, built from its own workspace (a copy: cargo writes beside it).
cp -r "$rs" "$work/library"
(cd "$work/library" && "$port" dump core "$work/core-mir")
# Every library body module is written again by the fixtures that reach it.
rm -rf "$src/RustLibrary"
# Each crate beside core, alloc and std, as rust-src lays them out.
lib="$work/lib/library"
mkdir -p "$lib"
for k in core alloc std; do ln -s "$rs/$k" "$lib/$k"; done
embed() { # name, input dir, extra dump flags
  local name=$1 in=$2
  rm -rf "$lib/$name"; mkdir -p "$lib/$name"
  cp -r "$in/src" "$lib/$name/src"
  [ -f "$in/Cargo.toml" ] && cp "$in/Cargo.toml" "$lib/$name/"
  "$port" embed "$name" "$lib" "$in/mir" "$here/$name" --src "$src" --link core="$work/core-mir"
}
embed walk "$here/inputs/walk"
embed corpus "$here/inputs/corpus"
embed accept "$here/inputs/accept"
# core-bool: UORust's core fixture, embedded on its own (it is core).
"$port" embed core "$here/inputs/core-bool/library" "$here/inputs/core-bool/mir" "$here/core-bool" --src "$src"
