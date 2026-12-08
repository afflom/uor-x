# lanes

The lane rule language and its width-independence proof. INTERFACE.md is the contract for the compile, width
and blocks work. Build and verify with `sh tools/verify.sh lanes` (writes the lock, checks, kernel-verifies every
theorem), then evaluates the equation scope (`lanes/equations/Lanes/Equations.lex.tex`: concrete rules run on the
Verdant guest at width 1 and at wider widths, with results derived by hand from the specs). The project file is written by `python3 tools/project.py lanes UorXLanes uor-x-lanes core=core`.

REGISTER.md (and `register/constructs.json`) is the register of the language's own constructs (docs/completeness.md
L7): every constructor of every inductive type here, its semantics, the prism operator or PrimitiveOp it realises, and
the branches and lemmas of `Run::widthFree` that make it width-free, all drawn from LexLean's snapshot and audited both
ways. After changing a source, regenerate it with `node lanes/register/audit.mjs`; `tools/verify.sh lanes` runs
`node lanes/register/audit.mjs --check`, which fails on any audit finding or a stale register. A new inductive type
needs its meaning definitions named in `MEANING` there.

## Where every number comes from

LexLean sources carry no comments, so the sources of the few literals in the model are here.

* `Ops::byteBits` = 8: a byte is an octet (IEC 80000-13). Memory is in bytes because rustc's layouts are.
* `Ops::bitsOf Ty.boolean` = 1: a boolean is one bit; a bool column is stored as rustc lays it out (one byte),
  which `Ops::bytesFor` derives.
* `0` and `1` as words are the identities and truth values they read as; the fold's exhausted marker for
  `firstAdmit` is the lane count, as prism's `first_admit` defines.
* A width is never stated: it is `extra + 1`, a parameter of `Run::eval`, and the theorems hold for every value.
* Tree depth is `Run::height n`, the least h with 2^h ≥ n, derived from the data.

## Where the equations' numbers come from

The equation module's own literals are test data and these:

* `binary32Exponent` = 8, `binary32Fraction` = 23, `binary64Exponent` = 11, `binary64Fraction` = 52: the binary32
  and binary64 formats of IEEE 754-2019 table 3.5. Float bit patterns are written by field (`f32 sign exponent
  fraction`), the exponent relative to the bias the format derives (`above`, `below`).
* `pointerBytes` = 8: a pointer on a 64-bit target (rustc's `target_pointer_width = "64"`).
* `enough` = 24: sweeps for the drive; more than any equation's lanes need (a finished lane is untouched by
  further sweeps, so a larger count changes nothing).
* The static's `align` = 4 and its bytes 7, 0, 0, 0 (a little-endian `i32` 7) are test data; with null at 0 the
  static is placed at 4 and the lane's first allocation of align 8 at 8, of align 16 at 16, as derived by hand.
