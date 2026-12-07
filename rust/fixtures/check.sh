#!/usr/bin/env bash
# Check the port (uorx-mir) against UORust: embed core-bool and walk unlinked
# with both and compare each body
# module with UORust's own `uorust embed` output, after the module rename
# (`Mir::` -> `UorXRust.Mir::`, `\importmodule{Mir}` -> `\importmodule{UorXRust.Mir}`,
# `\importmodule{Prelude}` -> `\importmodule{UorXRust.Prelude}`).
#
#   UORUST=/root/src/UORust/target/release/uorust ./check.sh
#
# Needs rustup's 1.97.1 toolchain with rust-src (walk's library is rust-src's
# core, alloc and std beside the crate). Set REDUMP=1 to dump walk's MIR again.
set -euo pipefail
# The fixtures themselves, with core linked, are written by link.sh.
here=$(cd "$(dirname "$0")" && pwd)
frontend="$here/../frontend"
uorust=${UORUST:-/root/src/UORust/target/release/uorust}
port="$frontend/target/release/uorx-mir"
(cd "$frontend" && cargo +1.97.1 build --release -q)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rename() {
  sed 's/Mir::/UorXRust.Mir::/g; s/\\importmodule{Mir}/\\importmodule{UorXRust.Mir}/; s/\\importmodule{Prelude}/\\importmodule{UorXRust.Prelude}/' "$1"
}
compare() { # name, port out, original out
  local status=0 n=0
  for f in $(cd "$2" && find . -name '*.lex.tex' | sort); do
    n=$((n + 1))
    if rename "$3/src/$f" | cmp -s - "$2/$f"; then echo "  same: $f"; else echo "  DIFFERS: $f"; status=1; fi
  done
  if [ "$(cd "$3/src" && find . -path './*Mir/*.lex.tex' | wc -l)" != "$n" ]; then echo "  DIFFERS: module count"; status=1; fi
  if cmp -s "$2/census.toml" "$3/census.toml"; then echo "  same: census.toml"; else echo "  DIFFERS: census.toml"; status=1; fi
  [ $status = 0 ] && echo "$1: byte-identical after the rename" || echo "$1: DIFFERENT"
  return $status
}
status=0

# core-bool: UORust's tests/fixtures/core with the target its dumps were built for.
in="$here/inputs/core-bool"
"$port" embed core "$in/library" "$in/mir" "$work/port-core-bool"
"$uorust" embed --crate core --library "$in/library" --mir "$in/mir" --out "$work/core-bool"
compare core-bool "$work/port-core-bool" "$work/core-bool" || status=1

# walk: UORust's tests/fixtures/mir-path, dumped with rustc 1.97.1.
in="$here/inputs/walk"
rs=$(rustc +1.97.1 --print sysroot)/lib/rustlib/src/rust/library
mkdir -p "$work/walk-lib/library"
for k in core alloc std; do ln -s "$rs/$k" "$work/walk-lib/library/$k"; done
cp -r "$in/src" "$work/walk-lib/library/walk"
if [ "${REDUMP:-0}" = 1 ]; then "$port" dump "$work/walk-lib/library/walk" "$in/mir"; fi
"$port" embed walk "$work/walk-lib/library" "$in/mir" "$work/port-walk"
"$uorust" embed --crate walk --library "$work/walk-lib/library" --mir "$in/mir" --out "$work/walk"
compare walk "$work/port-walk" "$work/walk" || status=1

exit $status
