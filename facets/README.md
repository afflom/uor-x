# facets: one generator per output media type

Every facet is generated from the one program model: the behaviour half
(core's `UorXCore.Syntax::Program`) and the structure half (base's
`UorXBase.Structure::Structure`). Each generator is a total function to
bytes, keyed by its media type. `app` routes requests to them.

| Module | Media type | From | What it writes |
| --- | --- | --- | --- |
| `Facets.Behaviour` | `text/x-lexlean;facet=behaviour` | `Program` | The program as a LexLean module: one definition per body (`body0`, ...) and `program`, whose body list is a balanced tree of `prim append` over one-body lists: halving at each level (`append` takes two lists), so no term nests deeper than about log2 n for n bodies. Checking that module with LexLean rebuilds the same core term. |
| `Facets.Coverage` | `text/tab-separated-values` | `UorXCore.Census::frontier` | The coverage frontier: `rank construct blocked body`, one row per blocked body, the construct that blocks the most bodies first. Tabs and newlines in names become spaces. |
| `Facets.Spdx` | `text/spdx` | `Structure` (from lock files) | An SPDX 2.3 tag-value document: one package per locked package, its purl, download location, checksum and declared licence (or `NOASSERTION`), `DESCRIBES` the root and `DEPENDS_ON` for every resolved dependency. `document` also takes the manifests the app could not read (`Unread`) and names each in the `DocumentComment`. |
| `Facets.Effects` | `text/x-lexlean;facet=effects` | `UorXCore.Census::hostCalls` | A LexLean module of `Foundation.Sec::Asset` rows: one asset per distinct (host operation, body), indexing the module's `operations` and `components` lists. Each list keeps its items in first-occurrence order. Distinct items and their ranks come from a stable bottom-up merge sort by bytes (`Facets.Text::before`), which keeps the first item of each run of equal keys, followed by a sort back by position. That is O(n log n) comparisons, and no list is searched or extended at its end. |
| `Facets.Vectors` | `text/x-lexlean;facet=vectors` | `UorXCore.Census::runTests` | The program's own tests as Prism acceptance vectors: request `test <name>`, response `pass <outcome>` or `fail <outcome>` in core's outcome rendering. |

Shared modules:

* `Facets.Text`: byte-string helpers (digits in any glyph table, hex,
  search, join, UTF-8, LexLean string literals `lexString`, byte order `before`,
  a written module's frame `moduleHead`/`moduleEnd`).
  `same` and `before` are the guest's own `prim equal` and `prim compare_bytes`. Every number comes from a table: a base is the length of its glyph
  table (`binaryGlyphs`, `decimalGlyphs`, `hexGlyphs`), the byte count is the
  length of `everyByte`, UTF-8's lead and trailing marks come from the byte
  count and RFC 3629's trailing mark `10` (`utf8TrailMark`), a `\u` escape's
  width from its spelling (`shortEscape`), and the C0/C1 control ranges from
  ASCII (`controlCount` is the code of the space, `asciiCount` half the byte
  count). `before` is `prim compare_bytes`'s order (unsigned, with a prefix
  first), read against `UorXBase.Bits::earlier`.

  Output is built as a list of pieces and concatenated once by `join`. `join`
  appends adjacent pairs, halving the list each round, so every byte is copied
  about log2 k times for k pieces. `prim append` copies both of its operands, so
  building bytes by nested appends (`cat head (rest tail)`, or `cat out x` in a
  loop) would copy the text built so far once per step. A recursive writer
  therefore takes the pieces that follow it (`after`) and conses its own pieces
  in front of them. The writers are `consTerms`, `lines`, `escapeFrom`, `hexFrom`,
  `digitsFrom`, every `Facets.Print::pieces<T>`, and each facet's rows. Plain
  runs of a string are sliced whole, not copied a byte at a time.
* `Facets.Print`: `print<T>` for every type of `UorXCore.Syntax`, writing a
  value as the LexLean term that denotes it. `print<T>` joins the pieces that
  `pieces<T> value after` puts ahead of `after`. Generated from core's types as
  LexLean's semantic snapshot gives them (`tools/codecs.sh`); regenerate when
  core's syntax changes.
* `Facets.Frame`: the frame every uor-x module carries, its `glossaries` and
  its `title`, generated from `tools/module.toml` (`tools/codecs.sh`).
  `Facets.Text::moduleHead` writes a module's opening from it and
  `Facets.Text::moduleEnd` its close, so every facet that writes a module
  (behaviour, effects, vectors) frames it with the values every other module
  has.
* `Foundation.Sec` (vendored from UORust `app/src/Foundation/Sec.lex.tex`) and
  `Foundation.View.Text.V1.Model` (the Prism template's text application
  model, vendored from Verdant Studio): the types the effects and vectors
  facets write terms of. The text application record carries no request,
  response or allocation maximum: Verdant's UInt32 bounds are not uor-x's.

## Authoring

`src/**/*.lex.tex` is the source. Text is written as text: a byte string that
is text is `(UorXBase.Bits::bytes "...")`, the UTF-8 encoding of a LexLean
string literal (JSON escapes; `%` is written `\u0025`, since a raw `%` starts a
TeX comment). The host folds those calls at link, so the guest pays nothing.
Only bytes that are not text stay `0x...`: `everyByte` (the byte table), the
empty string `0x`, the NUL that separates an effect's operation from its body
in a sort key, and test inputs that are bytes rather than text (`0x00abff`,
`0x7f`/`0x80`). A byte that logic tests for has a name in `Facets.Text`
(`newline`, `tab`, `quote`, `percent`, ...). `Facets.Print` and `Facets.Frame`
alone are generated (`tools/codecs.sh`).

A closed equation that only computes (`reflexivity{}`, `decide{}`) is an equation
check instead of a kernel theorem: it lives in `equations/Facets/<M>/Equations.lex.tex`
(module `Facets.<M>.Equations`, names qualified as `Facets.Text::utf8`), and the
Verdant guest evaluates it (`app/README.md`, "Equation checks").

## Checking

    python3 tools/project.py facets UorXFacets uor-x-facets base=base core=core
    sh tools/lx.sh facets check --all
    sh tools/verify.sh facets          # the kernel scope, then the equation scope on the guest
    sh tools/equations.sh facets       # the equation scope alone

`verify.sh` runs LexLean (the commit prism-code pins, built by
`tools/lexlean.sh`) and sets each declaration's axiom policy to the set Lean
observes.

## What is proved and what is tested

Proved by Lean's kernel (`reflexivity{}`, in `src`): the facts that reduce
without encoding text, such as the byte count, the empty-input outputs
(`writes_the_header_row_first`, `writes_no_asset_without_an_effect`) and every
axiom policy.

Checked on the Verdant guest (`equations/**/Equations.lex.tex`, run by
`tools/equations.sh facets`): the facts that compute through text written as
`UorXBase.Bits::bytes`, which Lean's kernel does not reduce: each facet's output
on a small fixed input (an SPDX document, a coverage cell, the asset rows, an
empty program's behaviour module, a body's printed term) and `Facets.Text`'s
digits, hex, search, UTF-8, escapes, string literals, order and join. Verdant is
the runtime, so these are evaluated by the evaluator guest, unfolded by nothing
else. Larger inputs are tested by running the exported code (see
`app/README.md`).
