#!/bin/sh
# Prove a member with prism-code, the one toolchain (LexLean as WebAssembly, Lean v4.32.2's kernel):
#   tools/prove.sh MEMBER [SCOPE.toml] [OUT_DIR]
# prism-code's LexLean reads one project and no workspace, so tools/closure.py assembles the member's scope
# (every module its lexlean.toml, or SCOPE.toml, names, with what they import, theorems kept) as one
# project, with [limits] derived from it (tools/limits.py, raised to what LexLean observes); prism-code
# locks it and checks it, proving every theorem with Lean's kernel. The JSON report is
# OUT_DIR/check.json. PRISM_CODE names the prism-code CLI (default: npx prism-code@0.11.14).
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
MEMBER=$1; SCOPE=${2:-lexlean.toml}
OUT=${3:-${TMPDIR:-/tmp}/uor-x-prove/$MEMBER}
PC=${PRISM_CODE:-npx prism-code@0.11.14}
for p in facets app; do python3 "$W/tools/lexsrc.py" "$W/$p" >/dev/null; done
rm -rf "$OUT/app/src"
python3 "$W/tools/closure.py" "$OUT" "member:$MEMBER:$SCOPE"
while :; do
  status=0; (cd "$OUT" && $PC lock >/dev/null) && (cd "$OUT/app" && $PC check . --json >"$OUT/check.json") || status=$?
  python3 "$W/tools/limits.py" "$OUT/app" "$OUT/check.json" || break
done
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); s=d["summary"]
print(("proved" if d["ok"] else "refused"), s["theoremsVerified"], "of", s["theoremsDeclared"], "theorems")
[print(x["code"], x.get("file") or "", x.get("line") or "", x["message"]) for x in d["diagnostics"]]' "$OUT/check.json"
exit $status
