#!/bin/sh
# tools/scratch-settle.sh MEMBER: build MEMBER in the scratch copy, set every axiom policy of
# facets and app from Lean (tools/axioms-all.py), then verify (tools/scratch-verify-loop.sh).
set -e
cd "$(dirname "$0")/.."
S=${SCRATCH:-${TMPDIR:-/tmp}/uor-x-scratch}
for p in facets app; do python3 tools/lexsrc.py $p >/dev/null; done
sh tools/scratch-check.sh "$1" build | tail -1
(ulimit -v "$(sh tools/memory.sh)"; python3 tools/axioms-all.py "$S/$1" "${OLEANS:-${TMPDIR:-/tmp}/uor-x-oleans}" app facets | while IFS= read -r line; do case "$line" in "lean "*) ;; *) echo "$line" ;; esac; done)
for p in facets app; do python3 tools/lexsrc.py $p >/dev/null; done
sh tools/scratch-verify-loop.sh "$1"
