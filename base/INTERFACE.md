# base: bits, floats and structure (interface, package version 0.1.0)

What outlives the scalar middle layer (docs/plan.md, "What carries over, adapts or retires"): the width-checked
integer prelude, IEEE-754 on bit patterns, and a package's structure. base imports nothing; core, the languages,
facets, app and lanes import it. Ask before depending on anything not listed here.

## Toolchain

As core's (core/INTERFACE.md, Toolchain): project schema `lexlean/project/1`, language 1.2, every project file
written by `tools/project.py`. Import base as:

```toml
[[source_package]]
package = "base"
version = "0.1.0"
kind = "path"
path = "base"
```

A project that names a `UorXBase` module declares base itself, even when a package it declares (core) imports base
too: a module of a package that is only in the closure of the project's declarations is refused (LexLean `LLR3009`).

Module prefix `UorXBase`. Modules:

| Module | Holds |
| --- | --- |
| `UorXBase.Bits` | width-checked integer prelude (from UORust Mir): `Signed {negative, magnitude}`, a signed integer of any size (core's `Value.adt` discriminant, lanes' pointer offsets), and its arithmetic and comparisons; `powBy`, a power by squaring, and `pow2`, two to a width (Float's formats and every integer width use them; `pow2Unary` is the reference the checks compare it with); the decimal glyph table; `bytes`, a text's UTF-8; `earlier`/`later`, the `Ordering`s `prim compare_bytes` answers (LexLean names no `Ordering` constructor, so each is the order of the empty bytes against `nonEmptyKey`, the first decimal glyph's bytes) |
| `UorXBase.Float` | IEEE-754 on bit patterns in Nat (from UORust Prelude), any `e`/`m`; imports Bits alone |
| `UorXBase.Structure` | the structure half: packages, targets, modules, effects, tests |

Checking base (from the workspace root):

```sh
python3 tools/project.py base UorXBase uor-x-base
sh tools/lx.sh base check --all
sh tools/verify.sh base
```

The evaluator guest runs some of Bits and Float as jets (app/host/program.mjs JETS, keyed by each definition's
closure digest, which names its module): `powBy`, `pow2`, `bitsAnd`, `bitsOr`, `bitsXor` and Float's arithmetic,
comparisons and formats; core's local-step jets reach `signedOf`, `signBit`, `pow2`, `powBy`, `binaryRadix` and
`sameBool` (core/INTERFACE.md, Heap). A change to one, or a move to another module, is refused until its digest is
pinned again.

## Structure (`UorXBase.Structure`)

`Structure {name, version, namespace, created, root, packages, targets,
modules, effects, tests}` with `Package`, `Target`, `Module {path, package,
target, bodies}`, `Effect {body, operation}`, `Test {name, body,
expectsPanic}`; `Test.name` is a `String`. Facets reads these from base.

## Where base's numbers come from

Base fixes no width or size. Every bit pattern, integer or float, is in radix `Bits::binaryRadix` (two, IEEE 754's
radix for binary formats): powers, bit lengths, halvings and parity tests use it. Integer widths are the `bits` a
caller gives; float formats are the `e`/`m` a caller gives, and every format constant (bias, infinity, quiet bit,
precision) is computed from them. Rounding's widths are named once:
`floatGuardRoundBits` (2: the guard and round bits IEEE 754 round-to-nearest
reads below the last kept place, every lower bit folded into the sticky flag),
`floatRoundingWidth m` (the precision `m + 1` and those bits: how far
`floatAdd` aligns exactly before the smaller operand is sticky alone: `m`
and `floatRoundingSpare`, the leading bit `floatPrecision 0` and the guard
and round bits, a constant the guest's program holds folded, so a float
jet's widths cost a step or two), and
`floatQuotientShift m` (`m + floatRoundingWidth m`: `floatDiv` scales the
dividend by it so the quotient by a significand of at most `m + 1` bits keeps
`floatRoundingWidth m` bits; `floatSqrt` and `floatOfDecimal` scale the same
way). `floatSqrt`'s root is of degree `floatRootDegree` (two): it divides the
exponent by it and scales the significand by the radix to the remainder, then
by `floatRootDegree` times the rounding width, so the root keeps that width. `floatFma` aligns exactly within two precisions (its product's width)
and `floatRoundingWidth m`. `floatRound` gives zero once the rounding point
is `floatGuardRoundBits` or more above the value's top bit; `floatRem` and
`floatToNat` answer at once when the scale between operands is
`floatPrecision m` bits or more, and `floatIntegral` scales by at most
`floatPrecision m + 1` bits, whose half is above every significand. The decimal base is the length of
`Bits::decimalGlyphs`, and a digit is its place there (`Float::floatPowTen`, core's `renderOutcome`).
`Float::floatIntegral` takes a `Rounding` mode (`towardZero`, `down`, `up`, `halfAway`, `tiesEven`), not a
numeric code.
