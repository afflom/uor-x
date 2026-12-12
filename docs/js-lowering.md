# The JS lowering: Boa's semantics, driven by the intake

12 December 2026. uor-x does not model ECMA-262 by hand. The semantics of ECMAScript (abstract operations,
built-ins, RegExp through `regress`, BigInt, binary data, the collector) come from Boa (`boa_engine` 0.22.0), a
spec-conformant engine in Rust, compiled through the Rust lowering (C3, C4) like any other package. C7 lowers the C6
intake of a JS program (`js/frontend/intake.mjs`) to a lane kernel whose behaviour is Boa's semantics for that
program. This file records step 1 (Boa through the Rust intake: what blocks it) and designs step 2 (driving Boa from
the intake).

## Step 1: Boa through the Rust intake

`rust/intake/tests/js_engine` depends on `boa_engine` 0.22.0 with `float16` and `annex-b` on and `temporal`, `xsum`
and `intl` off, and exposes `run(source) -> Result<String, String>`: a script in a fresh realm, the job queue drained,
the completion value (a promise's settled value) as a string. Its tests (arithmetic, prototypes, closures,
generators, async functions and promises, classes, destructuring, RegExp, BigInt, JSON, typed arrays, Map and Set,
exceptions) pass under `cargo test`. `tests/packages.rs` `js_engine` checks it like the other packages and is
`#[ignore]`d until Boa lowers.

* **Features.** `annex-b` covers the register's 47 normative-annex rows. Without `intl`, the ECMA-262 rows whose
  results ECMA-402 would refine are still Boa's ECMA-262 behaviour: `toLocaleString` of Object, Number, BigInt, Date,
  Array and %TypedArray%, `Date.prototype.toLocale{Date,Time}String`, `String.prototype.localeCompare`,
  `toLocale{Lower,Upper}Case`. ECMA-402 is not in the register. `temporal` is not ES2025. The time zone rows
  (`GetNamedTimeZone*`, `SystemTimeZoneIdentifier`, `AvailableNamedTimeZoneIdentifiers`) are host answers (below).
* **Sizes.** The intake has 75,439 instances (73,631 with MIR, 479,193 MIR blocks), 38,692 types, 48,931 globals and
  14 entry points, in 195 MB of JSON. The kernel has 795,419 blocks, 1,377,128 statements and 54,708 statics
  (1,758,677 bytes). Its 523 `Term.dispatch` sites each list the whole function table, 1,626,007 candidates in all.
  As canonical JSON the kernel is 407 MB, and `uorx-lower`'s output (kernel and rule) is 892 MB.
* **Times** (4 cores). A clean build of the tests with the intake (`-Zbuild-std`, `-Zalways-encode-mir`, about 160
  crates with std's) takes 121 s, and the intake of the test crate alone 8 s. Lowering takes 1.0 s to read the intake and 1.3 s
  to lower it (1.56 GB resident). `uorx-lower` takes 15 s end to end, writing as a stream.

### What blocked the intake, now fixed (rust/intake/src/driver)

The collector stopped or misread rustc in six places: rustc_public's `todo!` for an async closure's type; an
intrinsic's fallback body asked of `instance_mir` (a compiler `bug!`); foreign statics with no initialiser; shims
given no body (`Instance::has_body` asks of the trait item); constructors used as functions (`.map(Some)`) with no
body from rustc_public; and unsizing through `NonNull` and struct tails (`GcBox<T>` to `GcBox<dyn Trait>`) reported
as dyn-to-dyn upcasting. `uorx-lower` built the kernel as one serde_json tree, which did not fit in 11 GB, and now
streams it.

### What still blocks Boa, by owner

**The lowering (`src/lower`: open MIR forms and intrinsics).** These are the rows the lowering reports blocked:

* 69 intrinsics with no lowering: `abort align_of_val arith_offset assert_inhabited assert_zero_valid`;
  atomics (`atomic_and cxchg cxchgweak fence load or store xadd xchg xor xsub`); `bitreverse black_box bswap
  catch_unwind compare_bytes copy write_bytes raw_eq exact_div saturating_add saturating_sub size_of_val
  ptr_offset_from ptr_offset_from_unsigned float_to_int_unchecked`; bit counts (`ctlz ctlz_nonzero ctpop cttz
  cttz_nonzero`); float operations (`ceilf64 floorf64 roundf64 truncf64 copysignf64 fabs sqrtf64 fmaf64 powf64
  powif64 expf64 logf64 log2f64 log10f64 sinf64 cosf64`); and `simd_*` (`add and bitmask cast eq extract gt lt mul
  or reduce_all shl shr shuffle splat sub xor`, C13).
* 11 intrinsics that lower through their fallback bodies while `rust/REGISTER.md` still says open:
  `carrying_mul_add disjoint_bitor is_val_statically_known maximum_number_nsz_f64 minimum_number_nsz_f64 rotate_left
  rotate_right select_unpredictable typed_swap_nonoverlapping unchecked_funnel_shl unchecked_funnel_shr`.
* Coroutines (`AggregateKind::Coroutine`, `CoroutineClosure`) in 20 instances: Boa's `NativeAsyncJob` (the job
  executor's async jobs), `Atomics.waitAsync`, FinalizationRegistry cleanup, `import()` and module loading. The
  bodies the intake reads are before StateTransform. Promises, async functions and generators in JS need none of
  them: Boa suspends those in its own frames.
* A virtual call whose receiver is an unsized value (`Box<dyn FnOnce>::call_once`, `move *b`).
* `ProjectionElem::Subslice` (slice patterns in 29 instances: `split_first`, `split_last`, `from_ascii_radix`, the
  `time` crate's parsers).
* About 100 `GlobalAlloc::TypeId` allocations (Boa's downcasts through `Any`). The intake gives no bytes for them,
  so a constant pointing into one is blocked.
* `dyn Any + Send` to `dyn Any` in `std::panicking::default_hook`. The principal trait is the same, so the vtable is
  unchanged.
* Inline assembly in 6 instances: `full_fence` in `event_listener` and `concurrent_queue`, `div_wide` in
  `num_bigint`, float formatting in `zmij`, and `__cpuid_count` in std_detect. LLVM intrinsics bound as foreign
  functions also reach the kernel as imports: `llvm.x86.addcarry.64`, `subborrow.64`, `avx2.pshuf.b`, `sse2.pause`
  and `xgetbv`. The x86_64 target selects every one of these, and each crate has a portable path. The intake's target
  decides which one is compiled.

**std's system calls and crates (host imports, C4, C5, C10).** The kernel waits on these foreign symbols:

* The allocator shim: `__rust_alloc`, `dealloc`, `realloc`, `alloc_zeroed`, `alloc_error_handler`,
  `no_alloc_shim_is_unstable_v2`.
* Panics: `rust_begin_unwind`, `__rust_start_panic`, `__rust_panic_cleanup`, and the unwinder's `_Unwind_Backtrace`
  and `_Unwind_GetIP`.
* libc: `malloc calloc realloc free posix_memalign mmap64 munmap`, `open open64 read write writev close lseek64
  fstat64 stat64 fcntl poll readlink realpath getcwd getenv`, `clock_gettime localtime_r`, `syscall` (getrandom,
  futex), `sched_getaffinity sched_yield sysconf`, `pthread_key_create pthread_key_delete pthread_setspecific`,
  `__errno_location __xpg_strerror_r strlen abort`, and `dl_iterate_phdr dlsym`.
* libm: `acos acosh asin asinh atan atan2 cbrt cosh expm1 hypot log1p sinh tan tanh`.
* Foreign statics (weak symbols): `gettid`, `getrandom`, `statx`, `__cxa_thread_atexit_impl`, `__dso_handle`.

Boa reaches the clock (`Date.now` through `StdClock`), the local time zone (`localtime_r` through `time`) and
randomness (`Math.random`) through its `HostHooks`, `Clock` and `rand`. A deterministic host answers them with
fixed answers: UTC, a clock the request carries, a seed. The file, dynamic-loader and unwinder imports are reached
through std's panic hook (backtrace printing) and libtest, not through Boa.

**Column plans (C11, `src/columns.rs`).** Planning Boa's 38,692 types runs out of memory: one plan grew past
200 million columns. `Planner::pointer` expands an owned pointer's pointee into the owner's columns, and the
expansion recurses through Boa's mutually nested AST and object types.

**The lanes host (W3, W6).** `tests/lanes.mjs` cannot read the 892 MB lowered package, which is longer than V8's
largest string (0x1fffffe8 characters). The reference runner also packs the whole kernel into every `foldN` request.
A kernel of this size has to be named by κ and loaded by the host once, which is pipeline step 4 of docs/plan.md.
Width-1 runs of Boa wait on this and on the blocked rows above. Every test starts with `Context::default`, whose
direct calls alone reach 11 of the blocked intrinsics (for example `copy` through `Vec::remove` in
`PropertyMap::insert_with_slot`, and `atomic_load` through foldhash's per-hasher seed). So nothing was run at width 1.
`cargo test` passes all 14 tests.

## Step 2: driving Boa's semantics from the intake

Boa evaluates a script in three stages. `boa_parser` builds a `boa_ast::Script` (with scope analysis). The
`ByteCompiler` (`boa_engine::bytecompiler`) emits a `CodeBlock`, which is register bytecode, constants and handler
tables. `Context::run` interprets it, dispatching each opcode through `OPCODE_HANDLERS` to its
`vm::opcode::<Op>::operation(args, &mut Context)`. Everything an operation does (abstract operations, internal
methods, built-ins, the collector) is ordinary Boa Rust code, which C3/C4 lowers.

The intake replaces the parser, and C7 replaces the interpreter loop. All 257 opcode operations are already
separate instances in the intake (they are reached through `OPCODE_HANDLERS`), so the kernel can call each one
directly.

1. **Intake to AST (C7, structural).** Each intake node is turned into the `boa_ast` node of its production, keyed by
   the node's `production` (C6's `PRODUCTIONS`) and its children by name. Identifiers are interned with Boa's
   `Interner`. TypeScript's scanner has already given literal values and template cooked/raw text. Scope analysis is
   `boa_ast`'s own `analyze_scope`, which Boa's parser also calls. Syntax errors are C6's typed refusals. Boa has no
   public constructor for a script from an AST (`Script::parse` is the only one), so the C7 runtime crate adds one
   (`Script` from `boa_ast::Script`, realm and source text), offered upstream.
2. **AST to code blocks.** Boa's `ByteCompiler` compiles that AST, with the same `global_declaration_instantiation`
   and `compile_statement_list` calls `Script::codeblock` makes. It runs twice. At compile time it runs natively in
   C7, which gives the instruction sequence of every code block, nested functions included. In the kernel it runs as
   lowered Boa, which gives the real `Gc<CodeBlock>`s in the lane's heap: constants, scopes and inline caches. The
   compiler is deterministic, so the two bytecodes agree, and the kernel compares them and faults if they differ.
3. **Code blocks to blocks (threaded code).** For each code block, C7 emits one kernel block per instruction. The
   block sets the frame's `pc` past the instruction (as `handle_<op>` does) and calls that opcode's `operation`
   instance with its operands as constants. It then continues on the `ControlFlow` the operation returns. Boa's
   jumps (`Jump`, `JumpIfTrue`, `JumpIfFalse`, `JumpIfNotUndefined`, `JumpTable`, the handler table) are known at
   compile time, so they become kernel branches and switches. A code block's entry switches on the frame's `pc` over
   the instruction blocks that are resumption points (generator and await resumes, handler targets).
   `Context::run` is then substituted in the lowered Boa: Boa's own callers (`JsObject::call` and `construct` from
   natives, generator resume, `Script::evaluate`, `eval`, JSON reviver calls, module evaluation) dispatch on the
   frame's code block to its compiled entry. This works like a jet in reverse (C12): the interpreter is the
   reference, and the agreement guard runs both at width 1 until the lowering family is proved. Code that `eval` or
   `Function` creates at run time has no compiled blocks, so it runs on the interpreter, which stays in the kernel.
4. **The host.** The C7 runtime crate implements `HostHooks`, `Clock` and `JobExecutor` deterministically: UTC, a
   clock and a seed carried by the request, and a job queue drained in FIFO order. Effects that remain are C10 host
   imports.

### The register, held by js/register/check.mjs

C7 writes the handled set as an object from register id to the Boa or C7 function that implements the row, and
`checkHandlers` proves it covers all 2,985 rows. On the Rust side, every named function must be a lowered instance
of the Boa kernel with no blocked row below it. The map is derived, not hand-written:

* **Built-ins, abstract operations, internal and concrete methods, host-defined operations** come from Boa's own doc
  links. A function's doc comment cites its clause as `tc39.es/ecma262/#<id>`. The intake driver reads each
  instance's doc attributes with rustc's doc-fragment reader and a Markdown parser, never by scanning text. In Boa
  0.22 these links name 856 register ids exactly (421 built-ins, 283 abstract operations, 58 of 59 internal methods)
  and 904 of the register's 1,704 clauses. A row its clause names without an exact id is open until one function
  cites it.
* **Syntactic productions and SDOs** are handled by the C7 function that builds that production's `boa_ast` node,
  with the `ByteCompiler` method that compiles the node and the opcodes it emits. That function's doc cites the
  rows.
* **Lexical productions** are TypeScript's scanner's (C6), except those with run-time meaning:
  StringNumericLiteral (`StringToNumber`, Boa's string-to-number), the RegExp pattern grammar and its 111 Unicode
  properties (`regress` at RegExp construction), and template TV/TRV (C6's cooked and raw text).
* **Implementation-defined** time zone operations are the host's fixed UTC answers. The **normative annex** rows are
  Boa's `annex-b`.

js/lower/register (`cargo test -p uorx-js-register` in js/lower) derives the map. It runs rustdoc's JSON output for
`boa_engine`, `boa_ast` and `uorx-js-lower` and reads each item's doc links with `pulldown-cmark` and `url`. A row is
then handled by one of three things. The first is an item citing the row's id (969 rows). The second, for a
production row, is a builder citing `prod-<Nonterminal>` (487). The third is a delegation (865): a subtree of the
specification, given by its root clause, which another component implements whole, entered through the function
citing the entry clause. These delegations are the lexical grammar (C6, through `uorx_js_lower::intake`), the RegExp
pattern grammar, its semantics and its Annex B form (regress, through `RegExpInitialize`), the StringNumericLiteral
and StringIntegerLiteral grammars (`ToNumber`, `StringToBigInt`) and the NativeFunction grammar
(`Function.prototype.toString`). The test gives the map to check.mjs's `compare`.

That makes 2,321 of 2,985 rows handled. The other 664 are listed in js/lower/register/uncited.json, each with its
open reason where Boa is known to fail it. They break down as:

* 197 built-ins and 117 built-in clauses, mostly data properties (`prototype`, `constructor`, `length`,
  `%Symbol.toStringTag%`) that Boa's intrinsic initializers define without a link;
* 194 abstract operations, 39 concrete methods (environment and module records), 32 numeric methods, 3 internal
  methods and 4 host-defined operations, which Boa implements without citing the clause;
* 26 HTML-like comment productions (open);
* 32 UTCOffset productions;
* 5 early-error SDOs;
* 15 Annex B changes.

The build fails on any other row that has no handler. It also fails on a listed row that gains a handler, and
`UORX_JS_REGISTER_BLESS=1` then rewrites the list. The list only shrinks: either by a link in Boa (offered upstream)
or by a C7 function that cites the row.

### Rows Boa's conformance leaves open

Boa publishes test262 results per release (github.com/boa-dev/data, `test262/refs/tags/v0.22/latest.json`;
boajs.dev/conformance). In the ES2025 suite (`es16`), Boa 0.22 passes 44,215 of 44,950 tests, ignores 332 and fails
403. Of the failures, 231 are `intl402` (not in the register) and 95 are `staging`. The 77 in `built-ins`, `language`
and `annexB`, with the 60 ignored there, leave these rows open until Boa fixes them, upstream:

| test262 | Rows |
|---|---|
| `tco-*` (34): proper tail calls, unimplemented | `sec-preparefortailcall`, `sec-isintailposition`, `sec-static-semantics-hascallintailposition` |
| `with/*-proxy-env`, binding deleted in `@@unscopables` (5) | `sec-object-environment-records-hasbinding-n`, `-getbindingvalue-n-s`, `-setmutablebinding-n-v-s` |
| `global-code/script-decl-lex*` (3), `identifier-resolution/assign-to-global-undefined`, annexB direct eval (2) | `sec-globaldeclarationinstantiation`, `sec-candeclareglobalvar`, `sec-web-compat-evaldeclarationinstantiation` |
| `obj-rest-before-comma-invalid` (3); the rest element after a nested pattern (tests/js_engine `object_rest_after_a_nested_pattern`, which test262 does not catch); keyed binding order (1) | `sec-destructuring-binding-patterns-runtime-semantics-restbindinginitialization`, `-propertybindinginitialization`, `sec-runtime-semantics-keyedbindinginitialization` |
| `Iterator.prototype.{take,drop}` argument order (6) | `sec-iterator.prototype.take`, `sec-iterator.prototype.drop` |
| `Promise.try` avoiding a wrap (2) | `sec-promise.try` |
| `Number.prototype.toExponential` return values (1) | `sec-number.prototype.toexponential` |
| `eval-export-dflt-expr-cls-name-meth` (2) | `sec-exports-runtime-semantics-evaluation` |
| annexB `custom-*-emulates-undefined` (6) | `sec-IsHTMLDDA-internal-slot-to-boolean`, `-aec`, `-typeof` |
| annexB HTML-close comments (3) | `sec-html-like-comments` (also C6: TypeScript's scanner reads no HTML-like comments) |
| annexB call expressions as assignment targets (7), nested block functions (1) | `sec-web-compat-blockdeclarationinstantiation`, `sec-web-compat-functiondeclarationinstantiation` |
| ignored: duplicate named capture groups (ES2025, 17), group names outside Unicode mode (1) | `sec-patterns-static-semantics-early-errors`, `sec-groupspecifiersthatmatch` |
| ignored: symbols as WeakMap/WeakSet/WeakRef/FinalizationRegistry keys (19) | `sec-canbeheldweakly` |
| ignored: `caller` and `arguments` of strict functions (23) | `sec-addrestrictedfunctionproperties` |

Each row has its handler as soon as the function exists. The register records the row as open until the test262
cases citing it pass on the lowered kernel at width 1.

## Status of steps 1–4 in js/lower

**Programs of modules (C9).** js/lower/src/modules.rs runs a program of modules the way its reference
(harness/node-modules.mjs) does:

* ES modules are Boa module records (`Module::from_ast`), linked and evaluated by Boa through a `ModuleLoader` that
  answers from the intake's resolved specifiers.
* CommonJS modules are node's wrapper function, loaded by node's `require` rules: a cache, cycles that see exports
  as they stand, and a module whose body throws is not kept.
* An ES module that imports a CommonJS module gets a synthetic module of that module's exports.
* An ES module that calls `require` (TypeScript keeps `import x = require()` as such a call) gets its own `require`
  through an import of a host module.
* A non-literal specifier refuses the program.

tests/modules.rs passes all 9 programs of js/corpus-modules against node.

**Step 3, compile-time half.** js/lower/src/compile.rs compiles a built tree with Boa's `ByteCompiler`
(`Script::codeblock`, natively). It reads each code block through the patch's read-only `CodeBlock::instruction_plan`,
`handler_plan` and `functions`. tests/compiled.rs compiles all 181 corpus programs twice, in fresh realms, and checks
that the plans are equal; this is the native half of the agreement guard. Totals:

* 1,669 code blocks and 116,630 instructions;
* 139 distinct opcodes across the corpus, at most 68 in one program (41 in control/01-if-else).

**What the substitution changes in the kernel.** Static reach was measured over control/01-if-else's lowered
kernel, with uorx-lower's reach rule (callees, dispatch candidates, statics); the analysis gives 68,994 functions,
against uorx-lower's own count of 68,976. Each of the following roots reaches 68,894 of them:

* `Context::run` alone;
* the 41 `operation` instances the program's code blocks use, alone;
* `ContextBuilder::build` (realm creation) alone.

Cutting `Context::run` out entirely removes 5 functions. The reasons are structural:

* Realm creation stores a pointer to every intrinsic's native function in a static.
* `Call`, `GetPropertyByName` and the other operations reach `JsObject::call`, `JsObject::construct` and the
  internal methods, which dispatch through those pointers.

So threaded code makes a program's control flow the kernel's own: per-instruction decode and table dispatch go away,
and the kernel takes fewer steps. It does not by itself shrink the reachable kernel. Shrinking it needs a realm that
installs only the intrinsics a program can reach, or call sites whose dispatch candidates are narrowed to the
functions the program can actually hold. Both are whole-program analyses over the intake, separate from step 3.

**Steps 3–4, threaded code and the `Context::run` hook.** The boa_engine patch adds `vm::threaded`:

* `vm::threaded::handlers::<Opcode>(context, pc)` is, for each opcode, the interpreter's own handler named
  statically. It decodes the operands from the frame's bytecode, sets `pc` past the instruction and runs the
  opcode's `operation`.
* A `Threaded` table maps a code block's bytecode to a compiled `Block`.
* `Context::set_threaded` installs a table.

With a table installed, `Context::run` runs the current frame's block while it has one. A frame with no block falls
back to the interpreter, one instruction at a time; that covers code made at run time by `eval`, `Function` and
`JSON.parse`.

js/lower/threaded (uorx-js-threaded) produces the blocks. Its build.rs compiles every corpus program natively
(`uorx_js_lower::compile::plan`) and writes Rust for it. Each code block becomes one function: a loop over a `match`
on the frame's `pc`, with one arm per instruction that calls that opcode's handler with the instruction's address as
a constant. A block returns to `Context::run` when the frame changes (a call, a return or a throw) or when the run
ends. rustc compiles the blocks like any Rust, so the Rust intake lowers them with no change to the lowering.

Operands are still decoded from the bytecode at run time. Making them constants needs Boa's operand types public, a
later patch.

The agreement guard is tests/agreement.rs, which runs each of the 181 programs with the blocks and with the
interpreter alone and requires the same outcome (natively now; at width 1 once the lazy runner lands). It also
requires that every instruction ran in a block, except in json/06-parse-reviver, whose `JSON.parse` compiles code at
run time (51 instructions interpreted).

Across the corpus the blocks ran 913,984 instructions natively: median 1,200 per program, at most 432,842
(functions/14-recursion-deep). Executed-function counts per program wait on the width-1 runs.
