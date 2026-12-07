#!/bin/sh
# Build uor-x as κ objects: tools/roots.sh STORE_DIR [OUT_DIR] [LANGUAGE...]
#   (default OUT_DIR ${TMPDIR:-/tmp}/uor-x-roots; languages core rust javascript)
# Writes facets' and app's src/, assembles each language's closure as one LexLean project (tools/closure.py),
# has prism-code lock it, and puts every definition it reaches into the κ store with the language's κ-root
# (app/host/roots.mjs). OUT_DIR/catalog.json names each root by κ; app/host/convert.mjs opens the root a
# unit's language needs from the store. With rust, every Rust fixture case then runs on the rust root and
# is compared with the tally (rust/fixtures/guest.mjs).
# PRISM_CODE names the prism-code CLI (default: npx prism-code@0.11.14, the version app/host pins).
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
STORE=$1; shift
OUT=${1:-${TMPDIR:-/tmp}/uor-x-roots}
[ $# -gt 0 ] && shift
[ $# -eq 0 ] && set -- core rust javascript
PC=${PRISM_CODE:-npx prism-code@0.11.14}
for p in facets app; do python3 "$W/tools/lexsrc.py" "$W/$p" >/dev/null; done
for language in "$@"; do
  rm -rf "$OUT/$language/app/src"
  python3 "$W/tools/closure.py" "$OUT/$language" "$language"
  (cd "$OUT/$language" && $PC lock >/dev/null)
done
node "$W/app/host/roots.mjs" "$STORE" "$OUT" "$@"
case " $* " in *" rust "*) node "$W/rust/fixtures/guest.mjs" "$OUT/catalog.json" "$STORE" ;; esac
