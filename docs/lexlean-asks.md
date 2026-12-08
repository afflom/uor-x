# What uor-x asks of LexLean

Changes to LexLean that would let uor-x drop a workaround. Each ask names the LexLean commit it was read
against (the one `tools/lexlean.sh` builds: 9ba600d), the spec sections or source it rests on, what uor-x does
until then, and what would change in uor-x once it lands.

## 1. A failed verification's observed axiom sets, as structured data

**Today.** A declaration whose observed axioms differ from its exact policy is refused with `LLV7005`, and the
command result of `lexlean --diagnostic-format json verify` carries only the diagnostics. The observed set is
computed in that same run: the policy stage of `crates/lexlean/src/verify/mod.rs` (about line 2296) builds one
`declaration_rows` entry per declaration (`name`, `policy`, `observed`, `result`). Those rows reach only the
attestation of a verification that passes.

**What uor-x does.** `tools/axioms.mjs` finds each observed set by verifying again. Each round gives every refused
declaration the next policy it has not yet been refused, and `tools/verify.sh` loops until LexLean accepts. That
takes up to as many rounds as there are sets of Lean's standard axioms.

**Ask.** Put the `declarations` rows (at least `name` and `observed`) in the JSON command result of a
verification that the policy stage refuses.

**Then.** One round would set every policy. `tools/axioms.mjs` would stop trying sets, and `verify.sh` would stop
looping.

## 2. Titles for the modules of a source package

**Today.**
- Every module has exactly one title (SPEC.md §15.1).
- A title is a phrase (§15.3): label-words, type-nouns, the nominal forms of glossary entries, math islands
  (§15.5, whose only reference to a declaration is `\reference` of an earlier or imported one), and the
  punctuation `: - ( )`. A word that no loaded glossary defines is `LLL1004`.
- A project may load a titles glossary of its own as a `kind = "path"` `lexicon_source` (§10, "Lexicon-source
  forms", §13), confined to its root (§25.1). LexLean's own examples do this, e.g.
  `examples/language-1.2/glossary/languagetwelve.titles`.
- A source package may not. "The manifest of a package declares … only builtin `lexicon_source`s" (§10.5,
  `LLC0101`), a limit §10.5 states as deliberate, because a path glossary would name files outside what the pin
  covers.
- A package module's `\useglossary` is resolved in the importing project's closure, so the importer must load it
  (`LLR3001`).
- `lexlean-workspace.toml` (§10.5) holds only `spec` and `members`, so there is no workspace-wide glossary.

**The effect.** core, facets and js are source packages of app (and core of rust). None of them can title its
modules with a phrase of its own. The builtin glossaries (`lexlean.core`, `lexlean.std.nat`, `.bool`, `.int`,
`lexlean.uor.atlas`) name natural numbers, booleans, integers, proof steps and the atlas, none of which a uor-x
module is.

**What uor-x does.** Every module's title is `-` (`tools/module.toml`), a phrase of punctuation that names
nothing, rather than a phrase that names what the module is not.

**Ask.** Either of:
- Let a package manifest declare a `kind = "path"` `lexicon_source` beneath the package, covered by the pin: its
  files in the package's `tree_sha256` (§11.5), like its source roots.
- Let `lexlean-workspace.toml` declare glossaries that every member project loads, pinned in each member's lock.

**Then.**
- `tools/project.py` would write one uor-x titles glossary (one label-word entry per module) from a table of
  module titles.
- `tools/module.toml`'s single title would become each module's own.
- The generators (`tools/gen_codecs.py`, `js/authoring`, `js/frontend/emit-lex.mjs`, `Facets.Vectors::generate`,
  rust's front end) would take a module's title from that table.
