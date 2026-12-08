#!/bin/sh
# Regenerate the printers and decoders of uor-x's datatypes (tools/gen_codecs.py) from LexLean's snapshot of
# app/, after core's, Rust's or JavaScript's syntax changes: facets' Facets.Print, app's App.Decode.Core,
# .Structure, .Mir and .Js, and the packed layout of their types the host packs a unit's values in
# (app/host/packed.json, read by app/host/packed.mjs). First facets' Facets.Frame, the module frame of
# tools/module.toml, which the snapshot reads. Each definition keeps the axiom policy LexLean read for it;
# tools/verify.sh sets the policy of one that is new.
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
python3 "$W/tools/gen_codecs.py" frame Facets.Frame "$W/facets/src/Facets/Frame.lex.tex"
snapshot=$(mktemp); trap 'rm -f "$snapshot"' EXIT
sh "$W/tools/lx.sh" app snapshot --all > "$snapshot"
G="python3 $W/tools/gen_codecs.py $snapshot"
D="$W/app/src/App/Decode"
$G printer UorXCore.Syntax "$W/facets/src/Facets/Print.lex.tex"
$G decoder UorXCore.Syntax App.Decode.Core "$D/Core.lex.tex"
$G decoder UorXCore.Structure App.Decode.Structure "$D/Structure.lex.tex" UorXCore.Syntax=App.Decode.Core
$G decoder UorXRust.Mir App.Decode.Mir "$D/Mir.lex.tex"
$G decoder UorXJs.Js.Syntax App.Decode.Js "$D/Js.lex.tex"
$G layout "$W/app/host/packed.json" UorXCore.Syntax UorXCore.Structure UorXRust.Mir UorXJs.Js.Syntax
