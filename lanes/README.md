# lanes

The lane rule language and its width-independence proof. INTERFACE.md is the contract for the compile, width
and blocks work. Build and verify with `sh tools/verify.sh lanes` (writes the lock, checks, kernel-verifies every
theorem). The project file is written by `python3 tools/project.py lanes UorXLanes uor-x-lanes core=core`.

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
