#!/bin/sh
# Write core's project file (tools/project.py), then lock and check it with uor-x's LexLean (tools/lx.sh).
# Every module is authored in src/ as LexLean reads it.
set -e
cd "$(dirname "$0")/.."
python3 tools/project.py core UorXCore uor-x-core
sh tools/lx.sh core check --all
