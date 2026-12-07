#!/bin/sh
# Run every corpus program through the model and compare with node's
# outcomes (corpus/expected.tsv). Writes corpus/model.tsv. A run is bounded
# by its fuel alone: FUEL defaults to the most a Verdant request can carry
# (Js.Constants::requestFuelLimit), and JOBS to the number of processors.
set -e
here=$(cd "$(dirname "$0")" && pwd)
js=$(cd "$here/../.." && pwd)
wire=$(mktemp -d)
cd "$js/corpus"
node ../frontend/wire.mjs "$wire" $(cut -f1 expected.tsv) >/dev/null
cd "$wire"
limit=$(cd "$js/authoring" && python3 -c 'from gen_constants import VALUE; print(VALUE["requestFuelLimit"])')
export JSRUN="$here/.lake/build/bin/jsrun" FUEL=${FUEL:-$limit}
ls *.wire | xargs -P ${JOBS:-$(nproc)} -I{} sh -c '
  r=$("$JSRUN" $FUEL {} 2>/dev/null) || true
  if [ -z "$r" ]; then printf "%s\tno outcome\n" "$(head -1 {})" > {}.out; else printf "%s\n" "$r" > {}.out; fi'
cat *.out > "$js/corpus/model.tsv"
rm -rf "$wire"
# the second reference: node on the ES5 text the model consumes
(cd "$js/corpus" && node ../harness/node-es5.mjs $(cut -f1 expected.tsv) > node-es5.tsv)
python3 "$here/compare.py" "$js/corpus/expected.tsv" "$js/corpus/model.tsv" "$js/corpus/differences.tsv" "$js/corpus/node-es5.tsv"
