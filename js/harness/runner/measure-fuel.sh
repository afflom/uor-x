#!/bin/sh
# Measure the fuel each corpus program needs on Verdant and write
# corpus/fuel.tsv (path<TAB>fuel): the least power of two with which the
# app's run of the program, as one request with every library body sent,
# finishes (jsrun --measure, the app's driver). The corpus runners give each
# program this fuel: harness/runner/run-corpus.sh and harness/guest/run.mjs.
# JOBS defaults to the number of processors.
set -e
here=$(cd "$(dirname "$0")" && pwd)
js=$(cd "$here/../.." && pwd)
wire=$(mktemp -d)
cd "$js/corpus"
node ../frontend/wire.mjs "$wire" $(cut -f1 expected.tsv) >/dev/null
cd "$wire"
export JSRUN="$here/.lake/build/bin/jsrun"
ls *.wire | xargs -P ${JOBS:-$(nproc)} -I{} sh -c '"$JSRUN" --measure {} > {}.fuel'
cat *.fuel | sort > "$js/corpus/fuel.tsv"
rm -rf "$wire"
wc -l < "$js/corpus/fuel.tsv"
