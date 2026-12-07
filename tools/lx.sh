#!/bin/sh
# Run uor-x's LexLean (tools/lexlean.sh) in a workspace member, after locking it: tools/lx.sh MEMBER ARGS...
# ARGS may begin with --project SCOPE.toml to run another proof scope of the member.
set -e
T="$(cd "$(dirname "$0")" && pwd)"
LX=$(sh "$T/lexlean.sh")
cd "$T/../$1"; shift
scope=""
[ "$1" = --project ] && { scope="--project $2"; shift 2; }
$LX $scope lock >/dev/null
exec $LX $scope "$@"
