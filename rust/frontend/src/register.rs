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
    /// rustc's own documentation says the construct cannot occur in the MIR
    /// uor-x reads; the reason cites it.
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
            Status::Open => Status::NAMES[0],
            Status::NotApplicable(_) => Status::NAMES[1],
            Status::Lowered(_) => Status::NAMES[2],
        }
    }

    /// The reason a construct does not apply, or the function that lowers it.
    pub fn detail(self) -> Option<&'static str> {
        match self {
            Status::Open => None,
            Status::NotApplicable(reason) => Some(reason),
            Status::Lowered(function) => Some(function),
        }
    }
}

/// The source of MIR's kinds.
pub const MIR: &str = "rustc_middle::mir";
/// The source of the lang items.
pub const LANG_ITEMS: &str = "rustc_hir::LangItem";

/// The MIR uor-x reads: `src/dump.rs` dumps each body before
/// `ElaborateBoxDerefs`, and rustc 1.97.1's
/// `rustc_mir_transform::run_analysis_to_runtime_passes` runs
/// `CleanupPostBorrowck` (entering `AnalysisPhase::PostCleanup`) and then
/// `ElaborateDrops` before it. It does not run `StateTransform`, so
/// coroutines are not lowered yet, and `RuntimePhase::Initial`'s
/// restrictions do not apply.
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
                Status::NotApplicable(reason) => row["reason"] = reason.into(),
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
         unregistered construct. A construct is open until it lowers to lane rules; it is not applicable \
         only where rustc's own documentation says it cannot occur in the MIR uor-x reads."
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
        K::BackwardIncompatibleDropHint => Status::Open,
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
        K::TailCall => Status::Open,
        K::Assert => Status::Lowered(LOWER_TERMINATOR),
        K::Yield => Status::Open,
        K::CoroutineDrop => Status::Open,
        K::FalseEdge => na!("TerminatorKind::FalseEdge"),
        K::FalseUnwind => na!("TerminatorKind::FalseUnwind"),
        K::InlineAsm => Status::Open,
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
        K::WrapUnsafeBinder => Status::Open,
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
        K::Subslice => Status::Open,
        K::Downcast => Status::Lowered(LOWER_PLACE),
        K::OpaqueCast => Status::Lowered(LOWER_PLACE),
        K::UnwrapUnsafeBinder => Status::Open,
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
        K::Coroutine => Status::Open,
        K::CoroutineClosure => Status::Open,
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
        K::atomic_cxchg => Status::Open,
        K::atomic_cxchgweak => Status::Open,
        K::atomic_load => Status::Open,
        K::atomic_store => Status::Open,
        K::atomic_xchg => Status::Open,
        K::atomic_xadd => Status::Open,
        K::atomic_xsub => Status::Open,
        K::atomic_and => Status::Open,
        K::atomic_nand => Status::Open,
        K::atomic_or => Status::Open,
        K::atomic_xor => Status::Open,
        K::atomic_max => Status::Open,
        K::atomic_min => Status::Open,
        K::atomic_umin => Status::Open,
        K::atomic_umax => Status::Open,
        K::atomic_fence => Status::Open,
        K::atomic_singlethreadfence => Status::Open,
        K::prefetch_read_data => Status::Open,
        K::prefetch_write_data => Status::Open,
        K::prefetch_read_instruction => Status::Open,
        K::prefetch_write_instruction => Status::Open,
        K::breakpoint => Status::Open,
        K::rustc_peek => Status::Open,
        K::abort => Status::Open,
        K::unreachable => Status::Open,
        K::assume => Status::Open,
        K::cold_path => Status::Lowered(LOWER_CALL),
        K::select_unpredictable => Status::Open,
        K::assert_inhabited => Status::Open,
        K::assert_zero_valid => Status::Open,
        K::assert_mem_uninitialized_valid => Status::Open,
        K::caller_location => Status::Lowered(LOWER_INTRINSIC),
        K::forget => Status::Open,
        K::transmute => Status::Open,
        K::transmute_unchecked => Status::Open,
        K::needs_drop => Status::Open,
        K::offset => Status::Open,
        K::arith_offset => Status::Open,
        K::slice_get_unchecked => Status::Open,
        K::ptr_mask => Status::Open,
        K::volatile_copy_nonoverlapping_memory => Status::Open,
        K::volatile_copy_memory => Status::Open,
        K::volatile_set_memory => Status::Open,
        K::volatile_load => Status::Open,
        K::volatile_store => Status::Open,
        K::unaligned_volatile_load => Status::Open,
        K::unaligned_volatile_store => Status::Open,
        K::sqrtf16 => Status::Open,
        K::sqrtf32 => Status::Open,
        K::sqrtf64 => Status::Open,
        K::sqrtf128 => Status::Open,
        K::powif16 => Status::Open,
        K::powif32 => Status::Open,
        K::powif64 => Status::Open,
        K::powif128 => Status::Open,
        K::sinf16 => Status::Open,
        K::sinf32 => Status::Open,
        K::sinf64 => Status::Open,
        K::sinf128 => Status::Open,
        K::cosf16 => Status::Open,
        K::cosf32 => Status::Open,
        K::cosf64 => Status::Open,
        K::cosf128 => Status::Open,
        K::powf16 => Status::Open,
        K::powf32 => Status::Open,
        K::powf64 => Status::Open,
        K::powf128 => Status::Open,
        K::expf16 => Status::Open,
        K::expf32 => Status::Open,
        K::expf64 => Status::Open,
        K::expf128 => Status::Open,
        K::exp2f16 => Status::Open,
        K::exp2f32 => Status::Open,
        K::exp2f64 => Status::Open,
        K::exp2f128 => Status::Open,
        K::logf16 => Status::Open,
        K::logf32 => Status::Open,
        K::logf64 => Status::Open,
        K::logf128 => Status::Open,
        K::log10f16 => Status::Open,
        K::log10f32 => Status::Open,
        K::log10f64 => Status::Open,
        K::log10f128 => Status::Open,
        K::log2f16 => Status::Open,
        K::log2f32 => Status::Open,
        K::log2f64 => Status::Open,
        K::log2f128 => Status::Open,
        K::fmaf16 => Status::Open,
        K::fmaf32 => Status::Open,
        K::fmaf64 => Status::Open,
        K::fmaf128 => Status::Open,
        K::fmuladdf16 => Status::Open,
        K::fmuladdf32 => Status::Open,
        K::fmuladdf64 => Status::Open,
        K::fmuladdf128 => Status::Open,
        K::floorf16 => Status::Open,
        K::floorf32 => Status::Open,
        K::floorf64 => Status::Open,
        K::floorf128 => Status::Open,
        K::ceilf16 => Status::Open,
        K::ceilf32 => Status::Open,
        K::ceilf64 => Status::Open,
        K::ceilf128 => Status::Open,
        K::truncf16 => Status::Open,
        K::truncf32 => Status::Open,
        K::truncf64 => Status::Open,
        K::truncf128 => Status::Open,
        K::round_ties_even_f16 => Status::Open,
        K::round_ties_even_f32 => Status::Open,
        K::round_ties_even_f64 => Status::Open,
        K::round_ties_even_f128 => Status::Open,
        K::roundf16 => Status::Open,
        K::roundf32 => Status::Open,
        K::roundf64 => Status::Open,
        K::roundf128 => Status::Open,
        K::fadd_fast => Status::Open,
        K::fsub_fast => Status::Open,
        K::fmul_fast => Status::Open,
        K::fdiv_fast => Status::Open,
        K::frem_fast => Status::Open,
        K::float_to_int_unchecked => Status::Open,
        K::fadd_algebraic => Status::Open,
        K::fsub_algebraic => Status::Open,
        K::fmul_algebraic => Status::Open,
        K::fdiv_algebraic => Status::Open,
        K::frem_algebraic => Status::Open,
        K::ctpop => Status::Open,
        K::ctlz => Status::Open,
        K::ctlz_nonzero => Status::Open,
        K::cttz => Status::Open,
        K::cttz_nonzero => Status::Open,
        K::bswap => Status::Open,
        K::bitreverse => Status::Open,
        K::three_way_compare => Status::Open,
        K::disjoint_bitor => Status::Open,
        K::add_with_overflow => Status::Open,
        K::sub_with_overflow => Status::Open,
        K::mul_with_overflow => Status::Open,
        K::carrying_mul_add => Status::Open,
        K::exact_div => Status::Open,
        K::unchecked_div => Status::Open,
        K::unchecked_rem => Status::Open,
        K::unchecked_shl => Status::Open,
        K::unchecked_shr => Status::Open,
        K::unchecked_add => Status::Open,
        K::unchecked_sub => Status::Open,
        K::unchecked_mul => Status::Open,
        K::rotate_left => Status::Open,
        K::rotate_right => Status::Open,
        K::wrapping_add => Status::Open,
        K::wrapping_sub => Status::Open,
        K::wrapping_mul => Status::Open,
        K::saturating_add => Status::Open,
        K::saturating_sub => Status::Open,
        K::unchecked_funnel_shl => Status::Open,
        K::unchecked_funnel_shr => Status::Open,
        K::carryless_mul => Status::Open,
        K::read_via_copy => Status::Open,
        K::write_via_move => Status::Open,
        K::discriminant_value => Status::Open,
        K::catch_unwind => Status::Open,
        K::nontemporal_store => Status::Open,
        K::ptr_offset_from => Status::Open,
        K::ptr_offset_from_unsigned => Status::Open,
        K::ptr_guaranteed_cmp => Status::Open,
        K::raw_eq => Status::Open,
        K::compare_bytes => Status::Open,
        K::black_box => Status::Open,
        K::const_eval_select => Status::Open,
        K::is_val_statically_known => Status::Open,
        K::typed_swap_nonoverlapping => Status::Open,
        K::ub_checks => Status::Open,
        K::overflow_checks => Status::Open,
        K::const_allocate => Status::Open,
        K::const_deallocate => Status::Open,
        K::const_make_global => Status::Open,
        K::contract_check_requires => Status::Open,
        K::contract_check_ensures => Status::Open,
        K::vtable_size => Status::Open,
        K::vtable_align => Status::Open,
        K::size_of => Status::Open,
        K::align_of => Status::Open,
        K::offset_of => Status::Open,
        K::field_offset => Status::Open,
        K::variant_count => Status::Open,
        K::size_of_val => Status::Open,
        K::align_of_val => Status::Open,
        K::type_id_vtable => Status::Open,
        K::type_of => Status::Open,
        K::type_name => Status::Open,
        K::type_id => Status::Open,
        K::type_id_eq => Status::Open,
        K::size_of_type_id => Status::Open,
        K::aggregate_raw_ptr => Status::Open,
        K::ptr_metadata => Status::Open,
        K::copy_nonoverlapping => Status::Open,
        K::copy => Status::Open,
        K::write_bytes => Status::Open,
        K::minimum_number_nsz_f16 => Status::Open,
        K::minimum_number_nsz_f32 => Status::Open,
        K::minimum_number_nsz_f64 => Status::Open,
        K::minimum_number_nsz_f128 => Status::Open,
        K::minimumf16 => Status::Open,
        K::minimumf32 => Status::Open,
        K::minimumf64 => Status::Open,
        K::minimumf128 => Status::Open,
        K::maximum_number_nsz_f16 => Status::Open,
        K::maximum_number_nsz_f32 => Status::Open,
        K::maximum_number_nsz_f64 => Status::Open,
        K::maximum_number_nsz_f128 => Status::Open,
        K::maximumf16 => Status::Open,
        K::maximumf32 => Status::Open,
        K::maximumf64 => Status::Open,
        K::maximumf128 => Status::Open,
        K::fabs => Status::Open,
        K::copysignf16 => Status::Open,
        K::copysignf32 => Status::Open,
        K::copysignf64 => Status::Open,
        K::copysignf128 => Status::Open,
        K::autodiff => Status::Open,
        K::offload => Status::Open,
        K::va_arg => Status::Open,
        K::va_copy => Status::Open,
        K::va_end => Status::Open,
        K::return_address => Status::Open,
        K::gpu_launch_sized_workgroup_mem => Status::Open,
        K::amdgpu_dispatch_ptr => Status::Open,
        K::simd_insert => Status::Open,
        K::simd_extract => Status::Open,
        K::simd_insert_dyn => Status::Open,
        K::simd_extract_dyn => Status::Open,
        K::simd_splat => Status::Open,
        K::simd_add => Status::Open,
        K::simd_sub => Status::Open,
        K::simd_mul => Status::Open,
        K::simd_div => Status::Open,
        K::simd_rem => Status::Open,
        K::simd_shl => Status::Open,
        K::simd_shr => Status::Open,
        K::simd_funnel_shl => Status::Open,
        K::simd_funnel_shr => Status::Open,
        K::simd_carryless_mul => Status::Open,
        K::simd_and => Status::Open,
        K::simd_or => Status::Open,
        K::simd_xor => Status::Open,
        K::simd_cast => Status::Open,
        K::simd_as => Status::Open,
        K::simd_neg => Status::Open,
        K::simd_fabs => Status::Open,
        K::simd_minimum_number_nsz => Status::Open,
        K::simd_maximum_number_nsz => Status::Open,
        K::simd_eq => Status::Open,
        K::simd_ne => Status::Open,
        K::simd_lt => Status::Open,
        K::simd_le => Status::Open,
        K::simd_gt => Status::Open,
        K::simd_ge => Status::Open,
        K::simd_shuffle => Status::Open,
        K::simd_gather => Status::Open,
        K::simd_scatter => Status::Open,
        K::simd_masked_load => Status::Open,
        K::simd_masked_store => Status::Open,
        K::simd_saturating_add => Status::Open,
        K::simd_saturating_sub => Status::Open,
        K::simd_reduce_add_ordered => Status::Open,
        K::simd_reduce_add_unordered => Status::Open,
        K::simd_reduce_mul_ordered => Status::Open,
        K::simd_reduce_mul_unordered => Status::Open,
        K::simd_reduce_all => Status::Open,
        K::simd_reduce_any => Status::Open,
        K::simd_reduce_max => Status::Open,
        K::simd_reduce_min => Status::Open,
        K::simd_reduce_and => Status::Open,
        K::simd_reduce_or => Status::Open,
        K::simd_reduce_xor => Status::Open,
        K::simd_bitmask => Status::Open,
        K::simd_select => Status::Open,
        K::simd_select_bitmask => Status::Open,
        K::simd_arith_offset => Status::Open,
        K::simd_cast_ptr => Status::Open,
        K::simd_expose_provenance => Status::Open,
        K::simd_with_exposed_provenance => Status::Open,
        K::simd_bswap => Status::Open,
        K::simd_bitreverse => Status::Open,
        K::simd_ctlz => Status::Open,
        K::simd_ctpop => Status::Open,
        K::simd_cttz => Status::Open,
        K::simd_ceil => Status::Open,
        K::simd_floor => Status::Open,
        K::simd_round => Status::Open,
        K::simd_round_ties_even => Status::Open,
        K::simd_trunc => Status::Open,
        K::simd_fsqrt => Status::Open,
        K::simd_fma => Status::Open,
        K::simd_relaxed_fma => Status::Open,
        K::simd_fsin => Status::Open,
        K::simd_fcos => Status::Open,
        K::simd_fexp => Status::Open,
        K::simd_fexp2 => Status::Open,
        K::simd_flog10 => Status::Open,
        K::simd_flog2 => Status::Open,
        K::simd_flog => Status::Open,
        K::sve_tuple_create2 => Status::Open,
        K::sve_tuple_create3 => Status::Open,
        K::sve_tuple_create4 => Status::Open,
        K::sve_tuple_get => Status::Open,
        K::sve_tuple_set => Status::Open,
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
