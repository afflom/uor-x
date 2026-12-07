#!/bin/sh
# The LexLean uor-x runs: tools/lexlean.sh prints the path of its native executable, building it once.
# It is the commit prism-code (app/host/package.json) runs as WebAssembly (`LEXLEAN_WASM.commit`), so the
# workspace and prism-code read every model with one LexLean and one Lean. The Lean toolchain is the one that
# commit names in its own lean-toolchain; elan installs it. LEXLEAN names a binary to use instead.
set -e
[ -n "$LEXLEAN" ] && { echo "$LEXLEAN"; exit 0; }
H="$(cd "$(dirname "$0")/../app/host" && pwd)"
[ -d "$H/node_modules/prism-code" ] || (cd "$H" && npm install --no-audit --no-fund >&2)
commit=$(cd "$H" && node --input-type=module -e 'const { journey } = await import("./prism.mjs"); console.log((await journey("lexlean-wasm.mjs")).LEXLEAN_WASM.commit)')
home=${LEXLEAN_HOME:-${XDG_CACHE_HOME:-$HOME/.cache}/uor-x/lexlean-$commit}
if [ ! -x "$home/bin/lexlean" ]; then
  src="$home/src"
  [ -d "$src/.git" ] || git clone --quiet --filter=blob:none https://github.com/UOR-Foundation/lexlean "$src" >&2
  git -C "$src" -c advice.detachedHead=false checkout --quiet "$commit" >&2
  (cd "$src" && cargo build --locked --release -p lexlean --bin lexlean >&2)
  toolchain=$(cat "$src/lean-toolchain")
  elan toolchain list | grep -qF "$toolchain" || elan toolchain install "$toolchain" >&2
  mkdir -p "$home/bin" && cp "$src/target/release/lexlean" "$home/bin/lexlean"
fi
echo "$home/bin/lexlean"
