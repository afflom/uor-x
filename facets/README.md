# facets: one generator per output media type

Every facet is generated from the one program model in `core`: the behaviour
half (`UorXCore.Syntax::Program`) and the structure half
(`UorXCore.Structure::Structure`). Each generator is a total function to
bytes, keyed by its media type. `app` routes requests to them.

| Module | Media type | From | What it writes |
| --- | --- | --- | --- |
| `Facets.Behaviour` | `text/x-lexlean;facet=behaviour` | `Program` | The program as a LexLean module: one definition per body (`body0`, ...), bodies chunked 32 to a list so no term nests deeper than about n/32, and `program`. Checking that module with LexLean rebuilds the same core term. |
| `Facets.Coverage` | `text/tab-separated-values` | `UorXCore.Census::frontier` | The coverage frontier: `rank construct blocked body`, one row per blocked body, the construct that blocks the most bodies first. Tabs and newlines in names become spaces. |
| `Facets.Spdx` | `text/spdx` | `Structure` (from lock files) | An SPDX 2.3 tag-value document: one package per locked package, its purl, download location, checksum and declared licence (or `NOASSERTION`), `DESCRIBES` the root and `DEPENDS_ON` for every resolved dependency. |
| `Facets.Effects` | `text/x-lexlean;facet=effects` | `UorXCore.Census::hostCalls` | A LexLean module of `Foundation.Sec::Asset` rows: one asset per distinct (host operation, body), indexing the module's `operations` and `components` lists. |
| `Facets.Vectors` | `text/x-lexlean;facet=vectors` | `UorXCore.Census::runTests` | The program's own tests as Prism acceptance vectors: request `test <name>`, response `pass <outcome>` or `fail <outcome>` in core's outcome rendering. |

Shared modules:

* `Facets.Text`: byte-string helpers (decimal, hex, search, join). Bytes are
  compared one byte at a time, because `decide` cannot reduce `prim equal`
  or `prim slice` on `Bytes` in the pinned Lean.
* `Facets.Print`: `print<T>` for every type of `UorXCore.Syntax`, writing a
  value as the LexLean term that denotes it. Generated from core's types as
  LexLean's semantic snapshot gives them (`tools/codecs.sh`); regenerate when
  core's syntax changes.
* `Foundation.Sec` (vendored from UORust `app/src/Foundation/Sec.lex.tex`) and
  `Foundation.View.Text.V1.Model` (the Prism template's text application
  model, vendored from Verdant Studio): the types the effects and vectors
  facets write terms of.

## Authoring

`src/**/*.lex.tex` is the source, in LexLean's own syntax: a byte constant is a
`0x` literal, and a byte named by its glyph is `(Facets.Text::code 0x7b)`.
Facets.Print is generated from LexLean's snapshot (tools/codecs.sh).

## Checking

    python3 tools/project.py facets UorXFacets uor-x-facets core=core
    sh tools/lx.sh facets check --all
    sh tools/verify.sh facets

`verify.sh` runs LexLean (the commit prism-code pins, built by
`tools/lexlean.sh`) and sets each declaration's axiom policy to the set Lean
observes.

## What is proved and what is tested

Proved by Lean's kernel (`reflexivity{}`): each facet's output on a small
fixed input (an SPDX document, a coverage table, the asset rows, an empty
program's behaviour module, a body's printed term). Proofs of real-sized
inputs are not attempted: the kernel's call-by-name reduction of fuelled
recursion runs out of memory past a few dozen input bytes, so larger inputs
are tested by running the exported code (see `app/README.md`).
