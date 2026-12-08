#!/usr/bin/env bash
# Write the fixtures the rust package proves: each crate's bodies embedded with
# Rust's core and alloc libraries linked (uorx-mir embed --link core=<dumps>
# --link alloc=<dumps>), so calls into them (abs_diff, wrapping ops, integer
# constants, intrinsics, BTreeSet::new) are bodies of the program instead of
# unlinked names. The modules go to ../src (<Crate>Mir/, RustLibrary/,
# <Fixture>Identity, <Fixture>Unit), the JSON to <fixture>/. core's and alloc's
# MIR are dumped from rust-src with the pinned toolchain (about 35 s), into a
# temporary directory.
#
#   ./link.sh            # every fixture of inputs/, then every module graph of ../examples/
# A fixture is a directory of inputs/: a crate (src/, mir/, perhaps Cargo.toml), embedded beside rust-src's core,
# alloc and std with core and alloc linked; or library/ and mir/, a crate of Rust's own library (library/<crate>/) embedded on
# its own, as it is the library. A module graph is a cargo workspace of ../examples/ (../examples/graph.mjs).
# Needs rustup's toolchain that ../frontend/rust-toolchain.toml pins, with rust-src.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
frontend="$here/../frontend"
src=$(cd "$here/../src" && pwd)
port="$frontend/target/release/uorx-mir"
(cd "$frontend" && cargo build --release -q)
toolchain=$("$port" toolchain)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rs=$(rustc "+$toolchain" --print sysroot)/lib/rustlib/src/rust/library
# core and alloc, each built from their own workspace (a copy: cargo writes beside it).
cp -r "$rs" "$work/library"
linked=(core alloc)
link=()
for k in "${linked[@]}"; do
  (cd "$work/library" && "$port" dump "$k" "$work/$k-mir")
  link+=(--link "$k=$work/$k-mir")
done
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
  "$port" embed "$name" "$lib" "$in/mir" "$here/$name" --src "$src" "${link[@]}"
}
for in in "$here"/inputs/*/; do
  in=${in%/} name=$(basename "$in")
  if [ -d "$in/library" ]; then
    for crate in "$in"/library/*/; do
      "$port" embed "$(basename "$crate")" "$in/library" "$in/mir" "$here/$name" --src "$src"
    done
  else
    embed "$name" "$in"
  fi
done
# Each module graph, a cargo workspace of several crates under ../examples/: every crate its own body modules
# (<Crate>Mir/), and the library bodies they reach, with core's dump above (../examples/graph.mjs embed).
for ws in "$here"/../examples/*/; do
  if [ -f "$ws/Cargo.toml" ]; then node "$here/../examples/graph.mjs" embed "$ws" "$work/core-mir"; fi
done
