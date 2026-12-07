#!/bin/sh
# Regenerate Lower and Natives from lower.src / natives.src (aliases M:: C:: E::
# expanded), and the fixture modules from fixtures/*/ (tools-fixtures.py);
# then mark every definition executable, lock and check both proof scopes
# (lexlean.toml: the model; fixtures.lexlean.toml: fixture programs and cases).
set -e
cd "$(dirname "$0")"
a=.; [ -d authoring ] && a=authoring
hdr(){ printf '\\begin{lexlean}{%s}\n\\useglossary{lexlean.std.bool@1.2.0}\n\\useglossary{lexlean.std.nat@1.2.0}\n%s\\title{Natural number addition}\n\\begin{semanticmodule}\n' "$1" "$2"; }
ali(){ sed -e 's/\bM::/Mir::/g; s/\bC::/UorXCore.Syntax::/g; s/\bE::/UorXCore.Eval::/g' "$@"; }
{ hdr Lower '\importmodule{Mir}
\importmodule{UorXCore.Syntax}
'; ali $a/lower.src; printf '\\end{semanticmodule}\n\\end{lexlean}\n'; } > src/Lower.lex.tex
{ hdr Natives '\importmodule{Lower}
\importmodule{Mir}
\importmodule{UorXCore.Eval}
\importmodule{UorXCore.Syntax}
'; ali $a/natives.src | sed -e 's/(\(valuesBack\|valuesTo\|valueTo\|valueBack\|placeBack\|placeTo\|spanTo\|bodyTo\|lower\) /(Lower::\1 /g'; printf '\\end{semanticmodule}\n\\end{lexlean}\n'; } > src/Natives.lex.tex
python3 $a/tools-fixtures.py >/dev/null
python3 ../tools/executable.py src/Lower.lex.tex src/Natives.lex.tex src/Testing.lex.tex >/dev/null
sh ../tools/lexlean-run.sh lexlean.toml check 2>&1 | head -5
sh ../tools/lexlean-run.sh laws.lexlean.toml check 2>&1 | head -5
sh ../tools/lexlean-run.sh fixtures.lexlean.toml check 2>&1 | head -5
