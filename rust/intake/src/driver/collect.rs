//! Collecting a target's intake from rustc_public (docs/completeness.md C3).
//!
//! From the entry points, every instance a body reaches is collected: called function items resolved with
//! `Instance::resolve`, drop glue with `Instance::resolve_drop_in_place`, function pointers with
//! `Instance::resolve_for_fn_ptr` and `Instance::resolve_closure`, and the functions in every global allocation a
//! constant points into (vtables included, `GlobalAlloc::vtable_allocation`). Bodies are rustc's monomorphic
//! `Instance::body`, so no generic is instantiated here; types carry `Ty::layout`.

use std::collections::{HashMap, VecDeque};

use rustc_public::abi::{self, FieldsShape, LayoutShape, VariantsShape};
use rustc_public::mir::alloc::{AllocId, GlobalAlloc};
use rustc_public::mir::mono::{Instance, InstanceKind, StaticDef};
use rustc_public::mir::{self, AssertMessage};
use rustc_public::target::{Endian, MachineInfo};
use rustc_public::ty::{
    AdtKind, Allocation, ClosureKind, ConstantKind, GenericArgKind, MirConst, RigidTy, Ty, TyConstKind, TyKind,
};
use rustc_public::{CrateDef, CrateItem, ItemKind};
use rustc_hir::LangItem;
use rustc_middle::middle::codegen_fn_attrs::CodegenFnAttrFlags;
use rustc_middle::mir::visit::MutVisitor;
use rustc_middle::ty::layout::ValidityRequirement;
use rustc_middle::ty::print::{with_no_trimmed_paths, with_no_visible_paths};
use rustc_middle::ty::{self as rty, TyCtxt};
use rustc_middle::mir as rmir;
use rustc_public::rustc_internal;
use rustc_public_bridge::IndexedVal;
use rustc_span::DUMMY_SP;

use uorx_intake::intake as ix;

/// The intake under construction: each table filled as the walk reaches its rows.
pub struct Collector<'tcx> {
    /// rustc's context, for what rustc_public does not give: caller locations (`#[track_caller]`).
    tcx: TyCtxt<'tcx>,
    types: Vec<Option<ix::Type>>,
    type_ids: HashMap<Ty, ix::TypeId>,
    instances: Vec<Option<ix::Instance>>,
    instance_ids: HashMap<Instance, ix::InstanceId>,
    queue: VecDeque<(ix::InstanceId, Instance)>,
    globals: Vec<Option<ix::Global>>,
    global_ids: HashMap<AllocId, ix::GlobalId>,
    statics: HashMap<StaticDef, ix::GlobalId>,
    imports: Vec<ix::Import>,
    machine: MachineInfo,
    /// The pure-Rust math functions foreign math calls resolve to (`super::link`).
    libm: super::link::Libm,
    /// The locals of the body being read, for the types of the places it projects.
    locals: Vec<mir::LocalDecl>,
}

/// A binary's start as rustc's codegen makes it: `lang_start::<T>`, the `main` it is given, and `sigpipe`.
pub struct StartFn {
    pub lang_start: Instance,
    pub main: Instance,
    pub sigpipe: u8,
}

impl<'tcx> Collector<'tcx> {
    pub fn new(tcx: TyCtxt<'tcx>) -> Self {
        Collector {
            tcx,
            types: Vec::new(),
            type_ids: HashMap::new(),
            instances: Vec::new(),
            instance_ids: HashMap::new(),
            queue: VecDeque::new(),
            globals: Vec::new(),
            global_ids: HashMap::new(),
            statics: HashMap::new(),
            imports: Vec::new(),
            machine: MachineInfo::target(),
            libm: super::link::Libm::new(tcx),
            locals: Vec::new(),
        }
    }

    /// The intake of a target whose entry points are `entries` (item, name, kind), with the session's checks.
    pub fn collect(
        mut self,
        krate: String,
        entries: Vec<(Instance, String, ix::EntryKind)>,
        checks: ix::RuntimeChecks,
        start: Option<StartFn>,
    ) -> ix::Intake {
        let entries = entries
            .into_iter()
            .map(|(instance, name, kind)| ix::Entry { name, instance: self.instance(instance), kind })
            .collect();
        let start = start.map(|s| {
            let fn_abi = s.lang_start.fn_abi().expect("lang_start has an ABI");
            ix::Start {
                lang_start: self.instance(s.lang_start),
                main: self.instance(s.main),
                sigpipe: s.sigpipe.into(),
                arg_types: fn_abi.args.iter().map(|a| self.ty(a.ty)).collect(),
            }
        });
        while let Some((id, instance)) = self.queue.pop_front() {
            let filled = self.fill_instance(id, instance);
            self.instances[id] = Some(filled);
        }
        ix::Intake {
            krate,
            target: self.tcx.sess.opts.target_triple.tuple().to_string(),
            pointer_bytes: self.machine.pointer_width.bytes() as u64,
            little_endian: matches!(self.machine.endian, Endian::Little),
            checks,
            vtable: ix::VtableEntries {
                size: rty::COMMON_VTABLE_ENTRIES_SIZE as u64,
                align: rty::COMMON_VTABLE_ENTRIES_ALIGN as u64,
            },
            entries,
            instances: self.instances.into_iter().map(|i| i.expect("every queued instance is filled")).collect(),
            types: self.types.into_iter().map(|t| t.expect("every reserved type is filled")).collect(),
            globals: self.globals.into_iter().map(|g| g.expect("every reserved global is filled")).collect(),
            imports: self.imports,
            start,
            constants: constants(self.tcx),
        }
    }

    // ---- instances ----

    /// The instance's id, queueing it the first time it is reached.
    fn instance(&mut self, instance: Instance) -> ix::InstanceId {
        let instance = self.linked(instance);
        if let Some(&id) = self.instance_ids.get(&instance) {
            return id;
        }
        let id = self.instances.len();
        self.instances.push(None);
        self.instance_ids.insert(instance, id);
        self.queue.push_back((id, instance));
        id
    }

    /// For an intrinsic without a fallback body, the `libm` function the target's code generation calls for it, if
    /// the package has it with MIR (`super::link::Libm::for_intrinsic`), collected as an instance of its own.
    fn intrinsic_libm(&mut self, instance: Instance) -> Option<ix::InstanceId> {
        if instance.has_body() {
            return None;
        }
        let tcx = self.tcx;
        let def = rustc_internal::internal(tcx, instance).def_id();
        let libm = self.libm.for_intrinsic(tcx, def)?;
        Some(self.instance(rustc_internal::stable(rustc_middle::ty::Instance::mono(tcx, libm))))
    }

    /// A foreign math function as it links: the `libm` function it resolves to (`super::link`), else itself.
    fn linked(&self, instance: Instance) -> Instance {
        if !instance.is_foreign_item() {
            return instance;
        }
        let tcx = self.tcx;
        let def = rustc_internal::internal(tcx, instance).def_id();
        match self.libm.resolve(tcx, def) {
            Some(libm) => rustc_internal::stable(rustc_middle::ty::Instance::mono(tcx, libm)),
            None => instance,
        }
    }

    fn fill_instance(&mut self, id: ix::InstanceId, instance: Instance) -> ix::Instance {
        let kind = match instance.kind {
            InstanceKind::Item => ix::InstanceKind::Item,
            InstanceKind::Intrinsic => ix::InstanceKind::Intrinsic {
                name: instance.intrinsic_name().map(|s| s.to_string()).unwrap_or_default(),
                path: self.def_path(instance),
                libm: self.intrinsic_libm(instance),
            },
            InstanceKind::Virtual { idx } => ix::InstanceKind::Virtual { index: idx as u64 },
            InstanceKind::Shim => ix::InstanceKind::Shim,
        };
        let foreign = instance.is_foreign_item();
        let (abi_args, abi_ret) = match instance.fn_abi() {
            Ok(abi) => (abi.args.iter().map(|a| self.ty(a.ty)).collect(), self.ty(abi.ret.ty)),
            Err(_) => (Vec::new(), self.ty(Ty::new_tuple(&[]))),
        };
        // `Instance::has_body` asks whether the item has a body of its own, which a shim (a closure's `call_once`, drop
        // glue, a vtable shim) never needs: rustc builds its MIR (`InstanceKind` other than an item or intrinsic).
        let body = match instance.kind {
            InstanceKind::Virtual { .. } => None,
            _ if foreign => None,
            InstanceKind::Shim => self.instance_body(instance),
            // A tuple struct's or variant's constructor used as a function (`map(Some)`) has the MIR rustc builds for
            // it (`rustc_mir_build::build_adt_ctor`), though no body of its own.
            _ if !instance.has_body() && !self.is_constructor(instance) => None,
            _ => self.instance_body(instance),
        };
        let caller_location = rustc_internal::internal(self.tcx, instance).def.requires_caller_location(self.tcx);
        if foreign {
            self.function_import(instance, id);
        }
        ix::Instance {
            name: instance.name(),
            symbol: if foreign { self.import_name(instance) } else { instance.mangled_name() },
            kind,
            foreign,
            abi_args,
            abi_ret,
            caller_location,
            body,
        }
    }

    /// An instance's definition path as rustc prints it without visible re-exports or trimming
    /// (`core::intrinsics::simd::simd_add`).
    fn def_path(&self, instance: Instance) -> String {
        let def_id = rustc_internal::internal(self.tcx, instance).def_id();
        with_no_visible_paths!(with_no_trimmed_paths!(self.tcx.def_path_str(def_id)))
    }

    /// Whether the instance is a tuple struct's or variant's constructor.
    fn is_constructor(&self, instance: Instance) -> bool {
        let def_id = rustc_internal::internal(self.tcx, instance).def_id();
        matches!(self.tcx.def_kind(def_id), rustc_hir::def::DefKind::Ctor(..))
    }

    /// The name a foreign item is imported by: its link name (`#[link_name]`, else its own name) when rustc mangles it
    /// as a std-internal symbol (`rustc_symbol_mangling::compute_symbol_name`), else its symbol.
    fn import_name(&self, instance: Instance) -> String {
        let tcx = self.tcx;
        let def_id = rustc_internal::internal(tcx, instance).def_id();
        let attrs = tcx.codegen_fn_attrs(def_id);
        if attrs.flags.contains(CodegenFnAttrFlags::RUSTC_STD_INTERNAL_SYMBOL) {
            return attrs.symbol_name.unwrap_or_else(|| tcx.item_name(def_id)).to_string();
        }
        instance.mangled_name()
    }

    /// The instance whose `instance_mir` is `instance`'s body: an intrinsic's fallback body is its item's
    /// (rustc_public_bridge's BodyBuilder), every other instance's its own.
    fn body_instance(&self, instance: Instance) -> rty::Instance<'tcx> {
        let internal = rustc_internal::internal(self.tcx, instance);
        match internal.def {
            rty::InstanceKind::Intrinsic(def_id) => rty::Instance::new_raw(def_id, internal.args),
            _ => internal,
        }
    }

    /// The monomorphic body of `instance` (`Instance::body`). rustc_public converts every MIR construct except tail
    /// calls and unsafe binders (its conversion has no case for them), and builds no body for a constructor; such a
    /// body is converted here instead, built as rustc_public builds a body (the instance's `instance_mir`,
    /// instantiated, its constants evaluated) with each such construct rewritten to one rustc_public converts, then
    /// restored in the intake.
    fn instance_body(&mut self, instance: Instance) -> Option<ix::Body> {
        let tcx = self.tcx;
        let def = self.body_instance(instance);
        let mir = tcx.instance_mir(def.def);
        if !Unconvertible::any(mir) {
            // rustc_public builds a body only for an instance with a body of its own or a shim; a constructor's is
            // built here like the others.
            if let Some(b) = instance.body() {
                return Some(self.body(&b, instance));
            }
        }
        let mut body = def.instantiate_mir_and_normalize_erasing_regions(
            tcx,
            rty::TypingEnv::fully_monomorphized(),
            rty::EarlyBinder::bind(mir.clone()),
        );
        let mut rewrite = Unconvertible { tcx, tails: Vec::new(), wraps: Vec::new() };
        rewrite.visit_body(&mut body);
        for &b in &rewrite.tails {
            let source_info = body.basic_blocks[b].terminator().source_info;
            let returns = body.basic_blocks_mut().push(rmir::BasicBlockData::new(
                Some(rmir::Terminator {
                    source_info,
                    kind: rmir::TerminatorKind::Return,
                }),
                false,
            ));
            let terminator = body.basic_blocks_mut()[b].terminator_mut();
            let rmir::TerminatorKind::TailCall { func, args, fn_span } = terminator.kind.clone() else {
                unreachable!("a recorded tail call")
            };
            terminator.kind = rmir::TerminatorKind::Call {
                func,
                args,
                destination: rmir::RETURN_PLACE.into(),
                target: Some(returns),
                unwind: rmir::UnwindAction::Continue,
                call_source: rmir::CallSource::Normal,
                fn_span,
            };
        }
        let stable: mir::Body = rustc_internal::stable(&body);
        let mut out = self.body(&stable, instance);
        for &b in &rewrite.tails {
            let ix::Terminator::Call { callee, args, rust_call, location, .. } = out.blocks[b.as_usize()].terminator.clone()
            else {
                unreachable!("a tail call converted as a call")
            };
            out.blocks[b.as_usize()].terminator = ix::Terminator::TailCall { callee, args, rust_call, location };
        }
        // The rewritten unsafe binder places: every `OpaqueCast` of this body is one (runtime MIR has no opaque casts,
        // `RuntimePhase::Initial`).
        for_each_place(&mut out, &mut |place| {
            for p in &mut place.projection {
                if let ix::Projection::OpaqueCast(ty) = *p {
                    *p = ix::Projection::UnwrapUnsafeBinder(ty);
                }
            }
        });
        for (b, s, ty) in rewrite.wraps {
            let ty = self.ty(rustc_internal::stable(ty));
            let statement = &mut out.blocks[b.as_usize()].statements[s];
            if let ix::Statement::Assign(place, ix::Rvalue::Use(op)) = statement {
                *statement = ix::Statement::Assign(place.clone(), ix::Rvalue::WrapUnsafeBinder(op.clone(), ty));
            }
        }
        Some(out)
    }

    // ---- bodies ----

    /// The body of `instance` (`Instance::body`).
    fn body(&mut self, body: &mir::Body, instance: Instance) -> ix::Body {
        self.locals = body.locals().to_vec();
        let locals: Vec<ix::TypeId> = body.locals().iter().map(|l| self.ty(l.ty)).collect();
        let blocks = body
            .blocks
            .iter()
            .enumerate()
            .map(|(i, b)| ix::Block {
                statements: b.statements.iter().map(|s| self.statement(&s.kind, body)).collect(),
                terminator: self.terminator(&b.terminator.kind, body, (instance, i)),
            })
            .collect();
        ix::Body { locals, arg_count: body.arg_locals().len(), spread_arg: body.spread_arg(), blocks }
    }

    fn statement(&mut self, kind: &mir::StatementKind, body: &mir::Body) -> ix::Statement {
        use mir::StatementKind as K;
        match kind {
            K::Assign(place, rvalue) => ix::Statement::Assign(self.place(place), self.rvalue(rvalue, body)),
            K::SetDiscriminant { place, variant_index } => {
                ix::Statement::SetDiscriminant { place: self.place(place), variant: variant_index.to_index() }
            }
            K::StorageLive(l) => ix::Statement::StorageLive(*l),
            K::StorageDead(l) => ix::Statement::StorageDead(*l),
            K::PlaceMention(p) => ix::Statement::PlaceMention(self.place(p)),
            K::Intrinsic(mir::NonDivergingIntrinsic::Assume(op)) => ix::Statement::Assume(self.operand(op)),
            K::Intrinsic(mir::NonDivergingIntrinsic::CopyNonOverlapping(c)) => ix::Statement::CopyNonOverlapping {
                src: self.operand(&c.src),
                dst: self.operand(&c.dst),
                count: self.operand(&c.count),
            },
            K::Coverage(_) => ix::Statement::Coverage,
            K::ConstEvalCounter => ix::Statement::ConstEvalCounter,
            K::Nop => ix::Statement::Nop,
            K::FakeRead(..) => ix::Statement::Other("StatementKind::FakeRead".into()),
            K::AscribeUserType { .. } => ix::Statement::Other("StatementKind::AscribeUserType".into()),
        }
    }

    fn place(&mut self, place: &mir::Place) -> ix::Place {
        use mir::ProjectionElem as P;
        let projection = place
            .projection
            .iter()
            .enumerate()
            .map(|(at, p)| match p {
                P::Deref => ix::Projection::Deref,
                P::Field(index, ty) => ix::Projection::Field { index: *index, ty: self.ty(*ty) },
                P::Index(l) => ix::Projection::Index(*l),
                P::ConstantIndex { offset, min_length, from_end } => ix::Projection::ConstantIndex {
                    offset: *offset,
                    min_length: *min_length,
                    from_end: *from_end,
                },
                P::Subslice { from, to, from_end } => {
                    let prefix = mir::Place { local: place.local, projection: place.projection[..=at].to_vec() };
                    let ty = prefix.ty(&self.locals).expect("a typed subslice");
                    ix::Projection::Subslice { from: *from, to: *to, from_end: *from_end, ty: self.ty(ty) }
                }
                P::Downcast(v) => ix::Projection::Downcast(v.to_index()),
                P::OpaqueCast(ty) => ix::Projection::OpaqueCast(self.ty(*ty)),
            })
            .collect();
        ix::Place { local: place.local, projection }
    }

    fn operand(&mut self, op: &mir::Operand) -> ix::Operand {
        match op {
            mir::Operand::Copy(p) => ix::Operand::Copy(self.place(p)),
            mir::Operand::Move(p) => ix::Operand::Move(self.place(p)),
            mir::Operand::Constant(c) => ix::Operand::Constant(self.constant(&c.const_)),
            mir::Operand::RuntimeChecks(r) => ix::Operand::RuntimeChecks(match r {
                mir::RuntimeChecks::UbChecks => ix::RuntimeCheck::UbChecks,
                mir::RuntimeChecks::ContractChecks => ix::RuntimeCheck::ContractChecks,
                mir::RuntimeChecks::OverflowChecks => ix::RuntimeCheck::OverflowChecks,
            }),
        }
    }

    fn constant(&mut self, c: &MirConst) -> ix::Constant {
        let ty = self.ty(c.ty());
        let value = match c.kind() {
            ConstantKind::Allocated(alloc) => ix::ConstValue::Bytes(self.memory(alloc)),
            ConstantKind::ZeroSized => ix::ConstValue::ZeroSized,
            ConstantKind::Ty(t) => match t.kind() {
                TyConstKind::Value(_, alloc) => ix::ConstValue::Bytes(self.memory(alloc)),
                TyConstKind::ZSTValue(_) => ix::ConstValue::ZeroSized,
                other => ix::ConstValue::Unevaluated(format!("{other:?}")),
            },
            other => ix::ConstValue::Unevaluated(format!("{other:?}")),
        };
        ix::Constant { ty, value }
    }

    fn memory(&mut self, alloc: &Allocation) -> ix::Memory {
        let pointers = alloc.provenance.ptrs.iter().map(|(at, prov)| (*at as u64, self.global(prov.0))).collect();
        ix::Memory {
            bytes: alloc.bytes.clone(),
            pointers,
            align: alloc.align,
            mutable: matches!(alloc.mutability, mir::Mutability::Mut),
        }
    }

    fn rvalue(&mut self, rvalue: &mir::Rvalue, body: &mir::Body) -> ix::Rvalue {
        use mir::Rvalue as R;
        match rvalue {
            R::Use(op, _) => ix::Rvalue::Use(self.operand(op)),
            R::Repeat(op, count) => {
                ix::Rvalue::Repeat(self.operand(op), count.eval_target_usize().expect("a monomorphic repeat count"))
            }
            R::Ref(_, kind, place) => ix::Rvalue::Ref(
                match kind {
                    mir::BorrowKind::Shared => ix::BorrowKind::Shared,
                    mir::BorrowKind::Fake(_) => ix::BorrowKind::Fake,
                    mir::BorrowKind::Mut { .. } => ix::BorrowKind::Mut,
                },
                self.place(place),
            ),
            R::ThreadLocalRef(item) => ix::Rvalue::ThreadLocalRef(self.thread_local(*item)),
            R::AddressOf(_, place) => ix::Rvalue::AddressOf(self.place(place)),
            R::Len(place) => ix::Rvalue::Len(self.place(place)),
            R::Cast(kind, op, ty) => {
                let from = op.ty(body.locals()).expect("a typed operand");
                let cast = self.cast(kind, from, *ty);
                ix::Rvalue::Cast(cast, self.operand(op), self.ty(*ty))
            }
            R::BinaryOp(op, a, b) => ix::Rvalue::BinaryOp(bin_op(*op), self.operand(a), self.operand(b)),
            R::CheckedBinaryOp(op, a, b) => {
                ix::Rvalue::CheckedBinaryOp(bin_op(*op), self.operand(a), self.operand(b))
            }
            R::UnaryOp(op, a) => ix::Rvalue::UnaryOp(
                match op {
                    mir::UnOp::Not => ix::UnOp::Not,
                    mir::UnOp::Neg => ix::UnOp::Neg,
                    mir::UnOp::PtrMetadata => ix::UnOp::PtrMetadata,
                },
                self.operand(a),
            ),
            R::Discriminant(place) => ix::Rvalue::Discriminant(self.place(place)),
            R::Aggregate(kind, ops) => {
                let kind = match kind {
                    mir::AggregateKind::Array(ty) => ix::Aggregate::Array(self.ty(*ty)),
                    mir::AggregateKind::Tuple => ix::Aggregate::Tuple,
                    mir::AggregateKind::Adt(_, variant, _, _, active) => {
                        ix::Aggregate::Adt { variant: variant.to_index(), active_field: *active }
                    }
                    mir::AggregateKind::Closure(..) => ix::Aggregate::Closure,
                    mir::AggregateKind::Coroutine(..) => ix::Aggregate::Coroutine,
                    mir::AggregateKind::CoroutineClosure(..) => ix::Aggregate::CoroutineClosure,
                    mir::AggregateKind::RawPtr(ty, _) => ix::Aggregate::RawPtr(self.ty(*ty)),
                };
                ix::Rvalue::Aggregate(kind, ops.iter().map(|o| self.operand(o)).collect())
            }
            R::CopyForDeref(place) => ix::Rvalue::CopyForDeref(self.place(place)),
            R::Reborrow(_, _, place) => ix::Rvalue::Reborrow(self.place(place)),
        }
    }

    fn cast(&mut self, kind: &mir::CastKind, from: Ty, to: Ty) -> ix::Cast {
        use mir::{CastKind as C, PointerCoercion as P};
        match kind {
            C::PointerExposeAddress => ix::Cast::PointerExposeAddress,
            C::PointerWithExposedProvenance => ix::Cast::PointerWithExposedProvenance,
            C::PointerCoercion(P::ReifyFnPointer(_)) => {
                let (def, args) = from.kind().fn_def().map(|(d, a)| (d, a.clone())).expect("a function item");
                let instance = Instance::resolve_for_fn_ptr(def, &args).expect("a function item resolves");
                ix::Cast::ReifyFnPointer(self.instance(instance))
            }
            C::PointerCoercion(P::ClosureFnPointer(_)) => match from.kind() {
                TyKind::RigidTy(RigidTy::Closure(def, args)) => {
                    let instance = Instance::resolve_closure(def, &args, ClosureKind::FnOnce)
                        .expect("a non-capturing closure resolves");
                    ix::Cast::ClosureFnPointer(self.instance(instance))
                }
                other => panic!("ClosureFnPointer from {other:?}"),
            },
            C::PointerCoercion(P::UnsafeFnPointer) => ix::Cast::UnsafeFnPointer,
            C::PointerCoercion(P::MutToConstPointer) => ix::Cast::MutToConstPointer,
            C::PointerCoercion(P::ArrayToPointer) => ix::Cast::ArrayToPointer,
            C::PointerCoercion(P::Unsize) => ix::Cast::Unsize(self.unsize(from, to)),
            C::IntToInt => ix::Cast::IntToInt,
            C::FloatToInt => ix::Cast::FloatToInt,
            C::FloatToFloat => ix::Cast::FloatToFloat,
            C::IntToFloat => ix::Cast::IntToFloat,
            C::PtrToPtr => ix::Cast::PtrToPtr,
            C::FnPtrToPtr => ix::Cast::FnPtrToPtr,
            C::Transmute => ix::Cast::Transmute,
            C::Subtype => ix::Cast::Subtype,
        }
    }

    /// The metadata an unsizing coercion from `from` to `to` attaches: the pointees are found by walking the
    /// pointer types (references, raw pointers, and structs such as `Box` whose one changed field leads to one), and
    /// then their last fields in lockstep to the types that differ (`struct_lockstep_tails_for_codegen`, as
    /// `rustc_codegen_ssa::base::unsized_info` does: `&Tail<[T; n]>` to `&Tail<[T]>` attaches `n`).
    fn unsize(&mut self, from: Ty, to: Ty) -> ix::Metadata {
        let (source, target) = pointees(from, to).unwrap_or((from, to));
        let tcx = self.tcx;
        let (a, b) = tcx.struct_lockstep_tails_for_codegen(
            rustc_internal::internal(tcx, source),
            rustc_internal::internal(tcx, target),
            rty::TypingEnv::fully_monomorphized(),
        );
        let (source, target): (Ty, Ty) = (rustc_internal::stable(a), rustc_internal::stable(b));
        match (source.kind(), target.kind()) {
            (TyKind::RigidTy(RigidTy::Array(_, len)), TyKind::RigidTy(RigidTy::Slice(_))) => {
                ix::Metadata::Length(len.eval_target_usize().expect("a monomorphic array length"))
            }
            (TyKind::RigidTy(RigidTy::Dynamic(..)), TyKind::RigidTy(RigidTy::Dynamic(..))) => {
                // `rustc_codegen_ssa::base::unsized_info`: the same vtable when the principal is kept or dropped, else
                // the entry `supertrait_vtable_slot` names.
                let tcx = self.tcx;
                let (a, b) = (rustc_internal::internal(tcx, source), rustc_internal::internal(tcx, target));
                let (rty::Dynamic(da, ..), rty::Dynamic(db, ..)) = (a.kind(), b.kind()) else {
                    unreachable!("trait objects")
                };
                let kept = da.principal_def_id() == db.principal_def_id() || db.principal_def_id().is_none();
                let slot = if kept { None } else { tcx.supertrait_vtable_slot((a, b)).map(|s| s as u64) };
                ix::Metadata::Upcast { slot }
            }
            (_, TyKind::RigidTy(RigidTy::Dynamic(..))) => {
                let principal = target.kind().trait_principal();
                let vtable = GlobalAlloc::VTable(source, principal)
                    .vtable_allocation()
                    .expect("a vtable for the coerced type");
                ix::Metadata::VTable(self.global(vtable))
            }
            _ => ix::Metadata::Unresolved(self.ty(source), self.ty(target)),
        }
    }

    /// A terminator of `body`, the terminator of block `at.1` of instance `at.0`.
    fn terminator(&mut self, kind: &mir::TerminatorKind, body: &mir::Body, at: (Instance, usize)) -> ix::Terminator {
        use mir::TerminatorKind as T;
        match kind {
            T::Goto { target } => ix::Terminator::Goto(*target),
            T::SwitchInt { discr, targets } => ix::Terminator::SwitchInt {
                discr: self.operand(discr),
                branches: targets.branches().collect(),
                otherwise: targets.otherwise(),
            },
            T::Resume => ix::Terminator::Resume,
            T::Abort => ix::Terminator::Abort,
            T::Return => ix::Terminator::Return,
            T::Unreachable => ix::Terminator::Unreachable,
            T::Drop { place, target, unwind } => {
                let ty = place.ty(body.locals()).expect("a typed place");
                let glue = Instance::resolve_drop_in_place(ty);
                let glue = if glue.is_empty_shim() { None } else { Some(self.instance(glue)) };
                ix::Terminator::Drop { place: self.place(place), glue, target: *target, unwind: unwind_of(unwind) }
            }
            T::Call { func, args, destination, target, unwind } => {
                let fty = func.ty(body.locals()).expect("a typed callee");
                let rust_call = fty
                    .kind()
                    .fn_sig()
                    .is_some_and(|sig| matches!(sig.value.abi, rustc_public::ty::Abi::RustCall));
                let mut location = None;
                let mut decided = None;
                let callee = match fty.kind().fn_def() {
                    Some((def, gargs)) => {
                        let gargs = gargs.clone();
                        let instance = Instance::resolve(def, &gargs).expect("a monomorphic call resolves");
                        let internal = rustc_internal::internal(self.tcx, instance);
                        if internal.def.requires_caller_location(self.tcx)
                            || instance.intrinsic_name().as_deref() == Some("caller_location")
                        {
                            location = Some(self.caller_location(at));
                        }
                        decided = self.decided(internal);
                        ix::Callee::Instance(self.instance(instance))
                    }
                    None => ix::Callee::Pointer(self.operand(func)),
                };
                ix::Terminator::Call {
                    callee,
                    args: args.iter().map(|a| self.operand(a)).collect(),
                    rust_call,
                    destination: self.place(destination),
                    target: *target,
                    unwind: unwind_of(unwind),
                    location,
                    decided,
                }
            }
            T::Assert { cond, expected, msg, target, unwind } => ix::Terminator::Assert {
                cond: self.operand(cond),
                expected: *expected,
                msg: ix::AssertMessage {
                    kind: assert_kind(msg).into(),
                    description: msg.description().map(str::to_string).unwrap_or_else(|e| e.to_string()),
                },
                target: *target,
                unwind: unwind_of(unwind),
                panic: self.assert_panic(msg, at),
            },
            T::InlineAsm { destination, unwind, .. } => {
                ix::Terminator::InlineAsm { target: *destination, unwind: unwind_of(unwind) }
            }
        }
    }

    /// The call a failed assertion of block `at.1` of instance `at.0` makes, as rustc's codegen makes it
    /// (`codegen_assert_terminator`): the panic lang item for its `AssertKind`, the message's operands, and the
    /// caller location. `None` for an optional overflow check in a session without overflow checks, which codegen
    /// takes to hold.
    fn assert_panic(&mut self, msg: &AssertMessage, at: (Instance, usize)) -> Option<ix::AssertPanic> {
        let tcx = self.tcx;
        let mir = tcx.instance_mir(self.body_instance(at.0).def);
        let terminator = mir.basic_blocks[rmir::BasicBlock::from_usize(at.1)].terminator();
        let rmir::TerminatorKind::Assert { msg: kind, .. } = &terminator.kind else {
            unreachable!("the terminator rustc_public converted as an assertion")
        };
        if !tcx.sess.overflow_checks() && kind.is_optional_overflow_check() {
            return None;
        }
        let (item, args) = match msg {
            AssertMessage::BoundsCheck { len, index } => (LangItem::PanicBoundsCheck, vec![index, len]),
            AssertMessage::MisalignedPointerDereference { required, found } => {
                (LangItem::PanicMisalignedPointerDereference, vec![required, found])
            }
            AssertMessage::NullPointerDereference => (LangItem::PanicNullPointerDereference, vec![]),
            AssertMessage::InvalidEnumConstruction(source) => (LangItem::PanicInvalidEnumConstruction, vec![source]),
            _ => (kind.panic_function(), vec![]),
        };
        let function = self.lang_item(item);
        let args = args.into_iter().map(|a| self.operand(a)).collect();
        let location = self.caller_location(at);
        Some(ix::AssertPanic { function, args, location })
    }

    /// The monomorphic instance of a lang item function (`common::build_langcall`).
    fn lang_item(&mut self, item: LangItem) -> ix::InstanceId {
        let tcx = self.tcx;
        let def = tcx.require_lang_item(item, DUMMY_SP);
        self.instance(rustc_internal::stable(rty::Instance::mono(tcx, def)))
    }

    /// What rustc's codegen decides at compile time for a call of `instance` (`codegen_panic_intrinsic`): the panic of
    /// an `assert_*` intrinsic whose type fails its validity requirement.
    fn decided(&mut self, instance: rty::Instance<'tcx>) -> Option<ix::Decided> {
        let tcx = self.tcx;
        let name = tcx.intrinsic(instance.def_id())?.name;
        let requirement = ValidityRequirement::from_intrinsic(name)?;
        let ty = instance.args.type_at(0);
        let env = rty::TypingEnv::fully_monomorphized();
        let valid = tcx
            .check_validity_requirement((requirement, env.as_query_input(ty)))
            .expect("a monomorphic type has a layout");
        if valid {
            return None;
        }
        let uninhabited = tcx.layout_of(env.as_query_input(ty)).expect("a layout").is_uninhabited();
        let message = with_no_visible_paths!(with_no_trimmed_paths!(if uninhabited {
            format!("attempted to instantiate uninhabited type `{ty}`")
        } else if requirement == ValidityRequirement::Zero {
            format!("attempted to zero-initialize type `{ty}`, which is invalid")
        } else {
            format!("attempted to leave type `{ty}` uninitialized, which is invalid")
        }));
        Some(ix::Decided::Panics { function: self.lang_item(LangItem::PanicNounwind), message })
    }

    /// The caller location the terminator of block `at.1` of instance `at.0` passes, as rustc's codegen computes it
    /// (`rustc_codegen_ssa`'s `get_caller_location`): through the scopes MIR inlining left, to the instance's own
    /// caller location when it is `#[track_caller]`, else the span's constant `Location`.
    fn caller_location(&mut self, (instance, block): (Instance, usize)) -> ix::CallerLocation {
        let tcx = self.tcx;
        // The blocks of `Instance::body` are those of rustc's `instance_mir` (rustc_public_bridge's BodyBuilder).
        let internal = self.body_instance(instance);
        let mir = tcx.instance_mir(internal.def);
        let source_info = mir.basic_blocks[rustc_middle::mir::BasicBlock::from_usize(block)].terminator().source_info;
        let own = internal.def.requires_caller_location(tcx).then_some(None);
        let constant = mir.caller_location_span(source_info, own, tcx, |span| {
            let value = tcx.span_as_caller_location(span);
            Some(rustc_middle::mir::Const::from_value(value, tcx.caller_location_ty()))
        });
        match constant {
            None => ix::CallerLocation::Caller,
            Some(c) => ix::CallerLocation::Constant(self.constant(&rustc_internal::stable(c))),
        }
    }

    // ---- imports ----

    /// The foreign function `instance` (instance `id`) as an import, with its declared signature (`FnSig`).
    fn function_import(&mut self, instance: Instance, id: ix::InstanceId) {
        // The signature with its late-bound regions erased (and normalized): a foreign function's parameters may
        // name a lifetime of its own (`__rust_start_panic(&mut dyn PanicPayload)`), which the binder's bare value
        // leaves escaping.
        let tcx = self.tcx;
        let def = rustc_internal::internal(tcx, instance).def_id();
        let declared = tcx.fn_sig(def).instantiate_identity().skip_normalization();
        let sig = tcx.normalize_erasing_late_bound_regions(rty::TypingEnv::fully_monomorphized(), declared);
        let inputs = sig.inputs().iter().map(|&t| self.ty(rustc_internal::stable(t))).collect();
        let output = self.ty(rustc_internal::stable(sig.output()));
        let item = ix::ImportItem::Function { instance: id, inputs, output, c_variadic: sig.c_variadic() };
        self.import(def, instance.name(), instance.mangled_name(), item);
    }

    /// Record a foreign item: its symbol, name, rustc's path and its `extern` block's ABI (`ForeignModule::abi`).
    fn import(&mut self, def: rustc_hir::def_id::DefId, path: String, symbol: String, item: ix::ImportItem) -> usize {
        let tcx = self.tcx;
        let name = tcx.item_name(def).to_string();
        let abi = tcx
            .foreign_modules(def.krate)
            .values()
            .find(|m| m.foreign_items.contains(&def))
            .map(|m| m.abi.as_str().to_string())
            .expect("a foreign item is in a foreign module");
        let symbol = super::link::import_symbol(tcx, def, symbol);
        self.imports.push(ix::Import { symbol, name, path, abi, item });
        self.imports.len() - 1
    }

    // ---- globals ----

    /// The global an allocation id names, reserved before its contents are read (statics may point at
    /// themselves).
    fn global(&mut self, id: AllocId) -> ix::GlobalId {
        if let Some(&g) = self.global_ids.get(&id) {
            return g;
        }
        match GlobalAlloc::from(id) {
            GlobalAlloc::VTable(ty, principal) => {
                let memory = GlobalAlloc::VTable(ty, principal).vtable_allocation().expect("a vtable's memory");
                let g = self.global(memory);
                self.global_ids.insert(id, g);
                g
            }
            GlobalAlloc::Static(def) => {
                let g = self.static_global(def);
                self.global_ids.insert(id, g);
                g
            }
            other => {
                let g = self.reserve_global();
                self.global_ids.insert(id, g);
                let filled = match other {
                    GlobalAlloc::Function(instance) => ix::Global::Function(self.instance(instance)),
                    GlobalAlloc::Memory(alloc) => {
                        ix::Global::Memory { memory: self.memory(&alloc), what: "constant".into() }
                    }
                    GlobalAlloc::TypeId { .. } => ix::Global::TypeId,
                    other => ix::Global::Other(format!("{other:?}")),
                };
                self.globals[g] = Some(filled);
                g
            }
        }
    }

    fn reserve_global(&mut self) -> ix::GlobalId {
        self.globals.push(None);
        self.globals.len() - 1
    }

    fn static_global(&mut self, def: StaticDef) -> ix::GlobalId {
        if let Some(&g) = self.statics.get(&def) {
            return g;
        }
        let g = self.reserve_global();
        self.statics.insert(def, g);
        let tcx = self.tcx;
        let internal = rustc_internal::internal(tcx, def);
        let filled = if tcx.is_foreign_item(internal) {
            // A foreign static: an import (C10), whose value the import register gives.
            let ty = self.ty(def.ty());
            let weak = tcx.codegen_fn_attrs(internal).import_linkage.is_some();
            let symbol = Instance::from(def).mangled_name();
            let function = weak_function(def.ty()).map(|sig| {
                let inputs = sig.inputs().iter().map(|t| self.ty(*t)).collect();
                (inputs, self.ty(sig.output()))
            });
            let item = ix::ImportItem::Static { global: g, ty, weak, function };
            let import = self.import(internal, def.name(), symbol, item);
            ix::Global::Foreign { import }
        } else {
            let alloc = def.eval_initializer().expect("a static's initialiser evaluates");
            ix::Global::Memory { memory: self.memory(&alloc), what: def.name() }
        };
        self.globals[g] = Some(filled);
        g
    }

    fn thread_local(&mut self, item: CrateItem) -> ix::GlobalId {
        let def = StaticDef::try_from(item).expect("a thread-local is a static");
        // A foreign thread-local (wasi-libc's `errno`) is a foreign static: an import, one per lane like any global.
        if self.tcx.is_foreign_item(rustc_internal::internal(self.tcx, def.def_id())) {
            return self.static_global(def);
        }
        if let Some(&g) = self.statics.get(&def) {
            return g;
        }
        let g = self.reserve_global();
        self.statics.insert(def, g);
        let alloc = def.eval_initializer().expect("a thread-local's initialiser evaluates");
        let filled = ix::Global::ThreadLocal { memory: self.memory(&alloc), what: def.name() };
        self.globals[g] = Some(filled);
        g
    }

    // ---- types ----

    /// The type's id, its row reserved before its parts are read (types reach themselves through pointers). An
    /// unsafe binder `unsafe<'a> T` is `T` with its lifetimes erased, as its layout is (`rustc_ty_utils::layout`); it
    /// is read through rustc's own type, since rustc_public's conversion has no case for it.
    fn ty(&mut self, ty: Ty) -> ix::TypeId {
        if let Some(&id) = self.type_ids.get(&ty) {
            return id;
        }
        let internal = rustc_internal::internal(self.tcx, ty);
        if let rty::UnsafeBinder(bound) = *internal.kind() {
            let inner = self.tcx.instantiate_bound_regions_with_erased(bound.into());
            let id = self.ty(rustc_internal::stable(inner));
            self.type_ids.insert(ty, id);
            return id;
        }
        let id = self.types.len();
        self.types.push(None);
        self.type_ids.insert(ty, id);
        let kind = self.type_kind(ty);
        let layout = ty.layout().ok().map(|l| self.layout(&l.shape(), ty));
        self.types[id] = Some(ix::Type { name: format!("{ty}"), kind, layout });
        id
    }

    fn type_kind(&mut self, ty: Ty) -> ix::TypeKind {
        use rustc_public::ty::{FloatTy, IntTy, UintTy};
        // An async closure (a coroutine closure) is read through rustc's own type, since rustc_public's conversion
        // has no case for it: a closure whose fields are its captures (`CoroutineClosureArgs::upvar_tys`).
        if let rty::CoroutineClosure(_, args) = *rustc_internal::internal(self.tcx, ty).kind() {
            let captures: Vec<Ty> =
                args.as_coroutine_closure().upvar_tys().iter().map(|t| rustc_internal::stable(t)).collect();
            return ix::TypeKind::Closure(captures.into_iter().map(|t| self.ty(t)).collect());
        }
        let TyKind::RigidTy(rigid) = ty.kind() else {
            return ix::TypeKind::Other(format!("{:?}", ty.kind()));
        };
        let int_bits = |bytes: usize| (bytes * self.byte_bits()) as u64;
        match rigid {
            RigidTy::Bool => ix::TypeKind::Bool,
            RigidTy::Char => ix::TypeKind::Char,
            RigidTy::Int(i) => ix::TypeKind::Int {
                signed: true,
                bits: match i {
                    IntTy::Isize => int_bits(self.machine.pointer_width.bytes()),
                    other => int_bits(other.num_bytes()),
                },
            },
            RigidTy::Uint(u) => ix::TypeKind::Int {
                signed: false,
                bits: match u {
                    UintTy::Usize => int_bits(self.machine.pointer_width.bytes()),
                    other => int_bits(other.num_bytes()),
                },
            },
            RigidTy::Float(f) => ix::TypeKind::Float {
                bits: match f {
                    FloatTy::F16 => abi::FloatLength::F16.bits(),
                    FloatTy::F32 => abi::FloatLength::F32.bits(),
                    FloatTy::F64 => abi::FloatLength::F64.bits(),
                    FloatTy::F128 => abi::FloatLength::F128.bits(),
                } as u64,
            },
            RigidTy::RawPtr(pointee, _) | RigidTy::Ref(_, pointee, _) => {
                ix::TypeKind::Pointer { pointee: self.ty(pointee) }
            }
            // The pointer's signature as rustc's codegen passes it (`fn_abi_of_fn_ptr`), as an instance's `abi_args`.
            RigidTy::FnPtr(sig) => {
                let abi = sig.fn_ptr_abi().expect("a function pointer's ABI");
                ix::TypeKind::FnPtr { args: abi.args.iter().map(|a| self.ty(a.ty)).collect(), ret: self.ty(abi.ret.ty) }
            }
            RigidTy::FnDef(..) => ix::TypeKind::FnDef,
            RigidTy::Adt(def, args) => {
                let kind = match def.kind() {
                    AdtKind::Struct => ix::AdtKind::Struct,
                    AdtKind::Enum => ix::AdtKind::Enum,
                    AdtKind::Union => ix::AdtKind::Union,
                };
                let parts: Vec<(String, u128, Vec<String>, Vec<Ty>)> = def
                    .variants_iter()
                    .enumerate()
                    .map(|(i, v)| {
                        let discriminant = if kind == ix::AdtKind::Enum {
                            def.discriminant_for_variant(rustc_public::ty::VariantIdx::to_val(i)).val
                        } else {
                            0
                        };
                        let fields = v.fields();
                        let names = fields.iter().map(|f| f.name.clone()).collect();
                        (v.name(), discriminant, names, fields.iter().map(|f| f.ty_with_args(&args)).collect())
                    })
                    .collect();
                let variants = parts
                    .into_iter()
                    .map(|(name, discriminant, field_names, fields)| ix::Variant {
                        name,
                        field_names,
                        discriminant,
                        fields: fields.into_iter().map(|t| self.ty(t)).collect(),
                    })
                    .collect();
                let discriminant = if kind == ix::AdtKind::Enum {
                    ty.kind().discriminant_ty().map(|d| self.ty(d))
                } else {
                    None
                };
                ix::TypeKind::Adt { kind, variants, discriminant }
            }
            RigidTy::Tuple(tys) => ix::TypeKind::Tuple(tys.into_iter().map(|t| self.ty(t)).collect()),
            RigidTy::Coroutine(..) => {
                let internal = rustc_internal::internal(self.tcx, ty);
                let rty::Coroutine(def, args) = *internal.kind() else { unreachable!("a coroutine") };
                let coroutine = args.as_coroutine();
                let captures: Vec<Ty> =
                    coroutine.upvar_tys().iter().map(|t| rustc_internal::stable(t)).collect();
                // The states rustc's `StateTransform` laid out (`CoroutineArgs::variant_range`).
                let layout = self.tcx.coroutine_layout(def, args).expect("a coroutine's layout");
                let variants = layout.variant_fields.len();
                ix::TypeKind::Coroutine { captures: captures.into_iter().map(|t| self.ty(t)).collect(), variants }
            }
            RigidTy::Closure(_, args) | RigidTy::CoroutineClosure(_, args) => {
                // rustc's closure arguments end with the tupled types of the captures (`ClosureArgs`).
                let upvars = args.0.iter().rev().find_map(|a| match a {
                    GenericArgKind::Type(t) => Some(*t),
                    _ => None,
                });
                let captures = match upvars.map(|t| t.kind()) {
                    Some(TyKind::RigidTy(RigidTy::Tuple(tys))) => tys.into_iter().map(|t| self.ty(t)).collect(),
                    _ => Vec::new(),
                };
                ix::TypeKind::Closure(captures)
            }
            RigidTy::Array(elem, len) => ix::TypeKind::Array {
                elem: self.ty(elem),
                len: len.eval_target_usize().expect("a monomorphic array length"),
            },
            RigidTy::Slice(elem) => ix::TypeKind::Slice { elem: self.ty(elem) },
            RigidTy::Str => ix::TypeKind::Str,
            RigidTy::Pat(base, _) => ix::TypeKind::Pattern { base: self.ty(base) },
            RigidTy::Dynamic(..) => ix::TypeKind::Dynamic,
            RigidTy::Never => ix::TypeKind::Never,
            RigidTy::Foreign(_) => ix::TypeKind::Foreign,
            other => ix::TypeKind::Other(format!("{other:?}")),
        }
    }

    /// Bits in a byte: a target's pointer width in bits over its width in bytes.
    fn byte_bits(&self) -> usize {
        self.machine.pointer_width.bits() / self.machine.pointer_width.bytes()
    }

    /// `ty`'s layout as rustc_public gives it (`shape`), with the offset of a scalar pair's second scalar from rustc's
    /// own layout (rustc_public's `ValueAbi::ScalarPair` does not give it).
    fn layout(&mut self, shape: &LayoutShape, ty: Ty) -> ix::Layout {
        let fields = match &shape.fields {
            FieldsShape::Primitive => ix::Fields::Primitive,
            FieldsShape::Union(n) => ix::Fields::Union(n.get() as u64),
            FieldsShape::Array { stride, count } => ix::Fields::Array { stride: stride.bytes() as u64, count: *count },
            FieldsShape::Arbitrary { offsets } => {
                ix::Fields::Arbitrary { offsets: offsets.iter().map(|o| o.bytes() as u64).collect() }
            }
        };
        let variants = match &shape.variants {
            VariantsShape::Empty => ix::Variants::Empty,
            VariantsShape::Single { index } => ix::Variants::Single { index: index.to_index() },
            VariantsShape::Multiple { tag, tag_encoding, tag_field, variants } => ix::Variants::Multiple {
                tag: self.scalar(tag),
                encoding: match tag_encoding {
                    abi::TagEncoding::Direct => ix::TagEncoding::Direct,
                    abi::TagEncoding::Niche { untagged_variant, niche_variants, niche_start } => {
                        ix::TagEncoding::Niche {
                            untagged_variant: untagged_variant.to_index(),
                            niche_first: niche_variants.start().to_index(),
                            niche_last: niche_variants.end().to_index(),
                            niche_start: *niche_start,
                        }
                    }
                },
                tag_field: *tag_field,
                variants: variants
                    .iter()
                    .map(|v| v.offsets.iter().map(|o| o.bytes() as u64).collect())
                    .collect(),
            },
        };
        let abi = match &shape.abi {
            abi::ValueAbi::Scalar(s) => ix::ValueAbi::Scalar(self.scalar(s)),
            abi::ValueAbi::ScalarPair(a, b) => {
                let tcx = self.tcx;
                let env = rty::TypingEnv::fully_monomorphized();
                let layout = tcx.layout_of(env.as_query_input(rustc_internal::internal(tcx, ty))).expect("a layout");
                let rustc_abi::BackendRepr::ScalarPair(first, second) = layout.backend_repr else {
                    unreachable!("rustc_public's scalar pair is rustc's")
                };
                let offset = first.size(&tcx).align_to(second.align(&tcx).abi).bytes();
                ix::ValueAbi::ScalarPair { first: self.scalar(a), second: self.scalar(b), offset }
            }
            abi::ValueAbi::Vector { element, count } => {
                ix::ValueAbi::Vector { element: self.scalar(element), count: *count }
            }
            _ => ix::ValueAbi::Aggregate,
        };
        ix::Layout {
            size: shape.size.bytes() as u64,
            align: shape.abi_align,
            sized: shape.is_sized(),
            fields,
            variants,
            abi,
        }
    }

    fn scalar(&self, s: &abi::Scalar) -> ix::Scalar {
        let (value, valid) = match s {
            abi::Scalar::Initialized { value, valid_range } => (*value, Some((valid_range.start, valid_range.end))),
            abi::Scalar::Union { value } => (*value, None),
        };
        let primitive = match value {
            abi::Primitive::Int { length, signed } => ix::Primitive::Int { bits: length.bits() as u64, signed },
            abi::Primitive::Float { length } => ix::Primitive::Float { bits: length.bits() as u64 },
            abi::Primitive::Pointer(_) => ix::Primitive::Pointer,
        };
        ix::Scalar { primitive, valid }
    }
}

/// The pointee types an unsizing coercion changes: through references and raw pointers directly, through a
/// pattern type's base (`NonNull`'s `(*const T) is !null`), and through a struct (`Box`, `Rc`, ...) by the one field
/// whose type the coercion changes.
fn pointees(from: Ty, to: Ty) -> Option<(Ty, Ty)> {
    if let (Some(a), Some(b)) = (from.kind().builtin_deref(true), to.kind().builtin_deref(true)) {
        return Some((a.ty, b.ty));
    }
    match (from.kind(), to.kind()) {
        (TyKind::RigidTy(RigidTy::Pat(x, _)), TyKind::RigidTy(RigidTy::Pat(y, _))) => pointees(x, y),
        (TyKind::RigidTy(RigidTy::Adt(d1, a1)), TyKind::RigidTy(RigidTy::Adt(d2, a2))) if d1 == d2 => {
            let fields = d1.variants_iter().next()?.fields();
            fields.iter().find_map(|f| {
                let (x, y) = (f.ty_with_args(&a1), f.ty_with_args(&a2));
                if x == y { None } else { pointees(x, y) }
            })
        }
        _ => None,
    }
}

fn unwind_of(u: &mir::UnwindAction) -> ix::Unwind {
    match u {
        mir::UnwindAction::Continue => ix::Unwind::Continue,
        mir::UnwindAction::Unreachable => ix::Unwind::Unreachable,
        mir::UnwindAction::Terminate => ix::Unwind::Terminate,
        mir::UnwindAction::Cleanup(b) => ix::Unwind::Cleanup(*b),
    }
}

fn bin_op(op: mir::BinOp) -> ix::BinOp {
    use mir::BinOp as B;
    match op {
        B::Add => ix::BinOp::Add,
        B::AddUnchecked => ix::BinOp::AddUnchecked,
        B::Sub => ix::BinOp::Sub,
        B::SubUnchecked => ix::BinOp::SubUnchecked,
        B::Mul => ix::BinOp::Mul,
        B::MulUnchecked => ix::BinOp::MulUnchecked,
        B::Div => ix::BinOp::Div,
        B::Rem => ix::BinOp::Rem,
        B::BitXor => ix::BinOp::BitXor,
        B::BitAnd => ix::BinOp::BitAnd,
        B::BitOr => ix::BinOp::BitOr,
        B::Shl => ix::BinOp::Shl,
        B::ShlUnchecked => ix::BinOp::ShlUnchecked,
        B::Shr => ix::BinOp::Shr,
        B::ShrUnchecked => ix::BinOp::ShrUnchecked,
        B::Eq => ix::BinOp::Eq,
        B::Lt => ix::BinOp::Lt,
        B::Le => ix::BinOp::Le,
        B::Ne => ix::BinOp::Ne,
        B::Ge => ix::BinOp::Ge,
        B::Gt => ix::BinOp::Gt,
        B::Cmp => ix::BinOp::Cmp,
        B::Offset => ix::BinOp::Offset,
    }
}

/// The register's `AssertKind::*` name of an assertion message.
fn assert_kind(msg: &AssertMessage) -> &'static str {
    match msg {
        AssertMessage::BoundsCheck { .. } => "AssertKind::BoundsCheck",
        AssertMessage::Overflow(..) => "AssertKind::Overflow",
        AssertMessage::OverflowNeg(_) => "AssertKind::OverflowNeg",
        AssertMessage::DivisionByZero(_) => "AssertKind::DivisionByZero",
        AssertMessage::RemainderByZero(_) => "AssertKind::RemainderByZero",
        AssertMessage::ResumedAfterReturn(_) => "AssertKind::ResumedAfterReturn",
        AssertMessage::ResumedAfterPanic(_) => "AssertKind::ResumedAfterPanic",
        AssertMessage::ResumedAfterDrop(_) => "AssertKind::ResumedAfterDrop",
        AssertMessage::MisalignedPointerDereference { .. } => "AssertKind::MisalignedPointerDereference",
        AssertMessage::NullPointerDereference => "AssertKind::NullPointerDereference",
        AssertMessage::InvalidEnumConstruction(_) => "AssertKind::InvalidEnumConstruction",
    }
}

/// The signature of the function a weak static's `Option<extern fn>` type names (`weak!`'s statics).
fn weak_function(ty: Ty) -> Option<rustc_public::ty::FnSig> {
    let TyKind::RigidTy(RigidTy::Adt(_, args)) = ty.kind() else { return None };
    args.0.iter().find_map(|a| match a {
        GenericArgKind::Type(t) => match t.kind() {
            TyKind::RigidTy(RigidTy::FnPtr(sig)) => Some(sig.value),
            _ => None,
        },
        _ => None,
    })
}

/// The `libc` constants the import register names ([`uorx_intake::imports::CONSTANTS`]), evaluated as the target's
/// `libc` defines them (`const_eval_poly`), from the `libc` crate the standard library links.
fn constants(tcx: TyCtxt<'_>) -> std::collections::BTreeMap<String, ix::LibcConstant> {
    use rustc_hir::def::DefKind;
    use rustc_hir::def_id::{DefId, DefIndex};
    use rustc_middle::mir::interpret::{GlobalAlloc as RustcAlloc, Scalar};
    let wanted: std::collections::HashSet<&str> = uorx_intake::imports::CONSTANTS.iter().copied().collect();
    let mut out = std::collections::BTreeMap::new();
    let libc = tcx.crates(()).iter().copied().filter(|&c| tcx.crate_name(c).as_str() == "libc");
    for krate in libc {
        for index in 0..tcx.num_extern_def_ids(krate) {
            let def = DefId { krate, index: DefIndex::from_usize(index) };
            let kind = tcx.def_kind(def);
            if !matches!(kind, DefKind::Const { .. } | DefKind::Static { .. }) {
                continue;
            }
            let name = tcx.item_name(def);
            if !wanted.contains(name.as_str()) || out.contains_key(name.as_str()) {
                continue;
            }
            let value = if let DefKind::Static { .. } = kind {
                // A static constant (wasi-libc's clocks): the foreign static its one pointer names.
                let Ok(alloc) = tcx.eval_static_initializer(def) else { continue };
                let mut pointers = alloc.inner().provenance().ptrs().iter().map(|(_, p)| p.alloc_id());
                let (Some(target), None) = (pointers.next(), pointers.next()) else { continue };
                let RustcAlloc::Static(foreign) = tcx.global_alloc(target) else { continue };
                if !tcx.is_foreign_item(foreign) {
                    continue;
                }
                let symbol = tcx.symbol_name(rustc_middle::ty::Instance::mono(tcx, foreign)).name.to_string();
                ix::LibcConstant::Static(super::link::import_symbol(tcx, foreign, symbol))
            } else {
                let Ok(rustc_middle::mir::ConstValue::Scalar(Scalar::Int(int))) = tcx.const_eval_poly(def) else { continue };
                let ty = tcx.type_of(def).instantiate_identity().skip_norm_wip();
                ix::LibcConstant::Number(if ty.is_signed() { int.to_int(int.size()) } else { int.to_uint(int.size()) as i128 })
            };
            out.insert(name.to_string(), value);
        }
    }
    out
}

// ---- entry points ----

/// A binary's start (`rustc_codegen_ssa::base::maybe_create_entry_wrapper`): the `start` lang item instantiated at
/// `main`'s return type, `main` itself, and the `sigpipe` argument of the session's entry function type.
pub fn start(tcx: TyCtxt<'_>) -> Option<StartFn> {
    use rustc_middle::ty::{self as mty, TypingEnv};
    let (main_def, rustc_session::config::EntryFnType::Main { sigpipe }) = tcx.entry_fn(())?;
    let output = tcx.fn_sig(main_def).no_bound_vars()?.output();
    let output = tcx.instantiate_bound_regions_with_erased(output);
    let start_def = tcx.lang_items().start_fn()?;
    let env = TypingEnv::fully_monomorphized();
    let lang_start = mty::Instance::expect_resolve(
        tcx,
        env,
        start_def,
        tcx.mk_args(&[output.into()]),
        rustc_span::DUMMY_SP,
    );
    let main = mty::Instance::mono(tcx, main_def);
    Some(StartFn { lang_start: rustc_internal::stable(lang_start), main: rustc_internal::stable(main), sigpipe })
}

/// The target's entry points: each `#[test]` libtest's harness registered (a constant of libtest's
/// `TestDescAndFn` beside the function of the same path, `should_panic` and `ignore` read from the descriptor's
/// value), or `main` when the target is not a test harness.
pub fn entries(test_harness: bool) -> Vec<(Instance, String, ix::EntryKind)> {
    let items: Vec<CrateItem> = rustc_public::all_local_items().into_iter().collect();
    if !test_harness {
        return rustc_public::entry_fn()
            .and_then(|main| Instance::try_from(main).ok().map(|i| (i, main.name(), ix::EntryKind::Main)))
            .into_iter()
            .collect();
    }
    let functions: HashMap<String, CrateItem> =
        items.iter().filter(|i| matches!(i.kind(), ItemKind::Fn)).map(|i| (i.name(), *i)).collect();
    let mut out = Vec::new();
    for item in &items {
        if !matches!(item.kind(), ItemKind::Const) || !is_test_descriptor(item.ty()) {
            continue;
        }
        let Some(function) = functions.get(&item.name()) else { continue };
        let descriptor = Instance::try_from(*item)
            .and_then(|i| i.try_const_eval(item.ty()))
            .expect("a test descriptor evaluates");
        let desc = field_of(item.ty(), "desc").expect("TestDescAndFn has desc");
        let ignore = field_of(desc.1, "ignore").expect("TestDesc has ignore");
        let should_panic = field_of(desc.1, "should_panic").expect("TestDesc has should_panic");
        let ignored = read_uint(&descriptor, desc.0 + ignore.0, ignore.1) != 0;
        if ignored {
            continue;
        }
        let variant = variant_at(&descriptor, desc.0 + should_panic.0, should_panic.1);
        let panics = variant != "No";
        let instance = Instance::try_from(*function).expect("a test function is monomorphic");
        out.push((instance, function.name(), ix::EntryKind::Test { should_panic: panics }));
    }
    out
}

/// Whether `ty` is libtest's `TestDescAndFn`.
fn is_test_descriptor(ty: Ty) -> bool {
    match ty.kind() {
        TyKind::RigidTy(RigidTy::Adt(def, _)) => def.krate().name == "test" && def.trimmed_name() == "TestDescAndFn",
        _ => false,
    }
}

/// A struct field's byte offset (rustc's layout) and type, by the field's name.
fn field_of(ty: Ty, name: &str) -> Option<(usize, Ty)> {
    let TyKind::RigidTy(RigidTy::Adt(def, args)) = ty.kind() else { return None };
    let fields = def.variants_iter().next()?.fields();
    let index = fields.iter().position(|f| f.name == name)?;
    let FieldsShape::Arbitrary { offsets } = ty.layout().ok()?.shape().fields else { return None };
    Some((offsets[index].bytes(), fields[index].ty_with_args(&args)))
}

/// The unsigned value of a `ty`-sized scalar at `at` in a constant's allocation.
fn read_uint(alloc: &Allocation, at: usize, ty: Ty) -> u128 {
    let size = ty.layout().expect("a laid-out scalar").shape().size.bytes();
    alloc.read_partial_uint(at..at + size).expect("an initialised scalar")
}

/// The name of the variant of the enum `ty` held at `at` in a constant's allocation, read through rustc's layout.
fn variant_at(alloc: &Allocation, at: usize, ty: Ty) -> String {
    let TyKind::RigidTy(RigidTy::Adt(def, _)) = ty.kind() else { panic!("an enum") };
    let shape = ty.layout().expect("a laid-out enum").shape();
    let index = match shape.variants {
        VariantsShape::Single { index } => index.to_index(),
        VariantsShape::Multiple { tag, tag_encoding, tag_field, .. } => {
            let FieldsShape::Arbitrary { offsets } = &shape.fields else { panic!("an enum's tag field") };
            let (abi::Scalar::Initialized { value, .. } | abi::Scalar::Union { value }) = tag;
            let size = value.size(&MachineInfo::target()).bytes();
            let start = at + offsets[tag_field].bytes();
            let raw = alloc.read_partial_uint(start..start + size).expect("an initialised tag");
            match tag_encoding {
                abi::TagEncoding::Direct => def
                    .variants_iter()
                    .enumerate()
                    .find(|(i, _)| {
                        let d = def.discriminant_for_variant(rustc_public::ty::VariantIdx::to_val(*i)).val;
                        d & mask(size) == raw
                    })
                    .map(|(i, _)| i)
                    .expect("a tag names a variant"),
                abi::TagEncoding::Niche { untagged_variant, niche_variants, niche_start } => {
                    let relative = raw.wrapping_sub(niche_start) & mask(size);
                    let first = niche_variants.start().to_index();
                    let span = (niche_variants.end().to_index() - first) as u128;
                    if relative <= span { first + relative as usize } else { untagged_variant.to_index() }
                }
            }
        }
        VariantsShape::Empty => panic!("an uninhabited enum has no value"),
    };
    def.variants_iter().nth(index).expect("the variant").name()
}

/// The low `bytes` bytes' bits set.
fn mask(bytes: usize) -> u128 {
    let bits = bytes * u8::BITS as usize;
    if bits >= u128::BITS as usize { u128::MAX } else { (1u128 << bits) - 1 }
}

// ---- the constructs rustc_public does not convert ----

/// Rewrites a monomorphic body's tail calls and unsafe binders, which rustc_public's conversion has no case for, into
/// constructs it converts, recording where each was, and evaluates the body's constants as rustc_public's own
/// `BodyBuilder` does:
///
/// * `TailCall` becomes a call into the return place (the block is recorded; the caller makes the call and the
///   return block it targets);
/// * `Rvalue::WrapUnsafeBinder(op, ty)` becomes `Rvalue::Use(op)` (recorded with `ty`);
/// * `ProjectionElem::UnwrapUnsafeBinder(ty)` becomes `ProjectionElem::OpaqueCast(ty)`, which runtime MIR otherwise
///   never holds (`RuntimePhase::Initial`), so every one in the converted body is an unwrap.
struct Unconvertible<'tcx> {
    tcx: TyCtxt<'tcx>,
    tails: Vec<rmir::BasicBlock>,
    wraps: Vec<(rmir::BasicBlock, usize, rty::Ty<'tcx>)>,
}

impl<'tcx> Unconvertible<'tcx> {
    /// Whether `body` holds a construct rustc_public does not convert.
    fn any(body: &rmir::Body<'tcx>) -> bool {
        use rmir::visit::Visitor;
        struct Find(bool);
        impl<'tcx> Visitor<'tcx> for Find {
            fn visit_rvalue(&mut self, rvalue: &rmir::Rvalue<'tcx>, location: rmir::Location) {
                self.0 |= matches!(rvalue, rmir::Rvalue::WrapUnsafeBinder(..));
                self.super_rvalue(rvalue, location);
            }
            fn visit_projection_elem(
                &mut self,
                place: rmir::PlaceRef<'tcx>,
                elem: rmir::PlaceElem<'tcx>,
                context: rmir::visit::PlaceContext,
                location: rmir::Location,
            ) {
                self.0 |= matches!(elem, rmir::ProjectionElem::UnwrapUnsafeBinder(_));
                self.super_projection_elem(place, elem, context, location);
            }
            fn visit_terminator(&mut self, terminator: &rmir::Terminator<'tcx>, location: rmir::Location) {
                self.0 |= matches!(terminator.kind, rmir::TerminatorKind::TailCall { .. });
                self.super_terminator(terminator, location);
            }
        }
        let mut find = Find(false);
        find.visit_body(body);
        find.0
    }
}

impl<'tcx> MutVisitor<'tcx> for Unconvertible<'tcx> {
    fn tcx(&self) -> TyCtxt<'tcx> {
        self.tcx
    }

    fn visit_const_operand(&mut self, constant: &mut rmir::ConstOperand<'tcx>, location: rmir::Location) {
        let env = rty::TypingEnv::fully_monomorphized();
        if let Ok(value) = constant.const_.eval(self.tcx, env, constant.span) {
            constant.const_ = rmir::Const::Val(value, constant.ty());
        }
        self.super_const_operand(constant, location);
    }

    fn visit_rvalue(&mut self, rvalue: &mut rmir::Rvalue<'tcx>, location: rmir::Location) {
        if let rmir::Rvalue::WrapUnsafeBinder(op, ty) = rvalue {
            self.wraps.push((location.block, location.statement_index, *ty));
            *rvalue = rmir::Rvalue::Use(op.clone(), rmir::WithRetag::Yes);
        }
        self.super_rvalue(rvalue, location);
    }

    fn process_projection_elem(
        &mut self,
        elem: rmir::PlaceElem<'tcx>,
        _: rmir::Location,
    ) -> Option<rmir::PlaceElem<'tcx>> {
        match elem {
            rmir::ProjectionElem::UnwrapUnsafeBinder(ty) => Some(rmir::ProjectionElem::OpaqueCast(ty)),
            _ => None,
        }
    }

    fn visit_terminator(&mut self, terminator: &mut rmir::Terminator<'tcx>, location: rmir::Location) {
        if let rmir::TerminatorKind::TailCall { .. } = terminator.kind {
            self.tails.push(location.block);
        }
        self.super_terminator(terminator, location);
    }
}

/// Apply `f` to every place of an intake body: assigned places, places operands read, and terminators' places.
fn for_each_place(body: &mut ix::Body, f: &mut impl FnMut(&mut ix::Place)) {
    fn operand(op: &mut ix::Operand, f: &mut impl FnMut(&mut ix::Place)) {
        if let ix::Operand::Copy(p) | ix::Operand::Move(p) = op {
            f(p);
        }
    }
    for block in &mut body.blocks {
        for s in &mut block.statements {
            match s {
                ix::Statement::Assign(place, rvalue) => {
                    f(place);
                    match rvalue {
                        ix::Rvalue::Use(op)
                        | ix::Rvalue::Repeat(op, _)
                        | ix::Rvalue::Cast(_, op, _)
                        | ix::Rvalue::UnaryOp(_, op)
                        | ix::Rvalue::WrapUnsafeBinder(op, _) => operand(op, f),
                        ix::Rvalue::BinaryOp(_, a, b) | ix::Rvalue::CheckedBinaryOp(_, a, b) => {
                            operand(a, f);
                            operand(b, f);
                        }
                        ix::Rvalue::Aggregate(_, ops) => ops.iter_mut().for_each(|op| operand(op, f)),
                        ix::Rvalue::Ref(_, p)
                        | ix::Rvalue::AddressOf(p)
                        | ix::Rvalue::Len(p)
                        | ix::Rvalue::Discriminant(p)
                        | ix::Rvalue::CopyForDeref(p)
                        | ix::Rvalue::Reborrow(p) => f(p),
                        ix::Rvalue::ThreadLocalRef(_) => {}
                    }
                }
                ix::Statement::SetDiscriminant { place, .. } | ix::Statement::PlaceMention(place) => f(place),
                ix::Statement::Assume(op) => operand(op, f),
                ix::Statement::CopyNonOverlapping { src, dst, count } => {
                    operand(src, f);
                    operand(dst, f);
                    operand(count, f);
                }
                ix::Statement::StorageLive(_)
                | ix::Statement::StorageDead(_)
                | ix::Statement::Coverage
                | ix::Statement::ConstEvalCounter
                | ix::Statement::Nop
                | ix::Statement::Other(_) => {}
            }
        }
        match &mut block.terminator {
            ix::Terminator::SwitchInt { discr, .. } => operand(discr, f),
            ix::Terminator::Drop { place, .. } => f(place),
            ix::Terminator::Call { callee, args, destination, .. } => {
                if let ix::Callee::Pointer(op) = callee {
                    operand(op, f);
                }
                args.iter_mut().for_each(|op| operand(op, f));
                f(destination);
            }
            ix::Terminator::TailCall { callee, args, .. } => {
                if let ix::Callee::Pointer(op) = callee {
                    operand(op, f);
                }
                args.iter_mut().for_each(|op| operand(op, f));
            }
            ix::Terminator::Assert { cond, panic, .. } => {
                operand(cond, f);
                if let Some(panic) = panic {
                    panic.args.iter_mut().for_each(|op| operand(op, f));
                }
            }
            ix::Terminator::Goto(_)
            | ix::Terminator::Resume
            | ix::Terminator::Abort
            | ix::Terminator::Return
            | ix::Terminator::Unreachable
            | ix::Terminator::InlineAsm { .. } => {}
        }
    }
}
