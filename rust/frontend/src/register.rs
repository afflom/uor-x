//! The Rust register (docs/completeness.md C1): every construct a Rust
//! package's MIR can contain, each with its lowering status.
//!
//! The constructs are rustc's own, at the pinned toolchain
//! ([`crate::mir::spec::TOOLCHAIN`]):
//!
//! * MIR's kinds, `crate::mir::spec` (generated from rustc's `mir/syntax.rs`);
//! * core's intrinsics, `crate::mir::intrinsics` (every `#[rustc_intrinsic]`
//!   of `core::intrinsics` and its modules; the `simd` ones are C13's);
//! * rustc's lang items, `crate::mir::lang_items` (`language_item_table!`).
//!
//! The last two are written by `uorx-mir register-gen`
//! ([`crate::register_gen`]). Each enum is matched below exhaustively, with
//! no wildcard arm, so a construct a new toolchain adds fails the build until
//! it is registered here. `uorx-mir register` prints the register as JSON,
//! and `uorx-mir register --markdown` as `rust/REGISTER.md`.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use crate::mir::intrinsics::Intrinsic;
use crate::mir::lang_items::LangItem;
use crate::mir::spec::{
    MirAggregateKind, MirAssertKind, MirBinOp, MirBorrowKind, MirCastKind,
    MirNonDivergingIntrinsic, MirOperand, MirProjectionElem, MirRuntimeChecks, MirRvalue,
    MirStatementKind, MirTerminatorKind, MirUnOp, TOOLCHAIN,
};

/// A construct's lowering status.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// Not lowered to lane rules yet.
    Open,
    /// Not lowered to lane rules, for the reason given: what the lane language or the test harness lacks for it.
    OpenBecause(&'static str),
    /// rustc's own documentation or source says the construct cannot occur in
    /// the MIR uor-x reads, or uor-x's plan (docs/plan.md) excludes it; the
    /// reason cites which.
    NotApplicable(&'static str),
    /// Lowered by the named lowering function (C3).
    Lowered(&'static str),
}

impl Status {
    /// Every status's name, in the order the register's totals show them.
    pub const NAMES: &[&str] = &["open", "not applicable", "lowered"];

    /// The status's name, one of [`Status::NAMES`].
    pub fn name(self) -> &'static str {
        match self {
            Status::Open | Status::OpenBecause(_) => Status::NAMES[0],
            Status::NotApplicable(_) => Status::NAMES[1],
            Status::Lowered(_) => Status::NAMES[2],
        }
    }

    /// The reason a construct does not apply, or the function that lowers it.
    pub fn detail(self) -> Option<&'static str> {
        match self {
            Status::Open => None,
            Status::OpenBecause(reason) | Status::NotApplicable(reason) => Some(reason),
            Status::Lowered(function) => Some(function),
        }
    }
}

/// The source of MIR's kinds.
pub const MIR: &str = "rustc_middle::mir";
/// The source of the lang items.
pub const LANG_ITEMS: &str = "rustc_hir::LangItem";

/// The MIR uor-x reads. The frontend's `src/dump.rs` dumps each body before
/// `ElaborateBoxDerefs`, and rustc 1.97.1's
/// `rustc_mir_transform::run_analysis_to_runtime_passes` runs
/// `CleanupPostBorrowck` (entering `AnalysisPhase::PostCleanup`) and then
/// `ElaborateDrops` before it. The lowering (`uorx-intake`, the functions the
/// lowered rows name) reads optimized MIR, later still (`optimized!`), so a
/// row this phase rules out is ruled out for both; the rows that cite
/// `optimized!()` are ruled out for the lowering's MIR.
macro_rules! phase {
    () => {
        "uor-x reads MIR before ElaborateBoxDerefs (src/dump.rs), which rustc runs after \
         CleanupPostBorrowck (entering AnalysisPhase::PostCleanup) and ElaborateDrops"
    };
}

/// A kind whose rustc doc comment says "Disallowed after drop elaboration."
/// and which `AnalysisPhase::PostCleanup`'s doc comment lists as disallowed.
macro_rules! na {
    ($kind:literal) => {
        Status::NotApplicable(concat!(
            "rustc_middle::mir::",
            $kind,
            ": \"Disallowed after drop elaboration.\", and AnalysisPhase::PostCleanup: \
             \"Beginning in this phase, the following variants are disallowed: ... ",
            $kind,
            "\"; ",
            phase!()
        ))
    };
}

/// `BorrowKind::Fake`, which `AnalysisPhase::PostCleanup`'s doc comment lists
/// as disallowed.
const FAKE_BORROW: &str = concat!(
    "rustc_middle::mir::AnalysisPhase::PostCleanup: \"Beginning in this phase, the following variants \
     are disallowed: ... Rvalue::Ref with BorrowKind::Fake\" (BorrowKind::Fake: \"An immutable, \
     aliasable borrow that is discarded after borrow-checking\"); ",
    phase!()
);

/// The functions of uor-x's Rust lowering (`rust/intake/src/lower/body.rs`, docs/completeness.md C3) that lower
/// the rows marked lowered: rustc's monomorphic MIR from rustc_public (`uorx-intake`) to lane rules.
const LOWER_STATEMENT: &str = "uorx_intake::lower::body::statement";
const LOWER_TERMINATOR: &str = "uorx_intake::lower::body::terminator";
const LOWER_ASSIGN: &str = "uorx_intake::lower::body::assign";
const LOWER_OPERAND_KIND: &str = "uorx_intake::lower::body::operand_kind";
const LOWER_PLACE: &str = "uorx_intake::lower::body::place";
/// An intrinsic with a fallback body: the call of its body (rustc's own MIR for it).
const LOWER_CALL: &str = "uorx_intake::lower::body::call";
/// An intrinsic without one: its lane statements.
const LOWER_INTRINSIC: &str = "uorx_intake::lower::body::intrinsic";

/// The MIR the lowering reads (see `phase!`): `uorx-intake` takes each
/// instance's body from rustc_public's `Instance::body`, which is
/// `tcx.instance_mir`: optimized MIR
/// (`MirPhase::Runtime(RuntimePhase::Optimized)`), after
/// `rustc_mir_transform::run_runtime_lowering_passes` and
/// `run_runtime_cleanup_passes`.
macro_rules! optimized {
    () => {
        "uorx-intake reads each instance's optimized MIR (rustc_public's Instance::body, tcx.instance_mir; \
         rust/intake/src/driver/collect.rs)"
    };
}

/// An intrinsic `rustc_mir_transform::lower_intrinsics::LowerIntrinsics` replaces.
const LOWER_INTRINSICS: &str = concat!(
    "rustc_mir_transform::lower_intrinsics::LowerIntrinsics, a pass of run_runtime_cleanup_passes, replaces every \
     call of it with MIR statements (an assignment, an Assume, a CopyNonOverlapping, a Goto or Unreachable); ",
    optimized!()
);

/// `write_via_move`, which MIR building lowers.
const WRITE_VIA_MOVE: &str = "rustc_mir_build::builder::expr::into: \"`write_via_move(ptr, val)` becomes `*ptr = val` \
     but without any dropping\" as the MIR is built, so no MIR calls it";

/// An intrinsic only const evaluation implements.
const COMPILE_TIME: &str = concat!(
    "core::intrinsics: \"this can only be called at compile-time as backends do not have an implementation for \
     it\" (offset_of, field_offset: \"should only appear in constants or inline const blocks\"); its stable \
     caller wraps it in a const block, and rustc_codegen_ssa::mir::intrinsic rejects a runtime call of a nullary \
     one (\"Nullary intrinsic {name} must be called in a const block\"); ",
    optimized!()
);

/// `const_eval_select`, which optimized MIR has resolved.
const CONST_EVAL_SELECT: &str = concat!(
    "rustc_mir_transform::inner_optimized_mir runs remap_mir_for_const_eval_select(.., Constness::NotConst), which \
     turns every call of it into a call of its runtime function; ",
    optimized!()
);

/// A transcendental float function in a format libm has no function for (f16, f128): the lane language has none.
const TRANSCENDENTAL: &str = "libm (compiler_builtins' libm_math, whose functions the f32 and f64 forms call, as \
     the target does) has no function for this format, and the lane language has no operation for it \
     (lanes/src/Ops.lex.tex): it needs an Op1 (sin, cos, exp, exp2, ln, log10, log2) or Op2 (pow) on every float \
     format whose result is the correctly rounded (round to nearest, ties to even) value of the real function, with a \
     canonical NaN, so its bits are a function of its operands at every width; core leaves the precision \
     unspecified";

/// The `f128` number-preferring minimum and maximum: lowered as the other formats' are, but not buildable on the
/// intake's target.
const NO_F128_NUMBER_BUILD: &str = "lowered by calling its fallback body, as for f16, f32 and f64 (checked at width \
     1 by rust/intake/tests/intrinsics), but no test can reach it: LLVM's wasm32 backend, the intake's target \
     (wasm32-wasip1), crashes selecting llvm.minimumnum.f128 and llvm.maximumnum.f128, so a crate calling it does not \
     build there";

/// A C-variadic function's argument list.
const VARIADIC: &str = "reached only from a C-variadic function (`...`), whose VaList is laid out by the target's \
     C ABI (a register save area and an overflow area); the lane calling convention (one register per argument) \
     has no counterpart, so it needs a lane construct for a variadic argument list";

/// The intrinsics that end the process.
const ENDS_PROCESS: &str = "lowered (the lane ends as terminated, as the raiser does under Unwind::Terminate), but \
     no test can check it against cargo test: it ends the test executable (SIGABRT, SIGTRAP), so libtest reports \
     no outcome for it";

/// A GPU target's intrinsic.
const GPU: &str = "a GPU kernel's (amdgpu, nvptx) memory or dispatch packet: it needs a lane construct for memory \
     shared by the lanes of one workgroup (sized at launch) and for the dispatch's parameters; the lane machine has \
     neither";

/// A scalable vector's intrinsic.
const SCALABLE: &str = "a scalable vector (#[rustc_scalable_vector], SVE) has a size that is a run-time multiple \
     of the hardware's vscale; every lane type has a size fixed by its layout, so it needs a lane construct for a \
     value whose size the host gives at run time";

/// Enzyme's automatic differentiation.
const AUTODIFF: &str = "rustc_codegen_llvm replaces it with the derivative Enzyme computes from the function's LLVM \
     IR (-Zautodiff, a toolchain built with Enzyme); the derivative is made from LLVM IR, not MIR, and the pinned \
     toolchain has no Enzyme, so there is no MIR to lower and no cargo test outcome";

/// GPU offload.
const OFFLOAD: &str = "rustc_codegen_llvm's gpu_offload maps the function's arguments to a device and launches it \
     there (-Zoffload); it needs a lane construct for a kernel launch on another device, which the lane machine \
     does not have";

/// `rustc_peek`.
const PEEK: &str = "a marker for rustc_mir_dataflow's own tests (\"This intrinsic should not be used outside of the \
     compiler\"): neither rustc_codegen_ssa nor rustc_codegen_llvm implements it, so a call fails to build and \
     cargo test gives no outcome to check a lowering against";

/// Inline assembly.
const INLINE_ASM: &str = "docs/plan.md, Thesis: \"The rules do not name a lane width ... The same κ runs at the full \
     width of whatever host opens it\" (wasm v128, x86, ARM, a GPU). An asm! block is one target's machine code, \
     which no lane rule can carry and still run on every host";

/// Coroutine states after `StateTransform`.
const STATE_TRANSFORM: &str = concat!(
    "rustc_middle::mir::RuntimePhase::Initial: \"beginning with this phase, the following variants are \
     disallowed: TerminatorKind::Yield, TerminatorKind::CoroutineDrop\" (StateTransform has made each coroutine \
     its state machine); ",
    optimized!()
);

/// `BackwardIncompatibleDropHint`.
const DROP_HINT: &str = concat!(
    "rustc_mir_transform::cleanup_post_borrowck::CleanupPostBorrowck replaces it with Nop (\"semantically \
     equivalent to Nop\"; \"the only use case of this statement is for linting\"); ",
    optimized!()
);

/// A row of the register.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Row {
    /// The construct: `Enum::Variant` for a MIR kind or a lang item, the
    /// item's path for an intrinsic.
    pub path: &'static str,
    /// Where it comes from: [`MIR`], an intrinsic's module or [`LANG_ITEMS`].
    pub source: &'static str,
    pub status: Status,
}

fn rows_of<K: Copy>(
    all: &[K],
    path: fn(K) -> &'static str,
    source: fn(K) -> &'static str,
    status: fn(K) -> Status,
) -> impl Iterator<Item = Row> + '_ {
    all.iter().map(move |&k| Row {
        path: path(k),
        source: source(k),
        status: status(k),
    })
}

/// Every construct, in its enum's order: MIR's kinds, the intrinsics, the
/// lang items.
pub fn rows() -> Vec<Row> {
    fn mir<K>(_: K) -> &'static str {
        MIR
    }
    let mut rows = Vec::new();
    rows.extend(rows_of(
        MirStatementKind::ALL,
        MirStatementKind::path,
        mir,
        statement,
    ));
    rows.extend(rows_of(
        MirNonDivergingIntrinsic::ALL,
        MirNonDivergingIntrinsic::path,
        mir,
        non_diverging_intrinsic,
    ));
    rows.extend(rows_of(
        MirTerminatorKind::ALL,
        MirTerminatorKind::path,
        mir,
        terminator,
    ));
    rows.extend(rows_of(MirRvalue::ALL, MirRvalue::path, mir, rvalue));
    rows.extend(rows_of(MirOperand::ALL, MirOperand::path, mir, operand));
    rows.extend(rows_of(
        MirProjectionElem::ALL,
        MirProjectionElem::path,
        mir,
        projection,
    ));
    rows.extend(rows_of(
        MirBorrowKind::ALL,
        MirBorrowKind::path,
        mir,
        borrow,
    ));
    rows.extend(rows_of(MirCastKind::ALL, MirCastKind::path, mir, cast));
    rows.extend(rows_of(
        MirAggregateKind::ALL,
        MirAggregateKind::path,
        mir,
        aggregate,
    ));
    rows.extend(rows_of(MirBinOp::ALL, MirBinOp::path, mir, bin_op));
    rows.extend(rows_of(MirUnOp::ALL, MirUnOp::path, mir, un_op));
    rows.extend(rows_of(
        MirRuntimeChecks::ALL,
        MirRuntimeChecks::path,
        mir,
        runtime_checks,
    ));
    rows.extend(rows_of(
        MirAssertKind::ALL,
        MirAssertKind::path,
        mir,
        assert,
    ));
    rows.extend(rows_of(
        Intrinsic::ALL,
        Intrinsic::path,
        Intrinsic::module,
        intrinsic,
    ));
    rows.extend(rows_of(
        LangItem::ALL,
        LangItem::path,
        |_| LANG_ITEMS,
        lang_item,
    ));
    rows
}

/// The register's totals: per source (in the rows' order), the count of
/// each status (in [`Status::NAMES`]'s order).
pub fn totals(rows: &[Row]) -> Vec<(&'static str, Vec<usize>)> {
    let mut order: Vec<&'static str> = Vec::new();
    let mut counts: BTreeMap<&'static str, Vec<usize>> = BTreeMap::new();
    for r in rows {
        let c = counts.entry(r.source).or_insert_with(|| {
            order.push(r.source);
            vec![0; Status::NAMES.len()]
        });
        let i = Status::NAMES
            .iter()
            .position(|n| *n == r.status.name())
            .expect("a status in NAMES");
        c[i] += 1;
    }
    order
        .into_iter()
        .map(|s| (s, counts.remove(s).unwrap_or_default()))
        .collect()
}

/// The register as JSON: the toolchain, and per construct its path, source
/// and status (with the reason or the lowering function).
pub fn json() -> String {
    let rows: Vec<serde_json::Value> = rows()
        .into_iter()
        .map(|r| {
            let mut row = serde_json::json!({ "path": r.path, "source": r.source, "status": r.status.name() });
            match r.status {
                Status::Open => {}
                Status::OpenBecause(reason) | Status::NotApplicable(reason) => row["reason"] = reason.into(),
                Status::Lowered(function) => row["lowering"] = function.into(),
            }
            row
        })
        .collect();
    serde_json::to_string_pretty(&serde_json::json!({ "toolchain": TOOLCHAIN, "rows": rows }))
        .expect("the register serialises")
}

/// The register as `rust/REGISTER.md`.
pub fn markdown() -> String {
    let rows = rows();
    let mut out = String::new();
    let _ = writeln!(
        out,
        "<!-- Generated by `cargo run --quiet -- register --markdown > ../REGISTER.md` in rust/frontend \
         (`uorx-mir register --markdown`). Do not edit. -->"
    );
    let _ = writeln!(out);
    let _ = writeln!(out, "# The Rust register");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "Every construct a Rust package's MIR can contain at toolchain {TOOLCHAIN}, each with its lowering \
         status (docs/completeness.md C1). The constructs come from rustc's own sources: MIR's kinds \
         (`rust/frontend/src/mir/spec.rs`, from `mir/syntax.rs`), core's intrinsics \
         (`rust/frontend/src/mir/intrinsics.rs`, every `#[rustc_intrinsic]` of `core::intrinsics` and its \
         modules) and rustc's lang items (`rust/frontend/src/mir/lang_items.rs`, from `language_item_table!`). \
         `rust/frontend/src/register.rs` matches every kind exhaustively, so the build fails on an \
         unregistered construct. A construct is open until it lowers to lane rules (an open row with a reason \
         says what it waits on); it is not applicable only where rustc's own documentation or source says it \
         cannot occur in the MIR uor-x reads, or docs/plan.md excludes it. A row is lowered once a test \
         package (`rust/intake/tests/packages.rs`) reaches it and gives cargo test's outcome at width 1."
    );
    let _ = writeln!(out);
    let _ = writeln!(out, "## Totals");
    let _ = writeln!(out);
    let _ = write!(out, "| Source |");
    for n in Status::NAMES {
        let _ = write!(out, " {n} |");
    }
    let _ = writeln!(out, " total |");
    let _ = write!(out, "|---|");
    for _ in Status::NAMES {
        let _ = write!(out, "---:|");
    }
    let _ = writeln!(out, "---:|");
    let totals = totals(&rows);
    let mut sum = vec![0; Status::NAMES.len()];
    for (source, counts) in &totals {
        let _ = write!(out, "| `{source}` |");
        for (i, c) in counts.iter().enumerate() {
            sum[i] += c;
            let _ = write!(out, " {c} |");
        }
        let _ = writeln!(out, " {} |", counts.iter().sum::<usize>());
    }
    let _ = write!(out, "| **total** |");
    for c in &sum {
        let _ = write!(out, " **{c}** |");
    }
    let _ = writeln!(out, " **{}** |", sum.iter().sum::<usize>());
    let _ = writeln!(out);
    let _ = writeln!(out, "## Constructs");
    let _ = writeln!(out);
    let _ = writeln!(out, "| Construct | Source | Status | Reason or lowering |");
    let _ = writeln!(out, "|---|---|---|---|");
    for r in &rows {
        let _ = writeln!(
            out,
            "| `{}` | `{}` | {} | {} |",
            r.path,
            r.source,
            r.status.name(),
            r.status.detail().unwrap_or("")
        );
    }
    out
}

// The statuses, one arm per construct and no wildcard: a construct the
// generated enums gain is a build error here until it is registered.

fn statement(k: MirStatementKind) -> Status {
    use MirStatementKind as K;
    match k {
        K::Assign => Status::Lowered(LOWER_STATEMENT),
        K::FakeRead => na!("StatementKind::FakeRead"),
        K::SetDiscriminant => Status::Lowered(LOWER_STATEMENT),
        K::StorageLive => Status::Lowered(LOWER_STATEMENT),
        K::StorageDead => Status::Lowered(LOWER_STATEMENT),
        K::PlaceMention => Status::Lowered(LOWER_STATEMENT),
        K::AscribeUserType => na!("StatementKind::AscribeUserType"),
        K::Coverage => Status::Lowered(LOWER_STATEMENT),
        K::Intrinsic => Status::Lowered(LOWER_STATEMENT),
        K::ConstEvalCounter => Status::Lowered(LOWER_STATEMENT),
        K::Nop => Status::Lowered(LOWER_STATEMENT),
        K::BackwardIncompatibleDropHint => Status::NotApplicable(DROP_HINT),
    }
}

fn non_diverging_intrinsic(k: MirNonDivergingIntrinsic) -> Status {
    use MirNonDivergingIntrinsic as K;
    match k {
        K::Assume => Status::Lowered(LOWER_STATEMENT),
        K::CopyNonOverlapping => Status::Lowered(LOWER_STATEMENT),
    }
}

fn terminator(k: MirTerminatorKind) -> Status {
    use MirTerminatorKind as K;
    match k {
        K::Goto => Status::Lowered(LOWER_TERMINATOR),
        K::SwitchInt => Status::Lowered(LOWER_TERMINATOR),
        K::UnwindResume => Status::Lowered(LOWER_TERMINATOR),
        K::UnwindTerminate => Status::Lowered(LOWER_TERMINATOR),
        K::Return => Status::Lowered(LOWER_TERMINATOR),
        K::Unreachable => Status::Lowered(LOWER_TERMINATOR),
        K::Drop => Status::Lowered(LOWER_TERMINATOR),
        K::Call => Status::Lowered(LOWER_TERMINATOR),
        K::TailCall => Status::Lowered(LOWER_TERMINATOR),
        K::Assert => Status::Lowered(LOWER_TERMINATOR),
        K::Yield => Status::NotApplicable(STATE_TRANSFORM),
        K::CoroutineDrop => Status::NotApplicable(STATE_TRANSFORM),
        K::FalseEdge => na!("TerminatorKind::FalseEdge"),
        K::FalseUnwind => na!("TerminatorKind::FalseUnwind"),
        K::InlineAsm => Status::NotApplicable(INLINE_ASM),
    }
}

fn rvalue(k: MirRvalue) -> Status {
    use MirRvalue as K;
    match k {
        K::Use => Status::Lowered(LOWER_ASSIGN),
        K::Repeat => Status::Lowered(LOWER_ASSIGN),
        K::Ref => Status::Lowered(LOWER_ASSIGN),
        K::ThreadLocalRef => Status::Lowered(LOWER_ASSIGN),
        K::RawPtr => Status::Lowered(LOWER_ASSIGN),
        K::Cast => Status::Lowered(LOWER_ASSIGN),
        K::BinaryOp => Status::Lowered(LOWER_ASSIGN),
        K::UnaryOp => Status::Lowered(LOWER_ASSIGN),
        K::Discriminant => Status::Lowered(LOWER_ASSIGN),
        K::Aggregate => Status::Lowered(LOWER_ASSIGN),
        K::CopyForDeref => Status::Lowered(LOWER_ASSIGN),
        K::WrapUnsafeBinder => Status::Lowered(LOWER_ASSIGN),
        K::Reborrow => Status::Lowered(LOWER_ASSIGN),
    }
}

fn operand(k: MirOperand) -> Status {
    use MirOperand as K;
    match k {
        K::Copy => Status::Lowered(LOWER_OPERAND_KIND),
        K::Move => Status::Lowered(LOWER_OPERAND_KIND),
        K::Constant => Status::Lowered(LOWER_OPERAND_KIND),
        K::RuntimeChecks => Status::Lowered(LOWER_OPERAND_KIND),
    }
}

fn projection(k: MirProjectionElem) -> Status {
    use MirProjectionElem as K;
    match k {
        K::Deref => Status::Lowered(LOWER_PLACE),
        K::Field => Status::Lowered(LOWER_PLACE),
        K::Index => Status::Lowered(LOWER_PLACE),
        K::ConstantIndex => Status::Lowered(LOWER_PLACE),
        K::Subslice => Status::Lowered(LOWER_PLACE),
        K::Downcast => Status::Lowered(LOWER_PLACE),
        K::OpaqueCast => Status::Lowered(LOWER_PLACE),
        K::UnwrapUnsafeBinder => Status::Lowered(LOWER_PLACE),
    }
}

fn borrow(k: MirBorrowKind) -> Status {
    use MirBorrowKind as K;
    match k {
        K::Shared => Status::Lowered(LOWER_ASSIGN),
        K::Fake => Status::NotApplicable(FAKE_BORROW),
        K::Mut => Status::Lowered(LOWER_ASSIGN),
    }
}

fn cast(k: MirCastKind) -> Status {
    use MirCastKind as K;
    match k {
        K::PointerExposeProvenance => Status::Lowered(LOWER_ASSIGN),
        K::PointerWithExposedProvenance => Status::Lowered(LOWER_ASSIGN),
        K::PointerCoercion => Status::Lowered(LOWER_ASSIGN),
        K::IntToInt => Status::Lowered(LOWER_ASSIGN),
        K::FloatToInt => Status::Lowered(LOWER_ASSIGN),
        K::FloatToFloat => Status::Lowered(LOWER_ASSIGN),
        K::IntToFloat => Status::Lowered(LOWER_ASSIGN),
        K::PtrToPtr => Status::Lowered(LOWER_ASSIGN),
        K::FnPtrToPtr => Status::Lowered(LOWER_ASSIGN),
        K::Transmute => Status::Lowered(LOWER_ASSIGN),
        K::Subtype => Status::Lowered(LOWER_ASSIGN),
    }
}

fn aggregate(k: MirAggregateKind) -> Status {
    use MirAggregateKind as K;
    match k {
        K::Array => Status::Lowered(LOWER_ASSIGN),
        K::Tuple => Status::Lowered(LOWER_ASSIGN),
        K::Adt => Status::Lowered(LOWER_ASSIGN),
        K::Closure => Status::Lowered(LOWER_ASSIGN),
        K::Coroutine => Status::Lowered(LOWER_ASSIGN),
        K::CoroutineClosure => Status::Lowered(LOWER_ASSIGN),
        K::RawPtr => Status::Lowered(LOWER_ASSIGN),
    }
}

fn bin_op(k: MirBinOp) -> Status {
    use MirBinOp as K;
    match k {
        K::Add => Status::Lowered(LOWER_ASSIGN),
        K::AddUnchecked => Status::Lowered(LOWER_ASSIGN),
        K::AddWithOverflow => Status::Lowered(LOWER_ASSIGN),
        K::Sub => Status::Lowered(LOWER_ASSIGN),
        K::SubUnchecked => Status::Lowered(LOWER_ASSIGN),
        K::SubWithOverflow => Status::Lowered(LOWER_ASSIGN),
        K::Mul => Status::Lowered(LOWER_ASSIGN),
        K::MulUnchecked => Status::Lowered(LOWER_ASSIGN),
        K::MulWithOverflow => Status::Lowered(LOWER_ASSIGN),
        K::Div => Status::Lowered(LOWER_ASSIGN),
        K::Rem => Status::Lowered(LOWER_ASSIGN),
        K::BitXor => Status::Lowered(LOWER_ASSIGN),
        K::BitAnd => Status::Lowered(LOWER_ASSIGN),
        K::BitOr => Status::Lowered(LOWER_ASSIGN),
        K::Shl => Status::Lowered(LOWER_ASSIGN),
        K::ShlUnchecked => Status::Lowered(LOWER_ASSIGN),
        K::Shr => Status::Lowered(LOWER_ASSIGN),
        K::ShrUnchecked => Status::Lowered(LOWER_ASSIGN),
        K::Eq => Status::Lowered(LOWER_ASSIGN),
        K::Lt => Status::Lowered(LOWER_ASSIGN),
        K::Le => Status::Lowered(LOWER_ASSIGN),
        K::Ne => Status::Lowered(LOWER_ASSIGN),
        K::Ge => Status::Lowered(LOWER_ASSIGN),
        K::Gt => Status::Lowered(LOWER_ASSIGN),
        K::Cmp => Status::Lowered(LOWER_ASSIGN),
        K::Offset => Status::Lowered(LOWER_ASSIGN),
    }
}

fn un_op(k: MirUnOp) -> Status {
    use MirUnOp as K;
    match k {
        K::Not => Status::Lowered(LOWER_ASSIGN),
        K::Neg => Status::Lowered(LOWER_ASSIGN),
        K::PtrMetadata => Status::Lowered(LOWER_ASSIGN),
    }
}

fn runtime_checks(k: MirRuntimeChecks) -> Status {
    use MirRuntimeChecks as K;
    match k {
        K::UbChecks => Status::Lowered(LOWER_OPERAND_KIND),
        K::ContractChecks => Status::Lowered(LOWER_OPERAND_KIND),
        K::OverflowChecks => Status::Lowered(LOWER_OPERAND_KIND),
    }
}

fn assert(k: MirAssertKind) -> Status {
    use MirAssertKind as K;
    match k {
        K::BoundsCheck => Status::Lowered(LOWER_TERMINATOR),
        K::Overflow => Status::Lowered(LOWER_TERMINATOR),
        K::OverflowNeg => Status::Lowered(LOWER_TERMINATOR),
        K::DivisionByZero => Status::Lowered(LOWER_TERMINATOR),
        K::RemainderByZero => Status::Lowered(LOWER_TERMINATOR),
        K::ResumedAfterReturn => Status::Lowered(LOWER_TERMINATOR),
        K::ResumedAfterPanic => Status::Lowered(LOWER_TERMINATOR),
        K::ResumedAfterDrop => Status::Lowered(LOWER_TERMINATOR),
        K::MisalignedPointerDereference => Status::Lowered(LOWER_TERMINATOR),
        K::NullPointerDereference => Status::Lowered(LOWER_TERMINATOR),
        K::InvalidEnumConstruction => Status::Lowered(LOWER_TERMINATOR),
    }
}

fn intrinsic(k: Intrinsic) -> Status {
    use Intrinsic as K;
    match k {
        K::atomic_cxchg => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_cxchgweak => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_load => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_store => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_xchg => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_xadd => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_xsub => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_and => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_nand => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_or => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_xor => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_max => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_min => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_umin => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_umax => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_fence => Status::Lowered(LOWER_INTRINSIC),
        K::atomic_singlethreadfence => Status::Lowered(LOWER_INTRINSIC),
        K::prefetch_read_data => Status::Lowered(LOWER_CALL),
        K::prefetch_write_data => Status::Lowered(LOWER_CALL),
        K::prefetch_read_instruction => Status::Lowered(LOWER_CALL),
        K::prefetch_write_instruction => Status::Lowered(LOWER_CALL),
        K::breakpoint => Status::OpenBecause(ENDS_PROCESS),
        K::rustc_peek => Status::OpenBecause(PEEK),
        K::abort => Status::Lowered(LOWER_INTRINSIC),
        K::unreachable => Status::NotApplicable(LOWER_INTRINSICS),
        K::assume => Status::NotApplicable(LOWER_INTRINSICS),
        K::cold_path => Status::Lowered(LOWER_CALL),
        K::select_unpredictable => Status::Lowered(LOWER_CALL),
        K::assert_inhabited => Status::Lowered(LOWER_INTRINSIC),
        K::assert_zero_valid => Status::Lowered(LOWER_INTRINSIC),
        K::assert_mem_uninitialized_valid => Status::Lowered(LOWER_INTRINSIC),
        K::caller_location => Status::Lowered(LOWER_INTRINSIC),
        K::forget => Status::NotApplicable(LOWER_INTRINSICS),
        K::transmute => Status::NotApplicable(LOWER_INTRINSICS),
        K::transmute_unchecked => Status::NotApplicable(LOWER_INTRINSICS),
        K::needs_drop => Status::NotApplicable(COMPILE_TIME),
        K::offset => Status::NotApplicable(LOWER_INTRINSICS),
        K::arith_offset => Status::Lowered(LOWER_INTRINSIC),
        K::slice_get_unchecked => Status::NotApplicable(LOWER_INTRINSICS),
        K::ptr_mask => Status::Lowered(LOWER_INTRINSIC),
        K::volatile_copy_nonoverlapping_memory => Status::Lowered(LOWER_INTRINSIC),
        K::volatile_copy_memory => Status::Lowered(LOWER_INTRINSIC),
        K::volatile_set_memory => Status::Lowered(LOWER_INTRINSIC),
        K::volatile_load => Status::Lowered(LOWER_INTRINSIC),
        K::volatile_store => Status::Lowered(LOWER_INTRINSIC),
        K::unaligned_volatile_load => Status::Lowered(LOWER_INTRINSIC),
        K::unaligned_volatile_store => Status::Lowered(LOWER_INTRINSIC),
        K::sqrtf16 => Status::Lowered(LOWER_INTRINSIC),
        K::sqrtf32 => Status::Lowered(LOWER_INTRINSIC),
        K::sqrtf64 => Status::Lowered(LOWER_INTRINSIC),
        K::sqrtf128 => Status::Lowered(LOWER_INTRINSIC),
        K::powif16 => Status::Lowered(LOWER_INTRINSIC),
        K::powif32 => Status::Lowered(LOWER_INTRINSIC),
        K::powif64 => Status::Lowered(LOWER_INTRINSIC),
        K::powif128 => Status::Lowered(LOWER_INTRINSIC),
        K::sinf16 => Status::OpenBecause(TRANSCENDENTAL),
        K::sinf32 => Status::Lowered(LOWER_CALL),
        K::sinf64 => Status::Lowered(LOWER_CALL),
        K::sinf128 => Status::OpenBecause(TRANSCENDENTAL),
        K::cosf16 => Status::OpenBecause(TRANSCENDENTAL),
        K::cosf32 => Status::Lowered(LOWER_CALL),
        K::cosf64 => Status::Lowered(LOWER_CALL),
        K::cosf128 => Status::OpenBecause(TRANSCENDENTAL),
        K::powf16 => Status::OpenBecause(TRANSCENDENTAL),
        K::powf32 => Status::Lowered(LOWER_CALL),
        K::powf64 => Status::Lowered(LOWER_CALL),
        K::powf128 => Status::OpenBecause(TRANSCENDENTAL),
        K::expf16 => Status::OpenBecause(TRANSCENDENTAL),
        K::expf32 => Status::Lowered(LOWER_CALL),
        K::expf64 => Status::Lowered(LOWER_CALL),
        K::expf128 => Status::OpenBecause(TRANSCENDENTAL),
        K::exp2f16 => Status::OpenBecause(TRANSCENDENTAL),
        K::exp2f32 => Status::Lowered(LOWER_CALL),
        K::exp2f64 => Status::Lowered(LOWER_CALL),
        K::exp2f128 => Status::OpenBecause(TRANSCENDENTAL),
        K::logf16 => Status::OpenBecause(TRANSCENDENTAL),
        K::logf32 => Status::Lowered(LOWER_CALL),
        K::logf64 => Status::Lowered(LOWER_CALL),
        K::logf128 => Status::OpenBecause(TRANSCENDENTAL),
        K::log10f16 => Status::OpenBecause(TRANSCENDENTAL),
        K::log10f32 => Status::Lowered(LOWER_CALL),
        K::log10f64 => Status::Lowered(LOWER_CALL),
        K::log10f128 => Status::OpenBecause(TRANSCENDENTAL),
        K::log2f16 => Status::OpenBecause(TRANSCENDENTAL),
        K::log2f32 => Status::Lowered(LOWER_CALL),
        K::log2f64 => Status::Lowered(LOWER_CALL),
        K::log2f128 => Status::OpenBecause(TRANSCENDENTAL),
        K::fmaf16 => Status::Lowered(LOWER_INTRINSIC),
        K::fmaf32 => Status::Lowered(LOWER_INTRINSIC),
        K::fmaf64 => Status::Lowered(LOWER_INTRINSIC),
        K::fmaf128 => Status::Lowered(LOWER_INTRINSIC),
        K::fmuladdf16 => Status::Lowered(LOWER_INTRINSIC),
        K::fmuladdf32 => Status::Lowered(LOWER_INTRINSIC),
        K::fmuladdf64 => Status::Lowered(LOWER_INTRINSIC),
        K::fmuladdf128 => Status::Lowered(LOWER_INTRINSIC),
        K::floorf16 => Status::Lowered(LOWER_INTRINSIC),
        K::floorf32 => Status::Lowered(LOWER_INTRINSIC),
        K::floorf64 => Status::Lowered(LOWER_INTRINSIC),
        K::floorf128 => Status::Lowered(LOWER_INTRINSIC),
        K::ceilf16 => Status::Lowered(LOWER_INTRINSIC),
        K::ceilf32 => Status::Lowered(LOWER_INTRINSIC),
        K::ceilf64 => Status::Lowered(LOWER_INTRINSIC),
        K::ceilf128 => Status::Lowered(LOWER_INTRINSIC),
        K::truncf16 => Status::Lowered(LOWER_INTRINSIC),
        K::truncf32 => Status::Lowered(LOWER_INTRINSIC),
        K::truncf64 => Status::Lowered(LOWER_INTRINSIC),
        K::truncf128 => Status::Lowered(LOWER_INTRINSIC),
        K::round_ties_even_f16 => Status::Lowered(LOWER_INTRINSIC),
        K::round_ties_even_f32 => Status::Lowered(LOWER_INTRINSIC),
        K::round_ties_even_f64 => Status::Lowered(LOWER_INTRINSIC),
        K::round_ties_even_f128 => Status::Lowered(LOWER_INTRINSIC),
        K::roundf16 => Status::Lowered(LOWER_INTRINSIC),
        K::roundf32 => Status::Lowered(LOWER_INTRINSIC),
        K::roundf64 => Status::Lowered(LOWER_INTRINSIC),
        K::roundf128 => Status::Lowered(LOWER_INTRINSIC),
        K::fadd_fast => Status::Lowered(LOWER_INTRINSIC),
        K::fsub_fast => Status::Lowered(LOWER_INTRINSIC),
        K::fmul_fast => Status::Lowered(LOWER_INTRINSIC),
        K::fdiv_fast => Status::Lowered(LOWER_INTRINSIC),
        K::frem_fast => Status::Lowered(LOWER_INTRINSIC),
        K::float_to_int_unchecked => Status::Lowered(LOWER_INTRINSIC),
        K::fadd_algebraic => Status::Lowered(LOWER_INTRINSIC),
        K::fsub_algebraic => Status::Lowered(LOWER_INTRINSIC),
        K::fmul_algebraic => Status::Lowered(LOWER_INTRINSIC),
        K::fdiv_algebraic => Status::Lowered(LOWER_INTRINSIC),
        K::frem_algebraic => Status::Lowered(LOWER_INTRINSIC),
        K::ctpop => Status::Lowered(LOWER_INTRINSIC),
        K::ctlz => Status::Lowered(LOWER_INTRINSIC),
        K::ctlz_nonzero => Status::Lowered(LOWER_INTRINSIC),
        K::cttz => Status::Lowered(LOWER_INTRINSIC),
        K::cttz_nonzero => Status::Lowered(LOWER_INTRINSIC),
        K::bswap => Status::Lowered(LOWER_INTRINSIC),
        K::bitreverse => Status::Lowered(LOWER_INTRINSIC),
        K::three_way_compare => Status::NotApplicable(LOWER_INTRINSICS),
        K::disjoint_bitor => Status::Lowered(LOWER_CALL),
        K::add_with_overflow => Status::NotApplicable(LOWER_INTRINSICS),
        K::sub_with_overflow => Status::NotApplicable(LOWER_INTRINSICS),
        K::mul_with_overflow => Status::NotApplicable(LOWER_INTRINSICS),
        K::carrying_mul_add => Status::Lowered(LOWER_CALL),
        K::exact_div => Status::Lowered(LOWER_INTRINSIC),
        K::unchecked_div => Status::NotApplicable(LOWER_INTRINSICS),
        K::unchecked_rem => Status::NotApplicable(LOWER_INTRINSICS),
        K::unchecked_shl => Status::NotApplicable(LOWER_INTRINSICS),
        K::unchecked_shr => Status::NotApplicable(LOWER_INTRINSICS),
        K::unchecked_add => Status::NotApplicable(LOWER_INTRINSICS),
        K::unchecked_sub => Status::NotApplicable(LOWER_INTRINSICS),
        K::unchecked_mul => Status::NotApplicable(LOWER_INTRINSICS),
        K::rotate_left => Status::Lowered(LOWER_CALL),
        K::rotate_right => Status::Lowered(LOWER_CALL),
        K::wrapping_add => Status::NotApplicable(LOWER_INTRINSICS),
        K::wrapping_sub => Status::NotApplicable(LOWER_INTRINSICS),
        K::wrapping_mul => Status::NotApplicable(LOWER_INTRINSICS),
        K::saturating_add => Status::Lowered(LOWER_INTRINSIC),
        K::saturating_sub => Status::Lowered(LOWER_INTRINSIC),
        K::unchecked_funnel_shl => Status::Lowered(LOWER_CALL),
        K::unchecked_funnel_shr => Status::Lowered(LOWER_CALL),
        K::carryless_mul => Status::Lowered(LOWER_CALL),
        K::read_via_copy => Status::NotApplicable(LOWER_INTRINSICS),
        K::write_via_move => Status::NotApplicable(WRITE_VIA_MOVE),
        K::discriminant_value => Status::NotApplicable(LOWER_INTRINSICS),
        K::catch_unwind => Status::Lowered(LOWER_INTRINSIC),
        K::nontemporal_store => Status::Lowered(LOWER_INTRINSIC),
        K::ptr_offset_from => Status::Lowered(LOWER_INTRINSIC),
        K::ptr_offset_from_unsigned => Status::Lowered(LOWER_INTRINSIC),
        K::ptr_guaranteed_cmp => Status::Lowered(LOWER_CALL),
        K::raw_eq => Status::Lowered(LOWER_INTRINSIC),
        K::compare_bytes => Status::Lowered(LOWER_INTRINSIC),
        K::black_box => Status::Lowered(LOWER_INTRINSIC),
        K::const_eval_select => Status::NotApplicable(CONST_EVAL_SELECT),
        K::is_val_statically_known => Status::Lowered(LOWER_CALL),
        K::typed_swap_nonoverlapping => Status::Lowered(LOWER_CALL),
        K::ub_checks => Status::NotApplicable(LOWER_INTRINSICS),
        K::overflow_checks => Status::NotApplicable(LOWER_INTRINSICS),
        K::const_allocate => Status::Lowered(LOWER_CALL),
        K::const_deallocate => Status::Lowered(LOWER_CALL),
        K::const_make_global => Status::Lowered(LOWER_CALL),
        K::contract_check_requires => Status::Lowered(LOWER_CALL),
        K::contract_check_ensures => Status::Lowered(LOWER_CALL),
        K::vtable_size => Status::Lowered(LOWER_INTRINSIC),
        K::vtable_align => Status::Lowered(LOWER_INTRINSIC),
        K::size_of => Status::NotApplicable(COMPILE_TIME),
        K::align_of => Status::NotApplicable(COMPILE_TIME),
        K::offset_of => Status::NotApplicable(COMPILE_TIME),
        K::field_offset => Status::NotApplicable(COMPILE_TIME),
        K::variant_count => Status::NotApplicable(COMPILE_TIME),
        K::size_of_val => Status::Lowered(LOWER_INTRINSIC),
        K::align_of_val => Status::Lowered(LOWER_INTRINSIC),
        K::type_id_vtable => Status::Lowered(LOWER_CALL),
        K::type_of => Status::Lowered(LOWER_CALL),
        K::type_name => Status::NotApplicable(COMPILE_TIME),
        K::type_id => Status::NotApplicable(COMPILE_TIME),
        K::type_id_eq => Status::Lowered(LOWER_CALL),
        K::size_of_type_id => Status::Lowered(LOWER_CALL),
        K::aggregate_raw_ptr => Status::NotApplicable(LOWER_INTRINSICS),
        K::ptr_metadata => Status::NotApplicable(LOWER_INTRINSICS),
        K::copy_nonoverlapping => Status::NotApplicable(LOWER_INTRINSICS),
        K::copy => Status::Lowered(LOWER_INTRINSIC),
        K::write_bytes => Status::Lowered(LOWER_INTRINSIC),
        K::minimum_number_nsz_f16 => Status::Lowered(LOWER_CALL),
        K::minimum_number_nsz_f32 => Status::Lowered(LOWER_CALL),
        K::minimum_number_nsz_f64 => Status::Lowered(LOWER_CALL),
        K::minimum_number_nsz_f128 => Status::OpenBecause(NO_F128_NUMBER_BUILD),
        K::minimumf16 => Status::Lowered(LOWER_CALL),
        K::minimumf32 => Status::Lowered(LOWER_CALL),
        K::minimumf64 => Status::Lowered(LOWER_CALL),
        K::minimumf128 => Status::Lowered(LOWER_CALL),
        K::maximum_number_nsz_f16 => Status::Lowered(LOWER_CALL),
        K::maximum_number_nsz_f32 => Status::Lowered(LOWER_CALL),
        K::maximum_number_nsz_f64 => Status::Lowered(LOWER_CALL),
        K::maximum_number_nsz_f128 => Status::OpenBecause(NO_F128_NUMBER_BUILD),
        K::maximumf16 => Status::Lowered(LOWER_CALL),
        K::maximumf32 => Status::Lowered(LOWER_CALL),
        K::maximumf64 => Status::Lowered(LOWER_CALL),
        K::maximumf128 => Status::Lowered(LOWER_CALL),
        K::fabs => Status::Lowered(LOWER_INTRINSIC),
        K::copysignf16 => Status::Lowered(LOWER_INTRINSIC),
        K::copysignf32 => Status::Lowered(LOWER_INTRINSIC),
        K::copysignf64 => Status::Lowered(LOWER_INTRINSIC),
        K::copysignf128 => Status::Lowered(LOWER_INTRINSIC),
        K::autodiff => Status::OpenBecause(AUTODIFF),
        K::offload => Status::OpenBecause(OFFLOAD),
        K::va_arg => Status::OpenBecause(VARIADIC),
        K::va_copy => Status::OpenBecause(VARIADIC),
        K::va_end => Status::OpenBecause(VARIADIC),
        K::return_address => Status::Lowered(LOWER_CALL),
        K::gpu_launch_sized_workgroup_mem => Status::OpenBecause(GPU),
        K::amdgpu_dispatch_ptr => Status::OpenBecause(GPU),
        K::simd_insert => Status::Lowered(LOWER_INTRINSIC),
        K::simd_extract => Status::Lowered(LOWER_INTRINSIC),
        K::simd_insert_dyn => Status::Lowered(LOWER_INTRINSIC),
        K::simd_extract_dyn => Status::Lowered(LOWER_INTRINSIC),
        K::simd_splat => Status::Lowered(LOWER_INTRINSIC),
        K::simd_add => Status::Lowered(LOWER_INTRINSIC),
        K::simd_sub => Status::Lowered(LOWER_INTRINSIC),
        K::simd_mul => Status::Lowered(LOWER_INTRINSIC),
        K::simd_div => Status::Lowered(LOWER_INTRINSIC),
        K::simd_rem => Status::Lowered(LOWER_INTRINSIC),
        K::simd_shl => Status::Lowered(LOWER_INTRINSIC),
        K::simd_shr => Status::Lowered(LOWER_INTRINSIC),
        K::simd_funnel_shl => Status::Lowered(LOWER_INTRINSIC),
        K::simd_funnel_shr => Status::Lowered(LOWER_INTRINSIC),
        K::simd_carryless_mul => Status::Lowered(LOWER_INTRINSIC),
        K::simd_and => Status::Lowered(LOWER_INTRINSIC),
        K::simd_or => Status::Lowered(LOWER_INTRINSIC),
        K::simd_xor => Status::Lowered(LOWER_INTRINSIC),
        K::simd_cast => Status::Lowered(LOWER_INTRINSIC),
        K::simd_as => Status::Lowered(LOWER_INTRINSIC),
        K::simd_neg => Status::Lowered(LOWER_INTRINSIC),
        K::simd_fabs => Status::Lowered(LOWER_INTRINSIC),
        K::simd_minimum_number_nsz => Status::Lowered(LOWER_INTRINSIC),
        K::simd_maximum_number_nsz => Status::Lowered(LOWER_INTRINSIC),
        K::simd_eq => Status::Lowered(LOWER_INTRINSIC),
        K::simd_ne => Status::Lowered(LOWER_INTRINSIC),
        K::simd_lt => Status::Lowered(LOWER_INTRINSIC),
        K::simd_le => Status::Lowered(LOWER_INTRINSIC),
        K::simd_gt => Status::Lowered(LOWER_INTRINSIC),
        K::simd_ge => Status::Lowered(LOWER_INTRINSIC),
        K::simd_shuffle => Status::Lowered(LOWER_INTRINSIC),
        K::simd_gather => Status::Lowered(LOWER_INTRINSIC),
        K::simd_scatter => Status::Lowered(LOWER_INTRINSIC),
        K::simd_masked_load => Status::Lowered(LOWER_INTRINSIC),
        K::simd_masked_store => Status::Lowered(LOWER_INTRINSIC),
        K::simd_saturating_add => Status::Lowered(LOWER_INTRINSIC),
        K::simd_saturating_sub => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_add_ordered => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_add_unordered => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_mul_ordered => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_mul_unordered => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_all => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_any => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_max => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_min => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_and => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_or => Status::Lowered(LOWER_INTRINSIC),
        K::simd_reduce_xor => Status::Lowered(LOWER_INTRINSIC),
        K::simd_bitmask => Status::Lowered(LOWER_INTRINSIC),
        K::simd_select => Status::Lowered(LOWER_INTRINSIC),
        K::simd_select_bitmask => Status::Lowered(LOWER_INTRINSIC),
        K::simd_arith_offset => Status::Lowered(LOWER_INTRINSIC),
        K::simd_cast_ptr => Status::Lowered(LOWER_INTRINSIC),
        K::simd_expose_provenance => Status::Lowered(LOWER_INTRINSIC),
        K::simd_with_exposed_provenance => Status::Lowered(LOWER_INTRINSIC),
        K::simd_bswap => Status::Lowered(LOWER_INTRINSIC),
        K::simd_bitreverse => Status::Lowered(LOWER_INTRINSIC),
        K::simd_ctlz => Status::Lowered(LOWER_INTRINSIC),
        K::simd_ctpop => Status::Lowered(LOWER_INTRINSIC),
        K::simd_cttz => Status::Lowered(LOWER_INTRINSIC),
        K::simd_ceil => Status::Lowered(LOWER_INTRINSIC),
        K::simd_floor => Status::Lowered(LOWER_INTRINSIC),
        K::simd_round => Status::Lowered(LOWER_INTRINSIC),
        K::simd_round_ties_even => Status::Lowered(LOWER_INTRINSIC),
        K::simd_trunc => Status::Lowered(LOWER_INTRINSIC),
        K::simd_fsqrt => Status::Lowered(LOWER_INTRINSIC),
        K::simd_fma => Status::Lowered(LOWER_INTRINSIC),
        K::simd_relaxed_fma => Status::Lowered(LOWER_INTRINSIC),
        K::simd_fsin => Status::OpenBecause(TRANSCENDENTAL),
        K::simd_fcos => Status::OpenBecause(TRANSCENDENTAL),
        K::simd_fexp => Status::OpenBecause(TRANSCENDENTAL),
        K::simd_fexp2 => Status::OpenBecause(TRANSCENDENTAL),
        K::simd_flog10 => Status::OpenBecause(TRANSCENDENTAL),
        K::simd_flog2 => Status::OpenBecause(TRANSCENDENTAL),
        K::simd_flog => Status::OpenBecause(TRANSCENDENTAL),
        K::sve_tuple_create2 => Status::OpenBecause(SCALABLE),
        K::sve_tuple_create3 => Status::OpenBecause(SCALABLE),
        K::sve_tuple_create4 => Status::OpenBecause(SCALABLE),
        K::sve_tuple_get => Status::OpenBecause(SCALABLE),
        K::sve_tuple_set => Status::OpenBecause(SCALABLE),
    }
}

fn lang_item(k: LangItem) -> Status {
    use LangItem as K;
    match k {
        K::Sized => Status::Open,
        K::MetaSized => Status::Open,
        K::PointeeSized => Status::Open,
        K::Unsize => Status::Open,
        K::AlignOf => Status::Open,
        K::SizeOf => Status::Open,
        K::OffsetOf => Status::Open,
        K::StructuralPeq => Status::Open,
        K::Copy => Status::Open,
        K::Clone => Status::Open,
        K::CloneFn => Status::Open,
        K::UseCloned => Status::Open,
        K::TrivialClone => Status::Open,
        K::Sync => Status::Open,
        K::DiscriminantKind => Status::Open,
        K::Discriminant => Status::Open,
        K::PointeeTrait => Status::Open,
        K::Metadata => Status::Open,
        K::DynMetadata => Status::Open,
        K::Freeze => Status::Open,
        K::UnsafeUnpin => Status::Open,
        K::FnPtrTrait => Status::Open,
        K::FnPtrAddr => Status::Open,
        K::Drop => Status::Open,
        K::Destruct => Status::Open,
        K::AsyncDrop => Status::Open,
        K::AsyncDropInPlace => Status::Open,
        K::CoerceUnsized => Status::Open,
        K::DispatchFromDyn => Status::Open,
        K::TransmuteOpts => Status::Open,
        K::TransmuteTrait => Status::Open,
        K::Add => Status::Open,
        K::Sub => Status::Open,
        K::Mul => Status::Open,
        K::Div => Status::Open,
        K::Rem => Status::Open,
        K::Neg => Status::Open,
        K::Not => Status::Open,
        K::BitXor => Status::Open,
        K::BitAnd => Status::Open,
        K::BitOr => Status::Open,
        K::Shl => Status::Open,
        K::Shr => Status::Open,
        K::AddAssign => Status::Open,
        K::SubAssign => Status::Open,
        K::MulAssign => Status::Open,
        K::DivAssign => Status::Open,
        K::RemAssign => Status::Open,
        K::BitXorAssign => Status::Open,
        K::BitAndAssign => Status::Open,
        K::BitOrAssign => Status::Open,
        K::ShlAssign => Status::Open,
        K::ShrAssign => Status::Open,
        K::Index => Status::Open,
        K::IndexMut => Status::Open,
        K::UnsafeCell => Status::Open,
        K::UnsafePinned => Status::Open,
        K::VaArgSafe => Status::Open,
        K::VaList => Status::Open,
        K::Deref => Status::Open,
        K::DerefMut => Status::Open,
        K::DerefPure => Status::Open,
        K::DerefTarget => Status::Open,
        K::Receiver => Status::Open,
        K::ReceiverTarget => Status::Open,
        K::LegacyReceiver => Status::Open,
        K::Fn => Status::Open,
        K::FnMut => Status::Open,
        K::FnOnce => Status::Open,
        K::AsyncFn => Status::Open,
        K::AsyncFnMut => Status::Open,
        K::AsyncFnOnce => Status::Open,
        K::AsyncFnOnceOutput => Status::Open,
        K::CallOnceFuture => Status::Open,
        K::CallRefFuture => Status::Open,
        K::AsyncFnKindHelper => Status::Open,
        K::AsyncFnKindUpvars => Status::Open,
        K::FnOnceOutput => Status::Open,
        K::Iterator => Status::Open,
        K::FusedIterator => Status::Open,
        K::Future => Status::Open,
        K::FutureOutput => Status::Open,
        K::AsyncIterator => Status::Open,
        K::CoroutineState => Status::Open,
        K::Coroutine => Status::Open,
        K::CoroutineReturn => Status::Open,
        K::CoroutineYield => Status::Open,
        K::CoroutineResume => Status::Open,
        K::Unpin => Status::Open,
        K::Pin => Status::Open,
        K::OrderingEnum => Status::Open,
        K::PartialEq => Status::Open,
        K::PartialOrd => Status::Open,
        K::CVoid => Status::Open,
        K::Type => Status::Open,
        K::TypeId => Status::Open,
        K::Panic => Status::Open,
        K::PanicNounwind => Status::Open,
        K::PanicFmt => Status::Open,
        K::PanicDisplay => Status::Open,
        K::ConstPanicFmt => Status::Open,
        K::PanicBoundsCheck => Status::Open,
        K::PanicMisalignedPointerDereference => Status::Open,
        K::PanicInfo => Status::Open,
        K::PanicLocation => Status::Open,
        K::PanicImpl => Status::Open,
        K::PanicCannotUnwind => Status::Open,
        K::PanicInCleanup => Status::Open,
        K::PanicAddOverflow => Status::Open,
        K::PanicSubOverflow => Status::Open,
        K::PanicMulOverflow => Status::Open,
        K::PanicDivOverflow => Status::Open,
        K::PanicRemOverflow => Status::Open,
        K::PanicNegOverflow => Status::Open,
        K::PanicShrOverflow => Status::Open,
        K::PanicShlOverflow => Status::Open,
        K::PanicDivZero => Status::Open,
        K::PanicRemZero => Status::Open,
        K::PanicCoroutineResumed => Status::Open,
        K::PanicAsyncFnResumed => Status::Open,
        K::PanicAsyncGenFnResumed => Status::Open,
        K::PanicGenFnNone => Status::Open,
        K::PanicCoroutineResumedPanic => Status::Open,
        K::PanicAsyncFnResumedPanic => Status::Open,
        K::PanicAsyncGenFnResumedPanic => Status::Open,
        K::PanicGenFnNonePanic => Status::Open,
        K::PanicNullPointerDereference => Status::Open,
        K::PanicInvalidEnumConstruction => Status::Open,
        K::PanicCoroutineResumedDrop => Status::Open,
        K::PanicAsyncFnResumedDrop => Status::Open,
        K::PanicAsyncGenFnResumedDrop => Status::Open,
        K::PanicGenFnNoneDrop => Status::Open,
        K::BeginPanic => Status::Open,
        K::FormatArgument => Status::Open,
        K::FormatArguments => Status::Open,
        K::DropGlue => Status::Open,
        K::AllocLayout => Status::Open,
        K::Start => Status::Open,
        K::EhPersonality => Status::Open,
        K::EhCatchTypeinfo => Status::Open,
        K::CompilerMove => Status::Open,
        K::CompilerCopy => Status::Open,
        K::OwnedBox => Status::Open,
        K::GlobalAlloc => Status::Open,
        K::PhantomData => Status::Open,
        K::ManuallyDrop => Status::Open,
        K::MaybeDangling => Status::Open,
        K::BikeshedGuaranteedNoDrop => Status::Open,
        K::MaybeUninit => Status::Open,
        K::Termination => Status::Open,
        K::Try => Status::Open,
        K::Tuple => Status::Open,
        K::SliceLen => Status::Open,
        K::TryTraitFromResidual => Status::Open,
        K::TryTraitFromOutput => Status::Open,
        K::TryTraitBranch => Status::Open,
        K::TryTraitFromYeet => Status::Open,
        K::ResidualIntoTryType => Status::Open,
        K::CoercePointeeValidated => Status::Open,
        K::ConstParamTy => Status::Open,
        K::Poll => Status::Open,
        K::PollReady => Status::Open,
        K::PollPending => Status::Open,
        K::AsyncGenReady => Status::Open,
        K::AsyncGenPending => Status::Open,
        K::AsyncGenFinished => Status::Open,
        K::ResumeTy => Status::Open,
        K::GetContext => Status::Open,
        K::Context => Status::Open,
        K::FuturePoll => Status::Open,
        K::AsyncIteratorPollNext => Status::Open,
        K::IntoAsyncIterIntoIter => Status::Open,
        K::Option => Status::Open,
        K::OptionSome => Status::Open,
        K::OptionNone => Status::Open,
        K::ResultOk => Status::Open,
        K::ResultErr => Status::Open,
        K::ControlFlowContinue => Status::Open,
        K::ControlFlowBreak => Status::Open,
        K::IntoFutureIntoFuture => Status::Open,
        K::IntoIterIntoIter => Status::Open,
        K::IteratorNext => Status::Open,
        K::PinNewUnchecked => Status::Open,
        K::RangeFrom => Status::Open,
        K::RangeFull => Status::Open,
        K::RangeInclusiveStruct => Status::Open,
        K::RangeInclusiveNew => Status::Open,
        K::Range => Status::Open,
        K::RangeToInclusive => Status::Open,
        K::RangeTo => Status::Open,
        K::RangeMax => Status::Open,
        K::RangeMin => Status::Open,
        K::RangeSub => Status::Open,
        K::RangeFromCopy => Status::Open,
        K::RangeCopy => Status::Open,
        K::RangeInclusiveCopy => Status::Open,
        K::RangeToInclusiveCopy => Status::Open,
        K::String => Status::Open,
        K::CStr => Status::Open,
        K::ContractBuildCheckEnsures => Status::Open,
        K::ContractCheckRequires => Status::Open,
        K::DefaultTrait4 => Status::Open,
        K::DefaultTrait3 => Status::Open,
        K::DefaultTrait2 => Status::Open,
        K::DefaultTrait1 => Status::Open,
        K::ContractCheckEnsures => Status::Open,
        K::Reborrow => Status::Open,
        K::CoerceShared => Status::Open,
        K::FieldRepresentingType => Status::Open,
        K::Field => Status::Open,
        K::FieldBase => Status::Open,
        K::FieldType => Status::Open,
        K::FieldOffset => Status::Open,
        K::From => Status::Open,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    /// Every `ALL` entry of every enum is a row, once.
    #[test]
    fn the_register_covers_every_kind_of_every_enum() {
        let rows = rows();
        let paths: Vec<&str> = rows.iter().map(|r| r.path).collect();
        let unique: BTreeSet<&str> = paths.iter().copied().collect();
        assert_eq!(unique.len(), paths.len(), "a construct registered twice");
        let mut expected: Vec<&'static str> = Vec::new();
        expected.extend(MirStatementKind::ALL.iter().map(|k| k.path()));
        expected.extend(MirNonDivergingIntrinsic::ALL.iter().map(|k| k.path()));
        expected.extend(MirTerminatorKind::ALL.iter().map(|k| k.path()));
        expected.extend(MirRvalue::ALL.iter().map(|k| k.path()));
        expected.extend(MirOperand::ALL.iter().map(|k| k.path()));
        expected.extend(MirProjectionElem::ALL.iter().map(|k| k.path()));
        expected.extend(MirBorrowKind::ALL.iter().map(|k| k.path()));
        expected.extend(MirCastKind::ALL.iter().map(|k| k.path()));
        expected.extend(MirAggregateKind::ALL.iter().map(|k| k.path()));
        expected.extend(MirBinOp::ALL.iter().map(|k| k.path()));
        expected.extend(MirUnOp::ALL.iter().map(|k| k.path()));
        expected.extend(MirRuntimeChecks::ALL.iter().map(|k| k.path()));
        expected.extend(MirAssertKind::ALL.iter().map(|k| k.path()));
        expected.extend(Intrinsic::ALL.iter().map(|k| k.path()));
        expected.extend(LangItem::ALL.iter().map(|k| k.path()));
        assert_eq!(paths, expected);
        let total: usize = totals(&rows)
            .iter()
            .map(|(_, c)| c.iter().sum::<usize>())
            .sum();
        assert_eq!(total, rows.len());
    }

    /// The generated files are the toolchain spec.rs is.
    #[test]
    fn the_generated_sources_are_the_pinned_toolchain() {
        assert_eq!(crate::mir::intrinsics::TOOLCHAIN, TOOLCHAIN);
        assert_eq!(crate::mir::lang_items::TOOLCHAIN, TOOLCHAIN);
    }

    /// A construct is not applicable only with a reason.
    #[test]
    fn every_status_but_open_names_its_detail() {
        for r in rows() {
            match r.status {
                Status::Open => assert_eq!(r.status.detail(), None),
                _ => assert!(
                    r.status.detail().is_some_and(|d| !d.is_empty()),
                    "{}",
                    r.path
                ),
            }
        }
    }

    /// `rust/REGISTER.md` is the register as it is now.
    #[test]
    fn register_md_is_current() {
        let committed = include_str!("../../REGISTER.md");
        assert!(
            committed == markdown(),
            "rust/REGISTER.md is stale: run `cargo run --quiet -- register --markdown > ../REGISTER.md` in rust/frontend"
        );
    }
}
