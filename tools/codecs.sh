#!/bin/sh
# Regenerate the printers and decoders of uor-x's datatypes (tools/gen_codecs.py) from LexLean's snapshot of
# app/, after core's, Rust's or JavaScript's syntax changes: facets' Facets.Print and app's App.Decode.Core,
# .Structure, .Mir and .Js. Each definition keeps the axiom policy LexLean read for it; tools/verify.sh sets the
# policy of one that is new. Then src/ is written from the authoring sources (tools/lexsrc.py).
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
snapshot=$(mktemp); trap 'rm -f "$snapshot"' EXIT
for p in facets app; do python3 "$W/tools/lexsrc.py" "$W/$p" >/dev/null; done
sh "$W/tools/lx.sh" app snapshot --all > "$snapshot"
G="python3 $W/tools/gen_codecs.py $snapshot"
D="$W/app/authoring/App/Decode"
$G printer UorXCore.Syntax "$W/facets/authoring/Facets/Print.lex.src"
$G decoder UorXCore.Syntax App.Decode.Core "$D/Core.lex.src"
$G decoder UorXCore.Structure App.Decode.Structure "$D/Structure.lex.src" UorXCore.Syntax=App.Decode.Core
$G decoder UorXRust.Mir App.Decode.Mir "$D/Mir.lex.src"
$G decoder UorXJs.Js.Syntax App.Decode.Js "$D/Js.lex.src"
for p in facets app; do python3 "$W/tools/lexsrc.py" "$W/$p"; done
