#!/bin/sh
# Run the pinned LexLean (0.4.0, Lean v4.32.1) in a workspace member: tools/lx.sh MEMBER ARGS...
# LEXLEAN may name the binary; it defaults to /opt/lexlean-0.4.0/bin/lexlean.
# When LexLean finds a [limits] value exceeded, tools/limits.py raises it from what LexLean saw and the
# command runs again; its output is passed on once no limit is exceeded.
set -e
T="$(cd "$(dirname "$0")" && pwd)"
cd "$T/../$1"; shift
export PATH=$HOME/.elan/bin:$PATH
LX=${LEXLEAN:-/opt/lexlean-0.4.0/bin/lexlean}
out=$(mktemp); err=$(mktemp)
trap 'rm -f "$out" "$err"' EXIT
while :; do
  status=0; $LX lock >"$out" 2>"$err" && $LX "$@" >"$out" 2>"$err" || status=$?
  python3 "$T/limits.py" . "$out" "$err" || break
done
cat "$out"; cat "$err" >&2
exit $status
