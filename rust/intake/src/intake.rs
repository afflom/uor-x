//! The intake: what rustc says about a package, as data (docs/completeness.md C3).
//!
//! `uorx-intake` (the rustc driver, `src/driver`) writes one [`Intake`] per compiled test or binary target: every
//! monomorphic instance reachable from the target's entry points, with its MIR body as rustc_public gives it
//! (`Instance::body`: monomorphic, constants evaluated), every call resolved to an instance, every type with
//! rustc's own layout, and every global allocation a constant points into. Nothing here is parsed from text and
//! nothing is generic: the lowering ([`crate::lower`]) reads it as it is.
//!
//! The shapes mirror rustc_public's (`rustc_public::mir`, `rustc_public::abi`), with rustc's interned handles
//! replaced by indices into the intake's own tables: [`TypeId`] into [`Intake::types`], [`InstanceId`] into
//! [`Intake::instances`], [`GlobalId`] into [`Intake::globals`].

use serde::{Deserialize, Serialize};

/// An index into [`Intake::types`].
pub type TypeId = usize;
/// An index into [`Intake::instances`].
pub type InstanceId = usize;
/// An index into [`Intake::globals`].
pub type GlobalId = usize;
/// A MIR local (`_0` is the return place, `_1..=arg_count` the arguments).
pub type Local = usize;
/// A MIR basic block's index in its body.
pub type BlockId = usize;

/// One compiled target's intake.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Intake {
    /// The crate rustc compiled.
    pub krate: String,
    /// The target tuple rustc compiled for (`x86_64-unknown-linux-gnu`): the layouts below are this target's.
    pub target: String,
    /// The target's pointer size in bytes (`MachineInfo::target_pointer_width`).
    pub pointer_bytes: u64,
    /// Whether the target is little-endian (`MachineInfo::endian`, from the target's data layout).
    pub little_endian: bool,
    /// The session's runtime checks (`Operand::RuntimeChecks`), as rustc's session answers them.
    pub checks: RuntimeChecks,
    /// Where a vtable holds its type's size and alignment, in pointers from its start
    /// (`rustc_middle::ty::COMMON_VTABLE_ENTRIES_SIZE`, `COMMON_VTABLE_ENTRIES_ALIGN`).
    pub vtable: VtableEntries,
    /// The entry points: `main` and each `#[test]`.
    pub entries: Vec<Entry>,
    pub instances: Vec<Instance>,
    pub types: Vec<Type>,
    pub globals: Vec<Global>,
    /// The package's declared imports: every foreign item (an `extern` block's function or static, in any crate of
    /// the graph) a body reaches, with its signature and ABI as rustc_public gives them (C10).
    pub imports: Vec<Import>,
    /// How a binary starts, when the target is one: the `start` lang item rustc's generated `main` calls.
    pub start: Option<Start>,
    /// The `libc` constants the import register's answers read ([`crate::imports::CONSTANTS`]), as the target's
    /// `libc` defines them.
    pub constants: std::collections::BTreeMap<String, LibcConstant>,
}

/// A binary's start, as rustc's codegen makes the C `main` (`rustc_codegen_ssa::base::maybe_create_entry_wrapper`):
/// `lang_start::<T>(main as fn() -> T, argc, argv, sigpipe)`, whose result is the process's exit status.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Start {
    /// `std::rt::lang_start::<T>` for the `main`'s return type `T`.
    pub lang_start: InstanceId,
    /// The `main` function `lang_start` is given, as a function pointer (`Instance::resolve_for_fn_ptr`).
    pub main: InstanceId,
    /// The `sigpipe` argument rustc passes (`rustc_session::config::sigpipe`, from `-Zon-broken-pipe`).
    pub sigpipe: u128,
    /// `lang_start`'s argument types: the function pointer, `argc`, `argv` and `sigpipe` (its ABI's).
    pub arg_types: Vec<TypeId>,
}

/// A foreign item a body reaches (C10): the host import it links to.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Import {
    /// The symbol it links to (its `link_name`, else its name).
    pub symbol: String,
    /// The item's own name.
    pub name: String,
    /// rustc's path of the item.
    pub path: String,
    /// The `extern` block's ABI, as rustc_public's `Abi` prints it (`C { unwind: false }`).
    pub abi: String,
    pub item: ImportItem,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum ImportItem {
    /// A foreign function, by its instance, with its declared signature (`FnSig`).
    Function { instance: InstanceId, inputs: Vec<TypeId>, output: TypeId, c_variadic: bool },
    /// A foreign static, by its global, its type and whether it links weakly (`#[linkage = "extern_weak"]`: its
    /// value says whether the symbol is present).
    Static {
        global: GlobalId,
        ty: TypeId,
        weak: bool,
        /// The signature of the function a weak `Option<extern fn>` static names, when it is one.
        function: Option<(Vec<TypeId>, TypeId)>,
    },
}

/// The vtable entries of a type's size and alignment, by index.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct VtableEntries {
    pub size: u64,
    pub align: u64,
}

/// The values of MIR's `RuntimeChecks` operands in this session.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct RuntimeChecks {
    pub ub_checks: bool,
    pub contract_checks: bool,
    pub overflow_checks: bool,
}

/// An entry point and what its run is expected to do.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entry {
    /// The item's path (`tests::floors_add`, `main`).
    pub name: String,
    pub instance: InstanceId,
    pub kind: EntryKind,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum EntryKind {
    /// The binary's `main`.
    Main,
    /// A `#[test]`; `should_panic` read from libtest's descriptor (`TestDesc::should_panic`).
    Test { should_panic: bool },
}

/// A monomorphic instance (`rustc_public::mir::mono::Instance`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Instance {
    /// rustc's name for it, with its generic arguments.
    pub name: String,
    /// The symbol it links under (`Instance::mangled_name`); a foreign item's is the name a host import answers: its
    /// link name, before rustc mangles a std-internal one (`#[rustc_std_internal_symbol]`, such as `panic_impl`'s
    /// `rust_begin_unwind`, which `rustc_symbol_mangling::compute_symbol_name` mangles with the rustc version).
    pub symbol: String,
    pub kind: InstanceKind,
    /// Declared in an `extern` block: no body, a host import (C10).
    pub foreign: bool,
    /// The argument types the instance's ABI takes (`Instance::fn_abi`, rust-call arguments untupled).
    pub abi_args: Vec<TypeId>,
    pub abi_ret: TypeId,
    /// `#[track_caller]` (`InstanceKind::requires_caller_location`): the instance takes its caller's
    /// `&'static core::panic::Location` as one more argument after its body's arguments (the last of `abi_args`).
    pub caller_location: bool,
    pub body: Option<Body>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum InstanceKind {
    Item,
    /// A compiler intrinsic, by its plain name (`Instance::intrinsic_name`) and its definition's path (rustc's
    /// `def_path_str` without visible re-exports: `core::intrinsics::simd::simd_add`); `body` is its fallback body, if
    /// any. `libm` is, for a float intrinsic without one, the `libm` function the target's code generation calls for
    /// it (`sinf64` is C's `sin`), when the package has it with MIR (`driver::link::Libm::for_intrinsic`).
    Intrinsic {
        name: String,
        path: String,
        #[serde(default)]
        libm: Option<InstanceId>,
    },
    /// A method called through a vtable, at `index` in the vtable.
    Virtual { index: u64 },
    /// A compiler-generated shim (drop glue, vtable and closure shims).
    Shim,
}

/// A MIR body (`rustc_public::mir::Body`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Body {
    /// Every local's type, `_0` first.
    pub locals: Vec<TypeId>,
    pub arg_count: usize,
    /// The argument a rust-call body receives untupled (`Body::spread_arg`).
    pub spread_arg: Option<Local>,
    pub blocks: Vec<Block>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Block {
    pub statements: Vec<Statement>,
    pub terminator: Terminator,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub struct Place {
    pub local: Local,
    pub projection: Vec<Projection>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum Projection {
    Deref,
    Field { index: usize, ty: TypeId },
    Index(Local),
    ConstantIndex { offset: u64, min_length: u64, from_end: bool },
    /// `ProjectionElem::Subslice`, and the type of the place it makes (an array of `to - from` elements for an
    /// array's subslice, the slice for a slice's).
    Subslice { from: u64, to: u64, from_end: bool, ty: TypeId },
    Downcast(usize),
    OpaqueCast(TypeId),
    /// `ProjectionElem::UnwrapUnsafeBinder`: the place's type made the binder's inner type.
    UnwrapUnsafeBinder(TypeId),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Statement {
    Assign(Place, Rvalue),
    SetDiscriminant { place: Place, variant: usize },
    StorageLive(Local),
    StorageDead(Local),
    PlaceMention(Place),
    Assume(Operand),
    CopyNonOverlapping { src: Operand, dst: Operand, count: Operand },
    Coverage,
    ConstEvalCounter,
    Nop,
    /// A statement rustc's documentation says cannot occur after drop elaboration (`FakeRead`,
    /// `AscribeUserType`), kept by its register path so the lowering can report it.
    Other(String),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Operand {
    Copy(Place),
    Move(Place),
    Constant(Constant),
    RuntimeChecks(RuntimeCheck),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum RuntimeCheck {
    UbChecks,
    ContractChecks,
    OverflowChecks,
}

/// A constant operand: its type and its value.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Constant {
    pub ty: TypeId,
    pub value: ConstValue,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum ConstValue {
    /// The value's bytes (`None` an uninitialised byte) and the pointers in them, as rustc's allocation holds them.
    Bytes(Memory),
    /// A zero-sized value (`ConstantKind::ZeroSized`): function items, unit, empty closures.
    ZeroSized,
    /// A constant rustc_public could not give as a value, by its debug form (reported, never lowered).
    Unevaluated(String),
}

/// Bytes with provenance (`rustc_public::ty::Allocation`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub struct Memory {
    pub bytes: Vec<Option<u8>>,
    /// Each pointer's first byte and the global it points into (its offset is the bytes' value).
    pub pointers: Vec<(u64, GlobalId)>,
    pub align: u64,
    pub mutable: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Rvalue {
    Use(Operand),
    Repeat(Operand, u64),
    Ref(BorrowKind, Place),
    ThreadLocalRef(GlobalId),
    /// `&raw const place` / `&raw mut place` (rustc_middle's `Rvalue::RawPtr`).
    AddressOf(Place),
    Len(Place),
    Cast(Cast, Operand, TypeId),
    BinaryOp(BinOp, Operand, Operand),
    /// A binary op that also yields its overflow flag (rustc_middle's `BinOp::*WithOverflow`).
    CheckedBinaryOp(BinOp, Operand, Operand),
    UnaryOp(UnOp, Operand),
    Discriminant(Place),
    Aggregate(Aggregate, Vec<Operand>),
    CopyForDeref(Place),
    Reborrow(Place),
    /// `Rvalue::WrapUnsafeBinder`: the operand as a value of the binder type (the same layout).
    WrapUnsafeBinder(Operand, TypeId),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum BorrowKind {
    Shared,
    Fake,
    Mut,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Cast {
    PointerExposeAddress,
    PointerWithExposedProvenance,
    /// A function item made a pointer: the instance a call through it runs (`Instance::resolve_for_fn_ptr`).
    ReifyFnPointer(InstanceId),
    UnsafeFnPointer,
    /// A non-capturing closure made a function pointer (`Instance::resolve_closure`).
    ClosureFnPointer(InstanceId),
    MutToConstPointer,
    ArrayToPointer,
    /// An unsizing coercion and the metadata it attaches.
    Unsize(Metadata),
    IntToInt,
    FloatToInt,
    FloatToFloat,
    IntToFloat,
    PtrToPtr,
    FnPtrToPtr,
    Transmute,
    Subtype,
}

/// The metadata an unsizing coercion attaches to a thin pointer.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Metadata {
    /// `[T; n]` to `[T]`.
    Length(u64),
    /// `T` to `dyn Trait`: the vtable rustc lays out for the pair.
    VTable(GlobalId),
    /// `dyn A` to `dyn B` (trait upcasting), as rustc's codegen makes it (`rustc_codegen_ssa::base::unsized_info`):
    /// the source's own vtable when `B` is `A` or has no principal or `TyCtxt::supertrait_vtable_slot` gives no slot,
    /// else the vtable pointer held in the source vtable's entry `slot` (in pointers).
    Upcast { slot: Option<u64> },
    /// A coercion the intake does not resolve, by its source and target types.
    Unresolved(TypeId, TypeId),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum BinOp {
    Add,
    AddUnchecked,
    Sub,
    SubUnchecked,
    Mul,
    MulUnchecked,
    Div,
    Rem,
    BitXor,
    BitAnd,
    BitOr,
    Shl,
    ShlUnchecked,
    Shr,
    ShrUnchecked,
    Eq,
    Lt,
    Le,
    Ne,
    Ge,
    Gt,
    Cmp,
    Offset,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum UnOp {
    Not,
    Neg,
    PtrMetadata,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Aggregate {
    Array(TypeId),
    Tuple,
    /// An ADT's variant; `active_field` for a union.
    Adt { variant: usize, active_field: Option<usize> },
    Closure,
    Coroutine,
    CoroutineClosure,
    /// `*const T` from a data pointer and metadata.
    RawPtr(TypeId),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Terminator {
    Goto(BlockId),
    SwitchInt { discr: Operand, branches: Vec<(u128, BlockId)>, otherwise: BlockId },
    /// `UnwindResume`.
    Resume,
    /// `UnwindTerminate`.
    Abort,
    Return,
    Unreachable,
    /// `drop_in_place` of the place: `None` when rustc's drop glue for the type is empty.
    Drop { place: Place, glue: Option<InstanceId>, target: BlockId, unwind: Unwind },
    Call {
        callee: Callee,
        args: Vec<Operand>,
        /// The callee's signature is `extern "rust-call"`: the last argument is a tuple passed untupled.
        rust_call: bool,
        destination: Place,
        target: Option<BlockId>,
        unwind: Unwind,
        /// The caller location the call passes, when its callee takes one (`Instance::caller_location`) or is the
        /// `caller_location` intrinsic (whose value it is): as rustc's codegen computes it
        /// (`mir::Body::caller_location_span`).
        location: Option<CallerLocation>,
        /// What rustc's codegen decides for an intrinsic call at compile time (`rustc_codegen_ssa`'s
        /// `codegen_call_terminator`).
        decided: Option<Decided>,
    },
    /// `TerminatorKind::TailCall` (`become f(args)`): the callee replaces the caller's frame and returns to the
    /// caller's caller. A caller and its tail callee have the same signature, and neither is an intrinsic, a closure
    /// or a `#[track_caller]` caller (rustc_mir_build's `check_tail_calls`); `location` is the one a `#[track_caller]`
    /// callee takes.
    TailCall { callee: Callee, args: Vec<Operand>, rust_call: bool, location: Option<CallerLocation> },
    Assert {
        cond: Operand,
        expected: bool,
        msg: AssertMessage,
        target: BlockId,
        unwind: Unwind,
        /// The panic a failure calls, as rustc's codegen calls it (`codegen_assert_terminator`); `None` when codegen
        /// takes the assertion to hold: an optional overflow check (`AssertKind::is_optional_overflow_check`, from a
        /// `#[rustc_inherit_overflow_checks]` body) in a session without overflow checks.
        panic: Option<AssertPanic>,
    },
    InlineAsm { target: Option<BlockId>, unwind: Unwind },
}

/// The call a failed assertion makes: the panic lang item of its `AssertKind` (`AssertKind::panic_function`, or
/// `panic_bounds_check`, `panic_misaligned_pointer_dereference`, `panic_null_pointer_dereference`,
/// `panic_invalid_enum_construction` with their operands), and the caller location it passes.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AssertPanic {
    pub function: InstanceId,
    pub args: Vec<Operand>,
    pub location: CallerLocation,
}

/// What rustc decides about an intrinsic call when it compiles it.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Decided {
    /// `assert_inhabited`, `assert_zero_valid`, `assert_mem_uninitialized_valid` whose type fails its validity
    /// requirement (`TyCtxt::check_validity_requirement`): the call panics, without unwinding, through the
    /// `panic_nounwind` lang item with rustc's message. A type that meets it makes the call do nothing (no `Decided`).
    Panics { function: InstanceId, message: String },
}

/// A call's caller location (`&'static core::panic::Location`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum CallerLocation {
    /// The calling instance's own caller location, forwarded: the call is in a `#[track_caller]` body.
    Caller,
    /// A constant location: the call's span (`TyCtxt::span_as_caller_location`), as a pointer constant.
    Constant(Constant),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Callee {
    /// A function item, resolved (`Instance::resolve`).
    Instance(InstanceId),
    /// A function pointer value.
    Pointer(Operand),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum Unwind {
    Continue,
    Unreachable,
    Terminate,
    Cleanup(BlockId),
}

/// An assertion's failure message: rustc's `AssertKind` and its description (`AssertMessage::description`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AssertMessage {
    /// The register's `AssertKind::*` name.
    pub kind: String,
    pub description: String,
}

// ## Types and layouts
//
// `Intake::types` is the table of every type the intake mentions, each with rustc's own layout as rustc_public's
// `LayoutShape` gives it: size, alignment, `FieldsShape` (offsets, array stride and count, union field count),
// `VariantsShape` (the tag scalar, its encoding — `Direct`, or `Niche` with the untagged variant, the niche
// variants' range and the niche start — the tag's field, and each variant's field offsets) and `ValueAbi` (each
// scalar's primitive and valid range). An ADT carries its variants' names, field names, field types and
// discriminant values (`AdtDef::discriminant_for_variant`). `Type::name` is the type as rustc_public prints it,
// the key a reader outside the lowering (the column layout, C11) finds a type by.

/// A type and rustc's layout of it.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Type {
    /// rustc's name for it (for reports only).
    pub name: String,
    pub kind: TypeKind,
    /// `None` for a type rustc gives no layout (unsized tails are laid out; generic types never reach here).
    pub layout: Option<Layout>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum TypeKind {
    Bool,
    Char,
    Int { signed: bool, bits: u64 },
    Float { bits: u64 },
    /// A reference or raw pointer.
    Pointer { pointee: TypeId },
    /// A function pointer, with the argument and return types of its ABI (`PolyFnSig::fn_ptr_abi`, as
    /// [`Instance::abi_args`] and [`Instance::abi_ret`] are an instance's).
    FnPtr { args: Vec<TypeId>, ret: TypeId },
    FnDef,
    Adt { kind: AdtKind, variants: Vec<Variant>, discriminant: Option<TypeId> },
    Tuple(Vec<TypeId>),
    /// A closure and the types of its captures.
    Closure(Vec<TypeId>),
    /// A coroutine (the state machine rustc's `StateTransform` makes of a coroutine body, an `async` block or
    /// function, or an async closure's body), the types of its captures (its layout's prefix fields), and its
    /// variant count: its states, each variant's discriminant its index (`CoroutineArgs::discriminant_for_variant`).
    Coroutine { captures: Vec<TypeId>, variants: usize },
    Array { elem: TypeId, len: u64 },
    Slice { elem: TypeId },
    Str,
    /// A pattern type (`(*const T) is !null`, `u32 is 1..`): its base type, the values its own layout's valid range
    /// keeps.
    Pattern { base: TypeId },
    Dynamic,
    Never,
    Foreign,
    /// Any other kind, by its debug form.
    Other(String),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum AdtKind {
    Struct,
    Enum,
    Union,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Variant {
    pub name: String,
    /// The variant's field names, in declaration order (a tuple variant's are `0`, `1`, ...).
    pub field_names: Vec<String>,
    /// The variant's discriminant value (`AdtDef::discriminant_for_variant`): its bits at the width of the enum's
    /// discriminant type (`Ordering::Less`, `-1i8`, is 255). A direct tag holds it at the tag's width.
    pub discriminant: u128,
    pub fields: Vec<TypeId>,
}

/// rustc's layout (`rustc_public::abi::LayoutShape`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Layout {
    pub size: u64,
    pub align: u64,
    pub sized: bool,
    pub fields: Fields,
    pub variants: Variants,
    pub abi: ValueAbi,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Fields {
    Primitive,
    Union(u64),
    Array { stride: u64, count: u64 },
    Arbitrary { offsets: Vec<u64> },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Variants {
    Empty,
    Single { index: usize },
    Multiple { tag: Scalar, encoding: TagEncoding, tag_field: usize, variants: Vec<Vec<u64>> },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum TagEncoding {
    Direct,
    Niche { untagged_variant: usize, niche_first: usize, niche_last: usize, niche_start: u128 },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum ValueAbi {
    Scalar(Scalar),
    /// Two scalars, the second at `offset` (rustc's `LayoutData::scalar_pair`: the first's size rounded up to the
    /// second's alignment in the target's data layout).
    ScalarPair { first: Scalar, second: Scalar, offset: u64 },
    Vector { element: Scalar, count: u64 },
    Aggregate,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Scalar {
    pub primitive: Primitive,
    /// The values the scalar may hold, `start..=end` wrapping (`WrappingRange`); `None` in a union.
    pub valid: Option<(u128, u128)>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum Primitive {
    Int { bits: u64, signed: bool },
    Float { bits: u64 },
    Pointer,
}

/// A global allocation a constant points into (`rustc_public::mir::alloc::GlobalAlloc`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Global {
    /// Memory: a constant's, a static's initialiser, a vtable's (`GlobalAlloc::vtable_allocation`).
    Memory { memory: Memory, what: String },
    /// A function's address (`GlobalAlloc::Function`).
    Function(InstanceId),
    /// A thread-local static: one per run.
    ThreadLocal { memory: Memory, what: String },
    /// A foreign static (C10): no initialiser in the package; its import says what it holds.
    Foreign { import: usize },
    /// A type's identity (`GlobalAlloc::TypeId`): a `TypeId`'s pointers point into it, and rustc's codegen drops
    /// their provenance, so each is its offset, which holds bits of the type's hash, as an address.
    TypeId,
    /// An allocation the intake does not give, by its debug form.
    Other(String),
}

/// A `libc` constant as the target defines it: a number, or the address of a foreign static (wasi-libc's clocks are
/// `&_CLOCK_MONOTONIC`, a static the C library gives), named by the static's import symbol.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum LibcConstant {
    Number(i128),
    Static(String),
}
