#!/bin/sh
# Check a member in a scratch copy of the workspace, so a running verify keeps its lock file:
# sh tools/scratch-check.sh MEMBER [lexlean args...]   (default args: check)
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
S=${SCRATCH:-${TMPDIR:-/tmp}/uor-x-scratch}
m=$1; shift
mkdir -p "$S"
(cd "$W" && tar cf - --exclude=.lake --exclude=node_modules --exclude=target --exclude=lexlean.lock .) | (cd "$S" && tar xf -)
cd "$S" && for p in facets app; do python3 tools/lexsrc.py $p >/dev/null; done
[ $# -eq 0 ] && set -- check
exec sh tools/lx.sh "$m" "$@"
