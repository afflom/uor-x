#!/bin/sh
# Build uor-x as κ objects: tools/roots.sh STORE_DIR [OUT_DIR] [LANGUAGE...]
#   (default OUT_DIR ${TMPDIR:-/tmp}/uor-x-roots; languages core rust javascript)
# Writes facets' and app's src/, takes LexLean's semantic snapshot of app/ (every member it imports included),
# and puts every definition each language's application reaches into the κ store with the language's κ-root
# (app/host/roots.mjs). OUT_DIR/catalog.json names each root by κ; app/host/convert.mjs opens the root a
# unit's language needs from the store. With rust, every Rust fixture case then runs on the rust root and
# is compared with the tally (rust/fixtures/guest.mjs).
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
STORE=$1; shift
OUT=${1:-${TMPDIR:-/tmp}/uor-x-roots}
[ $# -gt 0 ] && shift
[ $# -eq 0 ] && set -- core rust javascript
for p in facets app; do python3 "$W/tools/lexsrc.py" "$W/$p" >/dev/null; done
mkdir -p "$OUT"
sh "$W/tools/lx.sh" app snapshot --all > "$OUT/app.snapshot.json"
python3 -c 'import json, sys, tomllib; print(json.dumps({p["package"]: p["path"] for p in tomllib.load(open(sys.argv[1], "rb")).get("source_package", [])}))' "$W/app/lexlean.toml" > "$OUT/packages.json"
node "$W/app/host/roots.mjs" "$STORE" "$OUT" "$OUT/app.snapshot.json" "$OUT/packages.json" "$@"
case " $* " in *" rust "*) node "$W/rust/fixtures/guest.mjs" "$OUT/catalog.json" "$STORE" ;; esac
