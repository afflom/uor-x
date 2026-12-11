#!/bin/sh
# Regenerate the printers and decoders of uor-x's datatypes (tools/gen_codecs.py) from LexLean's snapshots:
#   tools/codecs.sh [app|lanes]   (both by default)
# app: from LexLean's snapshot of app/, after base's, core's, Rust's or JavaScript's syntax changes: facets'
# Facets.Print, app's App.Decode.Bits, .Core, .Structure, .Mir and .Js, and the packed layout of their types the host packs a unit's values
# in (app/host/packed.json, read by app/host/packed.mjs). First facets' Facets.Frame, the module frame of
# tools/module.toml, which the snapshot reads.
# lanes: from LexLean's snapshot of lanes' reference scope (lanes/reference, its scope file written by
# tools/project.py --scope before and after), after the rule language's data changes: the decoders and encoders of UorXLanes.Rule and of
# the reference runner's request (Reference.Codec.Rule, .Request), and the packed layout of their types
# (app/host/lanes/reference.json, read by app/host/lanes/reference.mjs). The codec modules are part of the scope, so
# before they first exist the snapshot reads the request module alone (which imports Rule).
# Each definition keeps the axiom policy LexLean read for it; tools/verify.sh sets the policy of one that is new.
set -e
W="$(cd "$(dirname "$0")/.." && pwd)"
which=${1:-all}
snapshot=$(mktemp); trap 'rm -f "$snapshot"' EXIT
if [ "$which" != lanes ]; then
  python3 "$W/tools/gen_codecs.py" frame Facets.Frame "$W/facets/src/Facets/Frame.lex.tex"
  sh "$W/tools/lx.sh" app snapshot --all > "$snapshot"
  G="python3 $W/tools/gen_codecs.py $snapshot"
  D="$W/app/src/App/Decode"
  $G printer "$W/facets/src/Facets/Print.lex.tex" UorXBase.Bits UorXCore.Syntax
  $G decoder UorXBase.Bits App.Decode.Bits "$D/Bits.lex.tex"
  $G decoder UorXCore.Syntax App.Decode.Core "$D/Core.lex.tex" UorXBase.Bits=App.Decode.Bits
  $G decoder UorXBase.Structure App.Decode.Structure "$D/Structure.lex.tex"
  $G decoder UorXRust.Mir App.Decode.Mir "$D/Mir.lex.tex"
  $G decoder UorXJs.Js.Syntax App.Decode.Js "$D/Js.lex.tex"
  $G layout "$W/app/host/packed.json" UorXBase.Bits UorXCore.Syntax UorXBase.Structure UorXRust.Mir UorXJs.Js.Syntax
fi
if [ "$which" != app ]; then
  python3 "$W/tools/project.py" --scope "$W/lanes" reference facets=facets
  S="--project reference.lexlean.toml"
  sh "$W/tools/lx.sh" lanes $S snapshot --all > "$snapshot" 2>/dev/null \
    || sh "$W/tools/lx.sh" lanes $S snapshot reference/Reference/Request.lex.tex > "$snapshot"
  G="python3 $W/tools/gen_codecs.py $snapshot"
  C="$W/lanes/reference/Reference/Codec"
  mkdir -p "$C"
  $G codec Rule Reference.Codec.Rule "$C/Rule.lex.tex" Reference.Packed
  $G codec Reference.Request Reference.Codec.Request "$C/Request.lex.tex" Reference.Packed Rule=Reference.Codec.Rule
  $G layout "$W/app/host/lanes/reference.json" Rule Reference.Request
  python3 "$W/tools/project.py" --scope "$W/lanes" reference facets=facets   # the codec modules among its entrypoints
fi
