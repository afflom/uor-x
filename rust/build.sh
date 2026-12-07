#!/bin/sh
# Regenerate the fixture modules and the three proof scopes from fixtures/*/ (authoring/tools-fixtures.py),
# then lock and check each scope with uor-x's LexLean (tools/lx.sh): lexlean.toml, the model;
# laws.lexlean.toml, the laws of Rust's evaluation; fixtures.lexlean.toml, fixture programs and cases.
# Lower, Natives and the other model modules are authored in src/ as LexLean reads them.
set -e
cd "$(dirname "$0")"
python3 authoring/tools-fixtures.py >/dev/null
for scope in lexlean.toml laws.lexlean.toml fixtures.lexlean.toml; do
  sh ../tools/lx.sh rust --project "$scope" check --all
done
