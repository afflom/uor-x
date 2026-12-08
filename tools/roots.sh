#!/bin/sh
# Build uor-x as κ objects: tools/roots.sh STORE_DIR [OUT_DIR] [LANGUAGE...]
#   (default OUT_DIR ${TMPDIR:-/tmp}/uor-x-roots; languages: every App.Language variant, app/host/roots.mjs)
# Takes LexLean's semantic snapshot of app/ (every member it imports included),
# and puts every definition each language's application reaches into the κ store with the language's κ-root
# (app/host/roots.mjs). OUT_DIR/catalog.json names each root by κ; app/host/convert.mjs opens the root a
# unit's language needs from the store. When the catalog has a rust root, every Rust fixture case then runs on it and
# is compared with the tally (rust/fixtures/guest.mjs), and every Rust module graph (rust/examples/) is linked by κ
# against the rust library and its tests run on it, compared with rustc's build (rust/examples/graph.mjs run).
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
STORE=$1; shift
OUT=${1:-${TMPDIR:-/tmp}/uor-x-roots}
[ $# -gt 0 ] && shift
mkdir -p "$OUT"
sh "$W/tools/lx.sh" app snapshot --all > "$OUT/app.snapshot.json"
python3 -c 'import json, sys, tomllib; print(json.dumps({p["package"]: p["path"] for p in tomllib.load(open(sys.argv[1], "rb")).get("source_package", [])}))' "$W/app/lexlean.toml" > "$OUT/packages.json"
node "$W/app/host/roots.mjs" "$STORE" "$OUT" "$OUT/app.snapshot.json" "$OUT/packages.json" "$@"
if node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).roots.rust ? 0 : 1)' "$OUT/catalog.json"; then
  node "$W/rust/fixtures/guest.mjs" "$OUT/catalog.json" "$STORE"
  node "$W/rust/examples/graph.mjs" run "$OUT/catalog.json" "$STORE"
fi
