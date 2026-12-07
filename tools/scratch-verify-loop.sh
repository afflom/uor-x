#!/bin/sh
# tools/scratch-verify-loop.sh MEMBER: verify MEMBER in a scratch copy (see scratch-check.sh), applying
# observed axiom policies to the workspace's own sources, until it passes. A round that leaves the
# diagnostics as they were ends the loop: nothing more to apply.
cd "$(dirname "$0")/.."
m=$1; dir=${TMPDIR:-/tmp}/uor-x-verify; mkdir -p "$dir"; out=$dir/$m.json; last=$dir/$m.last
: > "$last"
while :; do
  (ulimit -v "$(sh tools/memory.sh)"; sh tools/scratch-check.sh $m --diagnostic-format json verify > $out 2>$dir/$m.err)
  python3 tools/summary.py $out || { cat $dir/$m.err; exit 1; }
  python3 -c "import json,sys;sys.exit(0 if json.load(open('$out'))['success'] else 1)" && exit 0
  python3 -c "import json,sys;d=json.load(open('$out'));sys.exit(0 if all(x['code']=='LLV7005' for x in d['diagnostics']) else 1)" || exit 1
  python3 -c "import json;print(json.dumps(json.load(open('$out'))['diagnostics'],sort_keys=True))" > $out.now
  cmp -s $out.now "$last" && exit 1
  mv $out.now "$last"
  python3 tools/axioms.py $m $out
  for p in facets app; do python3 tools/lexsrc.py $p >/dev/null; done
done
