#!/bin/sh
# Regenerate core's generated modules from their authoring sources, then
# lock and check. Hand-written modules (Syntax, Structure, Bits, Float,
# Laws, CensusChecks) are edited in src/ directly.
#   eval.unqualified -> src/Eval.lex.tex    (carries its own header)
#   tests.src        -> src/Checks.lex.tex
#   census.src       -> src/Census.lex.tex
# Authoring sources write Syntax names bare; tools/qualify.py adds Syntax::,
# Bits:: and Float::. Every definition is `executable: true` (the certified
# export's closure), which tools/executable.py enforces after generation.
set -e
here=$(cd "$(dirname "$0")" && pwd)
tools="$here/../tools"
cd "$here"
a=.; [ -d authoring ] && a=authoring
module() { # name imports... < body
  name=$1; shift
  printf '\\begin{lexlean}{%s}\n\\useglossary{lexlean.std.bool@1.2.0}\n\\useglossary{lexlean.std.nat@1.2.0}\n' "$name"
  for m in "$@"; do printf '\\importmodule{%s}\n' "$m"; done
  printf '\\title{Natural number addition}\n\\begin{semanticmodule}\n'
  python3 "$tools/qualify.py"
  printf '\\end{semanticmodule}\n\\end{lexlean}\n'
}
python3 "$tools/qualify.py" < $a/eval.unqualified > src/Eval.lex.tex
module Checks Eval Float Syntax < $a/tests.src > src/Checks.lex.tex
module Census Bits Eval Structure Syntax < $a/census.src > src/Census.lex.tex
python3 "$tools/executable.py" src/Eval.lex.tex src/Checks.lex.tex src/Census.lex.tex >/dev/null
python3 "$tools/withlimits.py" lexlean.toml src
sh "$tools/lexlean-run.sh" lexlean.toml check
