#!/bin/sh
# Run uor-x's LexLean (tools/lexlean.sh) in a workspace member, after locking it: tools/lx.sh MEMBER ARGS...
# ARGS may begin with --project SCOPE.toml to run another proof scope of the member. A lock is LexLean's derivation
# of the sources it pins (its SPEC 11), written here before every command and never committed: it cannot be stale.
set -e
T="$(cd "$(dirname "$0")" && pwd)"
LX=$(sh "$T/lexlean.sh")
cd "$T/../$1"; shift
scope=""
[ "$1" = --project ] && { scope="--project $2"; shift 2; }
$LX $scope lock >/dev/null
exec $LX $scope "$@"
