//! One instance's MIR body to lane blocks.
//!
//! **Calling convention.** A callee's register 0 is its return place: the address of the caller's destination
//! when the return type lives in memory, else unused (the value comes back through `Term.return`). Registers
//! `1..` are the arguments, one per ABI argument (a rust-call tuple untupled): a value when its type lives in a
//! register ([`Types::scalar`]), else the address of the argument's memory (the moved place itself, or a copy the
//! caller made of a copied or constant one).
//!
//! **Locals.** A local whose type lives in a register and whose address is never taken is a register. Every other
//! local is an allocation of rustc's size and alignment, made in the prologue and freed at `Return` (argument and
//! return places the caller passes are the caller's). A place is pointer arithmetic over its local's allocation:
//! `advance` by rustc's field offsets and element strides, `load`/`store` of the element types, `copy` of whole
//! values.

use std::collections::HashSet;

use super::types::BYTE_BITS;
use super::{FIRST_ADDRESS, Package, Reach, word};
use crate::intake::{self as ix, InstanceId, Local, TypeId};
use crate::rule::{Block, BlockId, Op1, Op2, Op3, Operand, Reg, Stmt, Term, Ty, Unwind, Value};

/// The register row a construct is, and the function here that lowers it.
macro_rules! lowered {
    ($f:ident) => {
        Reach::Lowered(concat!(module_path!(), "::", stringify!($f)))
    };
}

/// Every operand a block reads (constants included), in order.
pub fn operands(block: &ix::Block) -> Vec<&ix::Operand> {
    let mut out = Vec::new();
    for s in &block.statements {
        match s {
            ix::Statement::Assign(_, rv) => match rv {
                ix::Rvalue::Use(o) | ix::Rvalue::Repeat(o, _) | ix::Rvalue::Cast(_, o, _) | ix::Rvalue::UnaryOp(_, o) => {
                    out.push(o)
                }
                ix::Rvalue::BinaryOp(_, a, b) | ix::Rvalue::CheckedBinaryOp(_, a, b) => out.extend([a, b]),
                ix::Rvalue::Aggregate(_, ops) => out.extend(ops),
                _ => {}
            },
            ix::Statement::Assume(o) => out.push(o),
            ix::Statement::CopyNonOverlapping { src, dst, count } => out.extend([src, dst, count]),
            _ => {}
        }
    }
    match &block.terminator {
        ix::Terminator::SwitchInt { discr, .. } => out.push(discr),
        ix::Terminator::Call { callee, args, .. } => {
            if let ix::Callee::Pointer(o) = callee {
                out.push(o);
            }
            out.extend(args);
        }
        ix::Terminator::Assert { cond, .. } => out.push(cond),
        _ => {}
    }
    out
}

/// Where a local lives.
#[derive(Clone, Copy, Debug)]
enum Home {
    /// The value is in this register.
    Reg(Reg),
    /// The value is in memory; this register holds its address.
    Mem(Reg),
}

/// A place's address: the pointer, the metadata of an unsized place, its type and the variant it was downcast to.
#[derive(Clone, Copy, Debug)]
struct Addr {
    ptr: Operand,
    meta: Option<Operand>,
    ty: TypeId,
    variant: Option<usize>,
}

/// A value to write: in a register (with its element type) or in memory at an address.
#[derive(Clone, Copy, Debug)]
enum Source {
    Scalar(Operand, Ty),
    Memory(Operand),
}

struct Lowering<'p, 'a> {
    p: &'p mut Package<'a>,
    body: &'a ix::Body,
    homes: Vec<Home>,
    next: Reg,
    blocks: Vec<BlockId>,
    current: BlockId,
    statements: Vec<Stmt>,
    /// Allocations the prologue made, freed at `Return`.
    frees: Vec<Reg>,
    /// The register holding the instance's caller location, when it is `#[track_caller]`.
    location: Option<Reg>,
}

/// Lower instance `id` into its function: its reserved entry block (block 0) and the blocks it adds.
pub fn lower_instance(p: &mut Package, id: InstanceId) {
    let intake = p.intake;
    let inst = &intake.instances[id];
    // The instance's function is the one being lowered; its block 0, reserved first, is its entry (the prologue).
    let entry: BlockId = 0;
    let Some(body) = &inst.body else {
        if inst.foreign {
            // A foreign function reached as a function (a pointer to it): its import's lowering (C10).
            let k = super::imports::import_of(intake, id).expect("a foreign instance is an import");
            super::imports::shim(p, k, entry, inst.abi_args.len());
            return;
        }
        let terminator = match &inst.kind {
            // Calls of these are lowered at the call (vtable dispatch, intrinsics); their entry is never reached.
            ix::InstanceKind::Virtual { .. } | ix::InstanceKind::Intrinsic { .. } => Term::Unreachable,
            _ => {
                p.reach(&format!("Instance::{}", inst.name), Reach::Blocked("no MIR body (build with -Zalways-encode-mir and -Zbuild-std)".into()));
                Term::Unreachable
            }
        };
        p.set(entry, Block { statements: vec![], terminator });
        return;
    };
    let blocks = body.blocks.iter().map(|_| p.reserve()).collect();
    let mut l = Lowering {
        p,
        body,
        homes: Vec::new(),
        next: 0,
        blocks,
        current: entry,
        statements: Vec::new(),
        frees: Vec::new(),
        location: None,
    };
    l.prologue(inst);
    for (i, block) in body.blocks.iter().enumerate() {
        l.start(l.blocks[i]);
        for s in &block.statements {
            l.statement(s);
        }
        l.terminator(&block.terminator);
    }
}

impl<'p, 'a> Lowering<'p, 'a> {
    // ---- blocks and registers ----

    fn fresh(&mut self) -> Reg {
        self.next += 1;
        self.next - 1
    }

    fn emit(&mut self, s: Stmt) {
        self.statements.push(s);
    }

    fn start(&mut self, id: BlockId) {
        self.current = id;
        self.statements.clear();
    }

    /// End the current block with `term`.
    fn finish(&mut self, term: Term) {
        let statements = std::mem::take(&mut self.statements);
        self.p.set(self.current, Block { statements, terminator: term });
    }

    /// End the current block with `term` and continue in a new block.
    fn finish_into(&mut self, term: impl FnOnce(BlockId) -> Term) {
        let next = self.p.reserve();
        self.finish(term(next));
        self.start(next);
    }

    fn mov(&mut self, dst: Reg, v: Operand) {
        // `select` with a constant true condition is the copy of any value, word or pointer.
        self.emit(Stmt::Ternary(dst, Op3::Select, Ty::Boolean, word(1u8), v, v));
    }

    fn usize(&self) -> Ty {
        self.p.types.usize()
    }

    fn advance(&mut self, ptr: Operand, offset: u64) -> Operand {
        if offset == 0 {
            return ptr;
        }
        let t = self.fresh();
        let usize = self.usize();
        self.emit(Stmt::Advance(t, ptr, usize, word(offset)));
        Operand::Register(t)
    }

    fn load(&mut self, ty: Ty, ptr: Operand) -> Operand {
        let t = self.fresh();
        self.emit(Stmt::Load(t, ty, ptr));
        Operand::Register(t)
    }

    fn binary(&mut self, op: Op2, ty: Ty, a: Operand, b: Operand) -> Operand {
        let t = self.fresh();
        self.emit(Stmt::Binary(t, op, ty, a, b));
        Operand::Register(t)
    }

    fn allocate(&mut self, ty: TypeId) -> Reg {
        let t = self.fresh();
        let (size, align) = (self.p.types.size(ty), self.p.types.align(ty));
        self.emit(Stmt::Allocate(t, word(size), word(align)));
        t
    }

    fn reach(&mut self, path: &str, how: Reach) {
        self.p.reach(path, how);
    }

    // ---- the prologue ----

    fn prologue(&mut self, inst: &ix::Instance) {
        let body = self.body;
        let types = self.p.types;
        let taken = address_taken(body);
        // Registers: 0 the return place, then the incoming arguments.
        let mut incoming: Vec<(Local, Vec<Reg>)> = Vec::new();
        let mut reg: Reg = 1;
        for a in 1..=body.arg_count {
            let count = if body.spread_arg == Some(a) {
                match &types.get(body.locals[a]).kind {
                    ix::TypeKind::Tuple(fields) => fields.len() as Reg,
                    _ => 1,
                }
            } else {
                1
            };
            incoming.push((a, (reg..reg + count).collect()));
            reg += count;
        }
        // A `#[track_caller]` instance's caller location follows its arguments (rustc's FnAbi).
        if inst.caller_location {
            self.location = Some(reg);
            reg += 1;
        }
        self.next = reg;
        self.homes = vec![Home::Reg(0); body.locals.len()];
        for (l, &ty) in body.locals.iter().enumerate() {
            let scalar = types.scalar(ty).is_some() && !taken.contains(&l);
            if l == 0 && types.scalar(ty).is_none() {
                self.homes[0] = Home::Mem(0);
                continue;
            }
            if (1..=body.arg_count).contains(&l) {
                continue;
            }
            let r = self.fresh();
            self.homes[l] = if scalar { Home::Reg(r) } else { Home::Mem(r) };
        }
        for l in 0..body.locals.len() {
            if let Home::Mem(r) = self.homes[l] {
                if r != 0 {
                    let (size, align) = (self.p.types.size(body.locals[l]), self.p.types.align(body.locals[l]));
                    self.emit(Stmt::Allocate(r, word(size), word(align)));
                    self.frees.push(r);
                }
            }
        }
        for (a, regs) in incoming {
            let ty = body.locals[a];
            if body.spread_arg == Some(a) {
                let tuple = self.allocate(ty);
                self.frees.push(tuple);
                for (j, &r) in regs.iter().enumerate() {
                    let fty = self.p.types.field_ty(ty, None, j).expect("a tuple field");
                    let at = self.advance(Operand::Register(tuple), self.p.types.field_offset(ty, None, j));
                    let src = match self.p.types.scalar(fty) {
                        Some(s) => Source::Scalar(Operand::Register(r), s),
                        None => Source::Memory(Operand::Register(r)),
                    };
                    self.write(at, fty, src);
                }
                self.homes[a] = Home::Mem(tuple);
                continue;
            }
            let r = regs[0];
            match self.p.types.scalar(ty) {
                Some(s) if taken.contains(&a) => {
                    let m = self.allocate(ty);
                    self.frees.push(m);
                    self.emit(Stmt::Store(s, Operand::Register(m), Operand::Register(r)));
                    self.homes[a] = Home::Mem(m);
                }
                Some(_) => self.homes[a] = Home::Reg(r),
                None => self.homes[a] = Home::Mem(r),
            }
        }
        let first = self.blocks.first().copied();
        match first {
            Some(b) => self.finish(Term::Goto(b)),
            None => self.finish(Term::Unreachable),
        }
    }

    // ---- places ----

    /// The type of a place (and the variant it was downcast to), without emitting anything.
    fn place_ty(&self, place: &ix::Place) -> (TypeId, Option<usize>) {
        let types = self.p.types;
        let mut ty = self.body.locals[place.local];
        let mut variant = None;
        for proj in &place.projection {
            match proj {
                ix::Projection::Deref => {
                    ty = types.pointee(ty).unwrap_or_else(|| panic!("a deref of {}", types.get(ty).name));
                    variant = None;
                }
                ix::Projection::Field { ty: f, .. } => {
                    ty = *f;
                    variant = None;
                }
                ix::Projection::Index(_) | ix::Projection::ConstantIndex { .. } => {
                    ty = types.elem(ty).expect("an indexed array or slice");
                    variant = None;
                }
                ix::Projection::Subslice { .. } => {}
                ix::Projection::Downcast(v) => variant = Some(*v),
                ix::Projection::OpaqueCast(t) => ty = *t,
            }
        }
        (ty, variant)
    }

    /// A place that is a register local, as it is.
    fn register_place(&self, place: &ix::Place) -> Option<Reg> {
        match (self.homes[place.local], place.projection.is_empty()) {
            (Home::Reg(r), true) => Some(r),
            _ => None,
        }
    }

    /// The address of a place.
    fn place(&mut self, place: &ix::Place) -> Addr {
        let ty = self.body.locals[place.local];
        let mut projections = place.projection.iter().peekable();
        let mut at = match self.homes[place.local] {
            Home::Mem(r) => Addr { ptr: Operand::Register(r), meta: None, ty, variant: None },
            Home::Reg(r) => {
                // A register local's only projection is through the pointer it holds.
                let first = projections.next();
                assert!(matches!(first, Some(ix::Projection::Deref)), "a register local is only dereferenced");
                self.reach("ProjectionElem::Deref", lowered!(place));
                let pointee = self.p.types.pointee(ty).expect("a dereferenced pointer");
                Addr { ptr: Operand::Register(r), meta: None, ty: pointee, variant: None }
            }
        };
        for proj in projections {
            at = self.project(at, proj);
        }
        at
    }

    fn project(&mut self, at: Addr, proj: &ix::Projection) -> Addr {
        let types = self.p.types;
        match proj {
            ix::Projection::Deref => {
                self.reach("ProjectionElem::Deref", lowered!(place));
                let pointee = types.pointee(at.ty).unwrap_or_else(|| panic!("a deref of {}", types.get(at.ty).name));
                if let Some(s) = types.scalar(at.ty) {
                    let ptr = self.load(s, at.ptr);
                    return Addr { ptr, meta: None, ty: pointee, variant: None };
                }
                let [(o0, t0), (o1, t1)] = types.pair(at.ty).expect("a wide pointer");
                let p0 = self.advance(at.ptr, o0);
                let ptr = self.load(t0, p0);
                let p1 = self.advance(at.ptr, o1);
                let meta = self.load(t1, p1);
                Addr { ptr, meta: Some(meta), ty: pointee, variant: None }
            }
            ix::Projection::Field { index, ty } => {
                self.reach("ProjectionElem::Field", lowered!(place));
                let offset = types.field_offset(at.ty, at.variant, *index);
                let meta = if self.p.types.sized(*ty) { None } else { at.meta };
                let ptr = self.advance(at.ptr, offset);
                Addr { ptr, meta, ty: *ty, variant: None }
            }
            ix::Projection::Index(l) => {
                self.reach("ProjectionElem::Index", lowered!(place));
                let elem = types.elem(at.ty).expect("an indexed array or slice");
                let stride = types.size(elem);
                let index = self.read_scalar(&ix::Place { local: *l, projection: vec![] }).0;
                let usize = self.usize();
                let delta = self.binary(Op2::Mul, usize, index, word(stride));
                let t = self.fresh();
                self.emit(Stmt::Advance(t, at.ptr, usize, delta));
                Addr { ptr: Operand::Register(t), meta: None, ty: elem, variant: None }
            }
            ix::Projection::ConstantIndex { offset, from_end, .. } => {
                self.reach("ProjectionElem::ConstantIndex", lowered!(place));
                let elem = types.elem(at.ty).expect("an indexed array or slice");
                let stride = types.size(elem);
                let usize = self.usize();
                let ptr = if !from_end {
                    self.advance(at.ptr, offset * stride)
                } else {
                    let len = self.length(at);
                    let index = self.binary(Op2::Sub, usize, len, word(*offset));
                    let delta = self.binary(Op2::Mul, usize, index, word(stride));
                    let t = self.fresh();
                    self.emit(Stmt::Advance(t, at.ptr, usize, delta));
                    Operand::Register(t)
                };
                Addr { ptr, meta: None, ty: elem, variant: None }
            }
            ix::Projection::Subslice { from, to, from_end } => {
                let elem = types.elem(at.ty).expect("a sliced array or slice");
                let stride = types.size(elem);
                match (&types.get(at.ty).kind, from_end) {
                    (ix::TypeKind::Slice { .. }, true) => {
                        self.reach("ProjectionElem::Subslice", lowered!(place));
                        let usize = self.usize();
                        let ptr = self.advance(at.ptr, from * stride);
                        let len = self.length(at);
                        let meta = self.binary(Op2::Sub, usize, len, word(from + to));
                        Addr { ptr, meta: Some(meta), ty: at.ty, variant: None }
                    }
                    _ => {
                        // An array's subslice is an array type the intake does not list.
                        self.reach("ProjectionElem::Subslice", Reach::Blocked("a subslice of an array (its array type is not in the intake)".into()));
                        at
                    }
                }
            }
            ix::Projection::Downcast(v) => {
                self.reach("ProjectionElem::Downcast", lowered!(place));
                Addr { variant: Some(*v), ..at }
            }
            ix::Projection::OpaqueCast(t) => {
                self.reach("ProjectionElem::OpaqueCast", lowered!(place));
                Addr { ty: *t, ..at }
            }
        }
    }

    /// An array's or slice's length: the array type's, or the slice place's metadata.
    fn length(&mut self, at: Addr) -> Operand {
        match &self.p.types.get(at.ty).kind {
            ix::TypeKind::Array { len, .. } => word(*len),
            _ => at.meta.expect("a slice place carries its length"),
        }
    }

    // ---- operands ----

    fn operand_ty(&self, op: &ix::Operand) -> Option<TypeId> {
        match op {
            ix::Operand::Copy(p) | ix::Operand::Move(p) => Some(self.place_ty(p).0),
            ix::Operand::Constant(c) => Some(c.ty),
            ix::Operand::RuntimeChecks(_) => None,
        }
    }

    /// The element type of an operand that lives in a register.
    fn operand_scalar_ty(&self, op: &ix::Operand) -> Option<Ty> {
        match self.operand_ty(op) {
            Some(t) => self.p.types.scalar(t),
            None => Some(Ty::Boolean),
        }
    }

    fn read_scalar(&mut self, place: &ix::Place) -> (Operand, Ty) {
        let (ty, _) = self.place_ty(place);
        let s = self.p.types.scalar(ty).expect("a register value");
        if let Some(r) = self.register_place(place) {
            return (Operand::Register(r), s);
        }
        let at = self.place(place);
        (self.load(s, at.ptr), s)
    }

    fn operand_kind(&mut self, op: &ix::Operand) {
        let path = match op {
            ix::Operand::Copy(_) => "Operand::Copy",
            ix::Operand::Move(_) => "Operand::Move",
            ix::Operand::Constant(_) => "Operand::Constant",
            ix::Operand::RuntimeChecks(_) => "Operand::RuntimeChecks",
        };
        self.reach(path, lowered!(operand_kind));
    }

    /// An operand whose type lives in a register, as a rule operand.
    fn scalar(&mut self, op: &ix::Operand) -> (Operand, Ty) {
        self.operand_kind(op);
        match op {
            ix::Operand::Copy(p) | ix::Operand::Move(p) => self.read_scalar(p),
            ix::Operand::Constant(c) => {
                let s = self.p.types.scalar(c.ty).expect("a register constant");
                (Operand::Constant(self.constant_value(c, s)), s)
            }
            ix::Operand::RuntimeChecks(k) => {
                let checks = self.p.intake.checks;
                let (path, on) = match k {
                    ix::RuntimeCheck::UbChecks => ("RuntimeChecks::UbChecks", checks.ub_checks),
                    ix::RuntimeCheck::ContractChecks => ("RuntimeChecks::ContractChecks", checks.contract_checks),
                    ix::RuntimeCheck::OverflowChecks => ("RuntimeChecks::OverflowChecks", checks.overflow_checks),
                };
                self.reach(path, lowered!(operand_kind));
                (word(on as u8), Ty::Boolean)
            }
        }
    }

    /// A scalar constant's value: its bytes little-endian, a pointer when rustc's allocation gives it provenance,
    /// a loose address when a pointer has none.
    fn constant_value(&mut self, c: &ix::Constant, s: Ty) -> Value {
        let ix::ConstValue::Bytes(m) = &c.value else {
            self.reach("Operand::Constant", Reach::Blocked(format!("a constant rustc_public gives no value: {:?}", c.value)));
            return Value::Word(0);
        };
        if !self.p.intake.little_endian {
            self.reach("Operand::Constant", Reach::Blocked("a big-endian target".into()));
        }
        let raw = super::little_endian(m.bytes.iter().map(|b| b.unwrap_or(0)));
        if let Some(&(_, g)) = m.pointers.iter().find(|(at, _)| *at == 0) {
            return match self.p.global_pointer(g, raw as u64) {
                Some(v) => v,
                None => {
                    self.reach("Operand::Constant", Reach::Blocked("a pointer into an allocation the intake does not give".into()));
                    Value::Word(0)
                }
            };
        }
        match s {
            Ty::Address { .. } => Value::Loose(raw),
            _ => Value::Word(raw),
        }
    }

    /// An operand whose type lives in memory, as the address of its value (read only).
    fn memory(&mut self, op: &ix::Operand) -> Operand {
        self.operand_kind(op);
        match op {
            ix::Operand::Copy(p) | ix::Operand::Move(p) => self.place(p).ptr,
            ix::Operand::Constant(c) => match &c.value {
                ix::ConstValue::Bytes(m) => {
                    Operand::Constant(Value::Pointer { allocation: self.p.constants[m], offset: 0 })
                }
                ix::ConstValue::ZeroSized => {
                    let t = self.fresh();
                    self.emit(Stmt::Allocate(t, word(0u8), word(1u8)));
                    Operand::Register(t)
                }
                ix::ConstValue::Unevaluated(what) => {
                    self.reach("Operand::Constant", Reach::Blocked(format!("an unevaluated constant: {what}")));
                    word(0u8)
                }
            },
            ix::Operand::RuntimeChecks(_) => unreachable!("runtime checks are booleans"),
        }
    }

    /// An operand as a value to write.
    fn source(&mut self, op: &ix::Operand) -> Source {
        match self.operand_scalar_ty(op) {
            Some(_) => {
                let (v, s) = self.scalar(op);
                Source::Scalar(v, s)
            }
            None => Source::Memory(self.memory(op)),
        }
    }

    /// Write a value of type `ty` at `ptr`.
    fn write(&mut self, ptr: Operand, ty: TypeId, src: Source) {
        match src {
            Source::Scalar(v, s) => self.emit(Stmt::Store(s, ptr, v)),
            Source::Memory(from) => {
                let size = self.p.types.size(ty);
                if size > 0 {
                    self.emit(Stmt::Copy(ptr, from, word(size)));
                }
            }
        }
    }

    // ---- statements ----

    fn statement(&mut self, s: &ix::Statement) {
        match s {
            ix::Statement::Assign(place, rv) => {
                self.reach("StatementKind::Assign", lowered!(statement));
                self.assign(place, rv);
            }
            ix::Statement::SetDiscriminant { place, variant } => {
                self.reach("StatementKind::SetDiscriminant", lowered!(statement));
                let at = self.place(place);
                self.set_discriminant(at.ptr, at.ty, *variant);
            }
            // A frame's locals are allocated by its prologue and freed at its return, so the storage markers move
            // nothing.
            ix::Statement::StorageLive(_) => self.reach("StatementKind::StorageLive", lowered!(statement)),
            ix::Statement::StorageDead(_) => self.reach("StatementKind::StorageDead", lowered!(statement)),
            ix::Statement::PlaceMention(_) => self.reach("StatementKind::PlaceMention", lowered!(statement)),
            ix::Statement::Coverage => self.reach("StatementKind::Coverage", lowered!(statement)),
            ix::Statement::ConstEvalCounter => self.reach("StatementKind::ConstEvalCounter", lowered!(statement)),
            ix::Statement::Nop => self.reach("StatementKind::Nop", lowered!(statement)),
            ix::Statement::Assume(_) => {
                self.reach("StatementKind::Intrinsic", lowered!(statement));
                self.reach("NonDivergingIntrinsic::Assume", lowered!(statement));
            }
            ix::Statement::CopyNonOverlapping { src, dst, count } => {
                self.reach("StatementKind::Intrinsic", lowered!(statement));
                self.reach("NonDivergingIntrinsic::CopyNonOverlapping", lowered!(statement));
                let pointee = self.operand_ty(src).and_then(|t| self.p.types.pointee(t)).expect("a pointer");
                let size = self.p.types.size(pointee);
                let (s, _) = self.scalar(src);
                let (d, _) = self.scalar(dst);
                let (n, nty) = self.scalar(count);
                let bytes = self.binary(Op2::Mul, nty, n, word(size));
                self.emit(Stmt::Copy(d, s, bytes));
            }
            ix::Statement::Other(path) => {
                self.reach(path, Reach::Blocked("rustc's documentation says it does not occur after drop elaboration".into()))
            }
        }
    }

    fn assign(&mut self, place: &ix::Place, rv: &ix::Rvalue) {
        let (ty, _) = self.place_ty(place);
        match self.p.types.scalar(ty) {
            Some(s) => {
                if let Some(r) = self.register_place(place) {
                    self.rvalue_scalar(rv, r, s);
                } else {
                    let t = self.fresh();
                    self.rvalue_scalar(rv, t, s);
                    let at = self.place(place);
                    self.emit(Stmt::Store(s, at.ptr, Operand::Register(t)));
                }
            }
            None => {
                let at = self.place(place);
                self.rvalue_memory(rv, at, ty);
            }
        }
    }

    fn rvalue_path(rv: &ix::Rvalue) -> &'static str {
        match rv {
            ix::Rvalue::Use(_) => "Rvalue::Use",
            ix::Rvalue::Repeat(..) => "Rvalue::Repeat",
            ix::Rvalue::Ref(..) => "Rvalue::Ref",
            ix::Rvalue::ThreadLocalRef(_) => "Rvalue::ThreadLocalRef",
            ix::Rvalue::AddressOf(_) => "Rvalue::RawPtr",
            ix::Rvalue::Len(_) => "Rvalue::Len",
            ix::Rvalue::Cast(..) => "Rvalue::Cast",
            ix::Rvalue::BinaryOp(..) | ix::Rvalue::CheckedBinaryOp(..) => "Rvalue::BinaryOp",
            ix::Rvalue::UnaryOp(..) => "Rvalue::UnaryOp",
            ix::Rvalue::Discriminant(_) => "Rvalue::Discriminant",
            ix::Rvalue::Aggregate(..) => "Rvalue::Aggregate",
            ix::Rvalue::CopyForDeref(_) => "Rvalue::CopyForDeref",
            ix::Rvalue::Reborrow(_) => "Rvalue::Reborrow",
        }
    }

    fn borrow(&mut self, rv: &ix::Rvalue) {
        if let ix::Rvalue::Ref(kind, _) = rv {
            let path = match kind {
                ix::BorrowKind::Shared => "BorrowKind::Shared",
                ix::BorrowKind::Mut => "BorrowKind::Mut",
                ix::BorrowKind::Fake => "BorrowKind::Fake",
            };
            self.reach(path, lowered!(assign));
        }
    }

    /// An rvalue whose type lives in a register, into `dst` of element type `dty`.
    fn rvalue_scalar(&mut self, rv: &ix::Rvalue, dst: Reg, dty: Ty) {
        self.reach(Self::rvalue_path(rv), lowered!(assign));
        self.borrow(rv);
        match rv {
            ix::Rvalue::Use(op) => {
                let (v, _) = self.scalar(op);
                self.mov(dst, v);
            }
            ix::Rvalue::CopyForDeref(place) => {
                let (v, _) = self.read_scalar(place);
                self.mov(dst, v);
            }
            ix::Rvalue::Ref(_, place) | ix::Rvalue::AddressOf(place) | ix::Rvalue::Reborrow(place) => {
                let at = self.place(place);
                self.mov(dst, at.ptr);
            }
            ix::Rvalue::ThreadLocalRef(g) => {
                let v = self.p.global_pointer(*g, 0).expect("a thread-local's allocation");
                self.mov(dst, Operand::Constant(v));
            }
            ix::Rvalue::Len(place) => {
                let at = self.place(place);
                let len = self.length(at);
                self.mov(dst, len);
            }
            ix::Rvalue::Cast(kind, op, _) => self.cast_scalar(kind, op, dst, dty),
            ix::Rvalue::BinaryOp(op, a, b) => self.binary_op(*op, a, b, dst, dty),
            ix::Rvalue::UnaryOp(op, a) => self.unary_op(*op, a, dst, dty),
            ix::Rvalue::Discriminant(place) => {
                let at = self.place(place);
                let v = self.discriminant(at.ptr, at.ty, dty);
                self.mov(dst, v);
            }
            ix::Rvalue::Aggregate(ix::Aggregate::RawPtr(_), ops) => {
                self.reach("AggregateKind::RawPtr", lowered!(assign));
                let (v, _) = self.scalar(&ops[0]);
                self.mov(dst, v);
            }
            other => panic!("{other:?} into a register"),
        }
    }

    /// An rvalue whose type lives in memory, written at `at`.
    fn rvalue_memory(&mut self, rv: &ix::Rvalue, at: Addr, ty: TypeId) {
        self.reach(Self::rvalue_path(rv), lowered!(assign));
        self.borrow(rv);
        match rv {
            ix::Rvalue::Use(op) => {
                let src = self.source(op);
                self.write(at.ptr, ty, src);
            }
            ix::Rvalue::CopyForDeref(place) => {
                let from = self.place(place).ptr;
                self.write(at.ptr, ty, Source::Memory(from));
            }
            ix::Rvalue::Ref(_, place) | ix::Rvalue::AddressOf(place) | ix::Rvalue::Reborrow(place) => {
                let src = self.place(place);
                self.wide(at.ptr, ty, src.ptr, src.meta.expect("a reference to an unsized place has metadata"));
            }
            ix::Rvalue::Aggregate(kind, ops) => self.aggregate(kind, ops, at.ptr, ty),
            ix::Rvalue::CheckedBinaryOp(op, a, b) => self.checked(*op, a, b, at.ptr, ty),
            ix::Rvalue::Cast(kind, op, _) => self.cast_memory(kind, op, at.ptr, ty),
            ix::Rvalue::Repeat(op, count) => self.repeat(op, *count, at.ptr, ty),
            ix::Rvalue::UnaryOp(ix::UnOp::PtrMetadata, _)
            | ix::Rvalue::BinaryOp(..)
            | ix::Rvalue::UnaryOp(..)
            | ix::Rvalue::Discriminant(_) => {
                // A value of one scalar kept in memory (an enum like `Ordering`, a newtype): computed, then stored.
                match self.p.types.abi_scalar(ty) {
                    Some(s) => {
                        let t = self.fresh();
                        self.rvalue_scalar(rv, t, s);
                        self.emit(Stmt::Store(s, at.ptr, Operand::Register(t)));
                    }
                    None if self.p.types.size(ty) == 0 => {}
                    None => panic!("{rv:?} into memory of {}", self.p.types.get(ty).name),
                }
            }
            other => {
                self.reach(Self::rvalue_path(other), Reach::Blocked(format!("{other:?} into memory")));
            }
        }
    }

    /// A wide pointer `(data, meta)` written at `ptr` by `ty`'s pair layout.
    fn wide(&mut self, ptr: Operand, ty: TypeId, data: Operand, meta: Operand) {
        let [(o0, t0), (o1, t1)] = self.p.types.pair(ty).expect("a wide pointer type");
        let p0 = self.advance(ptr, o0);
        self.emit(Stmt::Store(t0, p0, data));
        let p1 = self.advance(ptr, o1);
        self.emit(Stmt::Store(t1, p1, meta));
    }

    fn aggregate(&mut self, kind: &ix::Aggregate, ops: &[ix::Operand], ptr: Operand, ty: TypeId) {
        let path = match kind {
            ix::Aggregate::Array(_) => "AggregateKind::Array",
            ix::Aggregate::Tuple => "AggregateKind::Tuple",
            ix::Aggregate::Adt { .. } => "AggregateKind::Adt",
            ix::Aggregate::Closure => "AggregateKind::Closure",
            ix::Aggregate::Coroutine => "AggregateKind::Coroutine",
            ix::Aggregate::CoroutineClosure => "AggregateKind::CoroutineClosure",
            ix::Aggregate::RawPtr(_) => "AggregateKind::RawPtr",
        };
        match kind {
            ix::Aggregate::Coroutine | ix::Aggregate::CoroutineClosure => {
                self.reach(path, Reach::Blocked("coroutines (MIR before StateTransform has no coroutine layout)".into()));
                return;
            }
            ix::Aggregate::RawPtr(_) => {
                self.reach(path, lowered!(assign));
                let (data, _) = self.scalar(&ops[0]);
                let (meta, _) = self.scalar(&ops[1]);
                self.wide(ptr, ty, data, meta);
                return;
            }
            _ => self.reach(path, lowered!(assign)),
        }
        let (variant, union_field) = match kind {
            ix::Aggregate::Adt { variant, active_field } => {
                let is_enum = matches!(self.p.types.get(ty).kind, ix::TypeKind::Adt { kind: ix::AdtKind::Enum, .. });
                (is_enum.then_some(*variant), *active_field)
            }
            _ => (None, None),
        };
        for (i, op) in ops.iter().enumerate() {
            let index = union_field.unwrap_or(i);
            let offset = self.p.types.field_offset(ty, variant, index);
            let fty = self.operand_ty(op).expect("a typed field");
            let at = self.advance(ptr, offset);
            let src = self.source(op);
            self.write(at, fty, src);
        }
        if let Some(v) = variant {
            self.set_discriminant(ptr, ty, v);
        }
    }

    /// `(a op b, overflowed)` written at `ptr` by the tuple's layout.
    fn checked(&mut self, op: ix::BinOp, a: &ix::Operand, b: &ix::Operand, ptr: Operand, ty: TypeId) {
        let (path, wrapped, flag) = match op {
            ix::BinOp::Add => ("BinOp::AddWithOverflow", Op2::Add, Op2::AddOverflows),
            ix::BinOp::Sub => ("BinOp::SubWithOverflow", Op2::Sub, Op2::SubOverflows),
            ix::BinOp::Mul => ("BinOp::MulWithOverflow", Op2::Mul, Op2::MulOverflows),
            other => {
                self.reach("Rvalue::BinaryOp", Reach::Blocked(format!("a checked {other:?}")));
                return;
            }
        };
        self.reach(path, lowered!(assign));
        let (va, s) = self.scalar(a);
        let (vb, _) = self.scalar(b);
        let value = self.binary(wrapped, s, va, vb);
        let overflowed = self.binary(flag, s, va, vb);
        let p0 = self.advance(ptr, self.p.types.field_offset(ty, None, 0));
        self.emit(Stmt::Store(s, p0, value));
        let p1 = self.advance(ptr, self.p.types.field_offset(ty, None, 1));
        self.emit(Stmt::Store(Ty::Boolean, p1, overflowed));
    }

    fn repeat(&mut self, op: &ix::Operand, count: u64, ptr: Operand, ty: TypeId) {
        let elem = self.p.types.elem(ty).expect("a repeated array");
        let stride = self.p.types.size(elem);
        if count == 0 || stride == 0 {
            return;
        }
        let usize = self.usize();
        let i = self.fresh();
        self.mov(i, word(0u8));
        let head = self.p.reserve();
        self.finish(Term::Goto(head));
        self.start(head);
        let more = self.binary(Op2::Lt, usize, Operand::Register(i), word(count));
        let (body, exit) = (self.p.reserve(), self.p.reserve());
        self.finish(Term::Branch(more, body, exit));
        self.start(body);
        let offset = self.binary(Op2::Mul, usize, Operand::Register(i), word(stride));
        let at = self.fresh();
        self.emit(Stmt::Advance(at, ptr, usize, offset));
        let src = self.source(op);
        self.write(Operand::Register(at), elem, src);
        self.emit(Stmt::Binary(i, Op2::Add, usize, Operand::Register(i), word(1u8)));
        self.finish(Term::Goto(head));
        self.start(exit);
    }

    // ---- casts ----

    fn cast_path(kind: &ix::Cast) -> &'static str {
        match kind {
            ix::Cast::PointerExposeAddress => "CastKind::PointerExposeProvenance",
            ix::Cast::PointerWithExposedProvenance => "CastKind::PointerWithExposedProvenance",
            ix::Cast::ReifyFnPointer(_)
            | ix::Cast::UnsafeFnPointer
            | ix::Cast::ClosureFnPointer(_)
            | ix::Cast::MutToConstPointer
            | ix::Cast::ArrayToPointer
            | ix::Cast::Unsize(_) => "CastKind::PointerCoercion",
            ix::Cast::IntToInt => "CastKind::IntToInt",
            ix::Cast::FloatToInt => "CastKind::FloatToInt",
            ix::Cast::FloatToFloat => "CastKind::FloatToFloat",
            ix::Cast::IntToFloat => "CastKind::IntToFloat",
            ix::Cast::PtrToPtr => "CastKind::PtrToPtr",
            ix::Cast::FnPtrToPtr => "CastKind::FnPtrToPtr",
            ix::Cast::Transmute => "CastKind::Transmute",
            ix::Cast::Subtype => "CastKind::Subtype",
        }
    }

    fn cast_scalar(&mut self, kind: &ix::Cast, op: &ix::Operand, dst: Reg, dty: Ty) {
        self.reach(Self::cast_path(kind), lowered!(assign));
        match kind {
            ix::Cast::IntToInt
            | ix::Cast::FloatToInt
            | ix::Cast::FloatToFloat
            | ix::Cast::IntToFloat
            | ix::Cast::PointerExposeAddress
            | ix::Cast::PointerWithExposedProvenance => {
                let (v, s) = self.scalar(op);
                self.emit(Stmt::Unary(dst, Op1::Convert(dty), s, v));
            }
            ix::Cast::ReifyFnPointer(i) | ix::Cast::ClosureFnPointer(i) => {
                let f = self.p.function_pointer(*i);
                self.mov(dst, Operand::Constant(f));
            }
            ix::Cast::Transmute => match self.operand_scalar_ty(op) {
                Some(_) => {
                    let (v, s) = self.scalar(op);
                    self.emit(Stmt::Unary(dst, Op1::Bitcast(dty), s, v));
                }
                None => {
                    let from = self.memory(op);
                    self.emit(Stmt::Load(dst, dty, from));
                }
            },
            ix::Cast::PtrToPtr
            | ix::Cast::FnPtrToPtr
            | ix::Cast::UnsafeFnPointer
            | ix::Cast::MutToConstPointer
            | ix::Cast::ArrayToPointer
            | ix::Cast::Subtype => match self.operand_scalar_ty(op) {
                Some(_) => {
                    let (v, _) = self.scalar(op);
                    self.mov(dst, v);
                }
                None => {
                    // A wide pointer made thin: its data pointer.
                    let from = self.memory(op);
                    let ty = self.operand_ty(op).expect("a typed operand");
                    let [(o0, t0), _] = self.p.types.pair(ty).expect("a wide pointer");
                    let p0 = self.advance(from, o0);
                    self.emit(Stmt::Load(dst, t0, p0));
                }
            },
            ix::Cast::Unsize(_) => panic!("an unsizing cast into a register"),
        }
    }

    fn cast_memory(&mut self, kind: &ix::Cast, op: &ix::Operand, ptr: Operand, ty: TypeId) {
        self.reach(Self::cast_path(kind), lowered!(assign));
        match kind {
            ix::Cast::Unsize(meta) => {
                let data = match self.operand_scalar_ty(op) {
                    Some(_) => self.scalar(op).0,
                    None => {
                        // A smart pointer (`Box<T>`): its one pointer is at its start.
                        let from = self.memory(op);
                        let address = self.p.types.address();
                        self.load(address, from)
                    }
                };
                let meta = match meta {
                    ix::Metadata::Length(n) => word(*n),
                    ix::Metadata::VTable(g) => match self.p.global_pointer(*g, 0) {
                        Some(v) => Operand::Constant(v),
                        None => {
                            self.reach("CastKind::PointerCoercion", Reach::Blocked("a vtable the intake does not give".into()));
                            return;
                        }
                    },
                    ix::Metadata::Unresolved(..) => {
                        self.reach("CastKind::PointerCoercion", Reach::Blocked("trait upcasting (dyn to dyn)".into()));
                        return;
                    }
                };
                self.wide(ptr, ty, data, meta);
            }
            _ => {
                // Every other cast into memory keeps the bits: a wide pointer copied, or a transmute.
                let src = self.source(op);
                self.write(ptr, ty, src);
            }
        }
    }

    // ---- operators ----

    fn binary_op(&mut self, op: ix::BinOp, a: &ix::Operand, b: &ix::Operand, dst: Reg, dty: Ty) {
        use ix::BinOp as B;
        let path = match op {
            B::Add => "BinOp::Add",
            B::AddUnchecked => "BinOp::AddUnchecked",
            B::Sub => "BinOp::Sub",
            B::SubUnchecked => "BinOp::SubUnchecked",
            B::Mul => "BinOp::Mul",
            B::MulUnchecked => "BinOp::MulUnchecked",
            B::Div => "BinOp::Div",
            B::Rem => "BinOp::Rem",
            B::BitXor => "BinOp::BitXor",
            B::BitAnd => "BinOp::BitAnd",
            B::BitOr => "BinOp::BitOr",
            B::Shl => "BinOp::Shl",
            B::ShlUnchecked => "BinOp::ShlUnchecked",
            B::Shr => "BinOp::Shr",
            B::ShrUnchecked => "BinOp::ShrUnchecked",
            B::Eq => "BinOp::Eq",
            B::Lt => "BinOp::Lt",
            B::Le => "BinOp::Le",
            B::Ne => "BinOp::Ne",
            B::Ge => "BinOp::Ge",
            B::Gt => "BinOp::Gt",
            B::Cmp => "BinOp::Cmp",
            B::Offset => "BinOp::Offset",
        };
        self.reach(path, lowered!(assign));
        let (va, ta) = self.scalar(a);
        let (vb, tb) = self.scalar(b);
        let rule_op = match op {
            B::Add | B::AddUnchecked => Op2::Add,
            B::Sub | B::SubUnchecked => Op2::Sub,
            B::Mul | B::MulUnchecked => Op2::Mul,
            B::Div => Op2::Div,
            B::Rem => Op2::Rem,
            B::BitXor => Op2::Xor,
            B::BitAnd => Op2::And,
            B::BitOr => Op2::Or,
            B::Shl | B::ShlUnchecked => Op2::Shl,
            B::Shr | B::ShrUnchecked => Op2::Shr,
            B::Eq => Op2::Eq,
            B::Lt => Op2::Lt,
            B::Le => Op2::Le,
            B::Ne => Op2::Ne,
            B::Ge => Op2::Ge,
            B::Gt => Op2::Gt,
            B::Cmp => Op2::Cmp,
            B::Offset => {
                let pointee = self.operand_ty(a).and_then(|t| self.p.types.pointee(t)).expect("an offset pointer");
                let size = self.p.types.size(pointee);
                let delta = self.binary(Op2::Mul, tb, vb, word(size));
                self.emit(Stmt::Advance(dst, va, tb, delta));
                return;
            }
        };
        match (ta, rule_op) {
            // Pointers compare by address: equality on the values (provenance and address), order on addresses.
            (Ty::Address { .. }, Op2::Eq | Op2::Ne) => self.emit(Stmt::Binary(dst, rule_op, ta, va, vb)),
            (Ty::Address { .. }, _) => {
                let usize = self.usize();
                let (x, y) = (self.fresh(), self.fresh());
                self.emit(Stmt::Unary(x, Op1::Convert(usize), ta, va));
                self.emit(Stmt::Unary(y, Op1::Convert(usize), ta, vb));
                self.compare(rule_op, usize, Operand::Register(x), Operand::Register(y), dst, dty);
            }
            _ => self.compare(rule_op, ta, va, vb, dst, dty),
        }
    }

    /// `a op b` in `ty` into `dst`; `cmp` gives −1/0/1 in `ty`, converted to the destination's type.
    fn compare(&mut self, op: Op2, ty: Ty, a: Operand, b: Operand, dst: Reg, dty: Ty) {
        if op == Op2::Cmp {
            let t = self.binary(Op2::Cmp, ty, a, b);
            self.emit(Stmt::Unary(dst, Op1::Convert(dty), ty, t));
        } else {
            self.emit(Stmt::Binary(dst, op, ty, a, b));
        }
    }

    fn unary_op(&mut self, op: ix::UnOp, a: &ix::Operand, dst: Reg, dty: Ty) {
        match op {
            ix::UnOp::Not | ix::UnOp::Neg => {
                self.reach(if op == ix::UnOp::Not { "UnOp::Not" } else { "UnOp::Neg" }, lowered!(assign));
                let (v, s) = self.scalar(a);
                let rule_op = if op == ix::UnOp::Not { Op1::Not } else { Op1::Neg };
                self.emit(Stmt::Unary(dst, rule_op, s, v));
            }
            ix::UnOp::PtrMetadata => {
                self.reach("UnOp::PtrMetadata", lowered!(assign));
                let ty = self.operand_ty(a).expect("a typed pointer");
                let from = self.memory(a);
                let [_, (o1, t1)] = self.p.types.pair(ty).expect("a wide pointer's metadata");
                let p1 = self.advance(from, o1);
                self.emit(Stmt::Load(dst, t1, p1));
                let _ = dty;
            }
        }
    }

    // ---- enums ----

    /// The discriminant of the `ty` value at `ptr`, read through rustc's tag encoding, as `dty`.
    fn discriminant(&mut self, ptr: Operand, ty: TypeId, dty: Ty) -> Operand {
        let types = self.p.types;
        let ix::TypeKind::Adt { kind: ix::AdtKind::Enum, variants, .. } = &types.get(ty).kind else {
            return word(0u8);
        };
        let layout = types.layout(ty);
        let bits = match dty {
            Ty::Integer { bits, .. } => bits,
            _ => u128::BITS as u64,
        };
        match &layout.variants {
            ix::Variants::Empty => word(0u8),
            ix::Variants::Single { index } => word(truncate(variants[*index].discriminant, bits)),
            ix::Variants::Multiple { tag, encoding, tag_field, .. } => {
                let offset = types.field_offset(ty, None, *tag_field);
                let tag_ty = types.primitive(tag.primitive);
                let tag_bits = types.primitive_size(tag.primitive) * BYTE_BITS;
                let at = self.advance(ptr, offset);
                let mut raw = self.load(tag_ty, at);
                let signed = matches!(tag.primitive, ix::Primitive::Int { signed: true, .. });
                if let Ty::Address { .. } = tag_ty {
                    let t = self.fresh();
                    self.emit(Stmt::Address(t, raw));
                    raw = Operand::Register(t);
                }
                let raw_ty = Ty::Integer { bits: tag_bits, signed };
                let unsigned = Ty::Integer { bits: tag_bits, signed: false };
                let index = match encoding {
                    ix::TagEncoding::Direct => raw,
                    ix::TagEncoding::Niche { untagged_variant, niche_first, niche_last, niche_start } => {
                        let start = truncate(*niche_start, tag_bits);
                        let relative = self.binary(Op2::Sub, unsigned, raw, word(start));
                        let span = (niche_last - niche_first) as u128;
                        let niched = self.binary(Op2::Le, unsigned, relative, word(span));
                        let candidate = self.binary(Op2::Add, unsigned, relative, word(*niche_first as u128));
                        let t = self.fresh();
                        self.emit(Stmt::Ternary(t, Op3::Select, unsigned, niched, candidate, word(*untagged_variant as u128)));
                        // Niche-encoded variants' discriminants are their indices (rustc's `TagEncoding::Niche`).
                        let d = self.fresh();
                        self.emit(Stmt::Unary(d, Op1::Convert(dty), unsigned, Operand::Register(t)));
                        return Operand::Register(d);
                    }
                };
                let d = self.fresh();
                self.emit(Stmt::Unary(d, Op1::Convert(dty), raw_ty, index));
                Operand::Register(d)
            }
        }
    }

    /// Write variant `v`'s tag into the `ty` value at `ptr`.
    fn set_discriminant(&mut self, ptr: Operand, ty: TypeId, v: usize) {
        let types = self.p.types;
        let ix::TypeKind::Adt { variants, .. } = &types.get(ty).kind else { return };
        let ix::Variants::Multiple { tag, encoding, tag_field, .. } = &types.layout(ty).variants else { return };
        let offset = types.field_offset(ty, None, *tag_field);
        let tag_ty = types.primitive(tag.primitive);
        let tag_bits = types.primitive_size(tag.primitive) * BYTE_BITS;
        let value = match encoding {
            ix::TagEncoding::Direct => truncate(variants[v].discriminant, tag_bits),
            ix::TagEncoding::Niche { untagged_variant, niche_first, niche_start, .. } => {
                if v == *untagged_variant {
                    return;
                }
                truncate(((v - niche_first) as u128).wrapping_add(*niche_start), tag_bits)
            }
        };
        let at = self.advance(ptr, offset);
        let v = match tag_ty {
            Ty::Address { .. } => Value::Loose(value),
            _ => Value::Word(value),
        };
        self.emit(Stmt::Store(tag_ty, at, Operand::Constant(v)));
    }

    // ---- terminators ----

    fn unwind(&self, u: ix::Unwind) -> Unwind {
        match u {
            ix::Unwind::Continue => Unwind::Continue,
            ix::Unwind::Unreachable => Unwind::Unreachable,
            ix::Unwind::Terminate => Unwind::Terminate,
            ix::Unwind::Cleanup(b) => Unwind::Cleanup(self.blocks[b]),
        }
    }

    fn target(&mut self, target: Option<ix::BlockId>) -> Term {
        match target {
            Some(b) => Term::Goto(self.blocks[b]),
            None => Term::Unreachable,
        }
    }

    fn terminator(&mut self, t: &ix::Terminator) {
        match t {
            ix::Terminator::Goto(b) => {
                self.reach("TerminatorKind::Goto", lowered!(terminator));
                self.finish(Term::Goto(self.blocks[*b]));
            }
            ix::Terminator::SwitchInt { discr, branches, otherwise } => {
                self.reach("TerminatorKind::SwitchInt", lowered!(terminator));
                let (v, _) = self.scalar(discr);
                let arms = branches.iter().map(|&(value, b)| (value, self.blocks[b])).collect();
                self.finish(Term::Switch(v, arms, self.blocks[*otherwise]));
            }
            ix::Terminator::Resume => {
                self.reach("TerminatorKind::UnwindResume", lowered!(terminator));
                self.finish(Term::ResumeUnwind);
            }
            ix::Terminator::Abort => {
                // The raiser called with `terminate` as its unwind: the raise ends the lane as `terminated`.
                self.reach("TerminatorKind::UnwindTerminate", lowered!(terminator));
                let r = self.fresh();
                let raiser = self.p.raiser;
                self.finish_into(|next| Term::Call {
                    callee: raiser,
                    args: vec![word(0u8), word(0u8)],
                    result: r,
                    next,
                    unwind: Unwind::Terminate,
                });
                self.finish(Term::Unreachable);
            }
            ix::Terminator::Return => {
                self.reach("TerminatorKind::Return", lowered!(terminator));
                let value = match self.homes[0] {
                    Home::Mem(0) => word(0u8),
                    Home::Reg(r) => Operand::Register(r),
                    Home::Mem(r) => {
                        let s = self.p.types.scalar(self.body.locals[0]).expect("a register return value");
                        self.load(s, Operand::Register(r))
                    }
                };
                for r in self.frees.clone() {
                    self.emit(Stmt::Free(Operand::Register(r)));
                }
                self.finish(Term::Return(value));
            }
            ix::Terminator::Unreachable => {
                self.reach("TerminatorKind::Unreachable", lowered!(terminator));
                self.finish(Term::Unreachable);
            }
            ix::Terminator::Drop { place, glue, target, unwind } => {
                self.reach("TerminatorKind::Drop", lowered!(terminator));
                let Some(glue) = glue else {
                    self.finish(Term::Goto(self.blocks[*target]));
                    return;
                };
                let at = self.place(place);
                let arg_ty = self.p.intake.instances[*glue].abi_args[0];
                let arg = match at.meta {
                    None => at.ptr,
                    Some(meta) => {
                        let m = self.allocate(arg_ty);
                        self.wide(Operand::Register(m), arg_ty, at.ptr, meta);
                        Operand::Register(m)
                    }
                };
                let r = self.fresh();
                let callee = self.p.function_of[*glue];
                let next = self.blocks[*target];
                let unwind = self.unwind(*unwind);
                self.finish(Term::Call { callee, args: vec![word(0u8), arg], result: r, next, unwind });
            }
            ix::Terminator::Call { callee, args, rust_call, destination, target, unwind, location } => {
                self.reach("TerminatorKind::Call", lowered!(terminator));
                self.call(callee, args, *rust_call, destination, *target, *unwind, location.as_ref());
            }
            ix::Terminator::Assert { cond, expected, msg, target, unwind } => {
                self.reach("TerminatorKind::Assert", lowered!(terminator));
                self.reach(&msg.kind, lowered!(terminator));
                let (v, _) = self.scalar(cond);
                let fail = self.p.reserve();
                let ok = self.blocks[*target];
                let term = if *expected { Term::Branch(v, ok, fail) } else { Term::Branch(v, fail, ok) };
                self.finish(term);
                // A failed assertion panics with its message: the raiser, called with the assertion's unwind.
                self.start(fail);
                let message = Value::Pointer { allocation: self.p.messages[&msg.description], offset: 0 };
                let r = self.fresh();
                let raiser = self.p.raiser;
                let unwind = self.unwind(*unwind);
                self.finish_into(|next| Term::Call {
                    callee: raiser,
                    args: vec![word(0u8), Operand::Constant(message)],
                    result: r,
                    next,
                    unwind,
                });
                self.finish(Term::Unreachable);
            }
            ix::Terminator::InlineAsm { .. } => {
                self.reach("TerminatorKind::InlineAsm", Reach::Blocked("inline assembly has no lane meaning".into()));
                self.finish(Term::Unreachable);
            }
        }
    }

    /// The arguments of a call by the calling convention (see the module's documentation), and the temporaries
    /// the caller made for copied arguments.
    fn arguments(&mut self, args: &[ix::Operand], rust_call: bool) -> (Vec<Operand>, Vec<Reg>) {
        let mut out = Vec::new();
        let mut temps = Vec::new();
        let spread = if rust_call { args.len().checked_sub(1) } else { None };
        for (i, op) in args.iter().enumerate() {
            let ty = self.operand_ty(op);
            let pass = self.pass(op, &mut temps);
            if Some(i) == spread {
                let ty = ty.expect("a typed tuple");
                let fields = match &self.p.types.get(ty).kind {
                    ix::TypeKind::Tuple(fields) => fields.clone(),
                    _ => vec![ty],
                };
                for (j, fty) in fields.into_iter().enumerate() {
                    let at = self.advance(pass, self.p.types.field_offset(ty, None, j));
                    match self.p.types.scalar(fty) {
                        Some(s) => out.push(self.load(s, at)),
                        None => out.push(at),
                    }
                }
            } else {
                out.push(pass);
            }
        }
        (out, temps)
    }

    /// One argument as it is passed: a value, the moved place's address, or a copy's address.
    fn pass(&mut self, op: &ix::Operand, temps: &mut Vec<Reg>) -> Operand {
        if self.operand_scalar_ty(op).is_some() {
            return self.scalar(op).0;
        }
        let from = self.memory(op);
        if let ix::Operand::Move(_) = op {
            return from;
        }
        let ty = self.operand_ty(op).expect("a typed argument");
        let t = self.allocate(ty);
        self.write(Operand::Register(t), ty, Source::Memory(from));
        temps.push(t);
        Operand::Register(t)
    }

    fn call(
        &mut self,
        callee: &ix::Callee,
        args: &[ix::Operand],
        rust_call: bool,
        destination: &ix::Place,
        target: Option<ix::BlockId>,
        unwind: ix::Unwind,
        location: Option<&ix::CallerLocation>,
    ) {
        let intake = self.p.intake;
        let (dest_ty, _) = self.place_ty(destination);
        let dest_scalar = self.p.types.scalar(dest_ty);
        if let ix::Callee::Instance(i) = callee {
            if let ix::InstanceKind::Intrinsic { name } = &intake.instances[*i].kind {
                if intake.instances[*i].body.is_none() {
                    self.intrinsic(name, args, destination, target, location);
                    return;
                }
                self.reach(&format!("core::intrinsics::{name}"), lowered!(call));
            }
        }
        let ret = match dest_scalar {
            Some(_) => word(0u8),
            None => self.place(destination).ptr,
        };
        let (mut passed, temps) = self.arguments(args, rust_call);
        if let ix::Callee::Instance(i) = callee {
            if intake.instances[*i].caller_location {
                passed.push(self.caller_location(location));
            }
        }
        let result = match (dest_scalar, self.register_place(destination)) {
            (Some(_), Some(r)) => r,
            _ => self.fresh(),
        };
        let import = match callee {
            ix::Callee::Instance(i) if intake.instances[*i].foreign => super::imports::import_of(intake, *i),
            _ => None,
        };
        if let Some(k) = import {
            // A call of a foreign function: its import's lowering, with every argument the call passes (C10).
            let mut b = super::imports::Builder {
                p: &mut *self.p,
                next: self.next,
                current: self.current,
                statements: std::mem::take(&mut self.statements),
            };
            super::imports::call(&mut b, k, &passed, result);
            let (next, current, statements) = (b.next, b.current, b.statements);
            self.next = next;
            self.current = current;
            self.statements = statements;
            self.after_call(destination, dest_scalar, result, temps, target);
            return;
        }
        let unwind = self.unwind(unwind);
        let next = self.p.reserve();
        let term = match callee {
            ix::Callee::Instance(i) => match intake.instances[*i].kind {
                ix::InstanceKind::Virtual { index } => {
                    // A call through a vtable: the receiver is a wide pointer; the method's pointer is the vtable's
                    // entry `index`, and the method takes the receiver's data pointer.
                    let receiver_ty = self.operand_ty(&args[0]).expect("a typed receiver");
                    let Some([(o0, t0), (o1, t1)]) = self.p.types.pair(receiver_ty) else {
                        // The receiver is the unsized value itself (`move *b` in `Box<dyn FnOnce>::call_once`,
                        // unsized fn params), passed as its place's wide pointer.
                        let why = "a virtual call whose receiver is an unsized value (Box<dyn FnOnce>::call_once)";
                        self.reach("TerminatorKind::Call", Reach::Blocked(why.into()));
                        self.finish(Term::Unreachable);
                        self.start(next);
                        self.finish(Term::Unreachable);
                        return;
                    };
                    let receiver = match self.operand_scalar_ty(&args[0]) {
                        None => self.memory(&args[0]),
                        Some(_) => panic!("a virtual call's receiver is a wide pointer"),
                    };
                    let p0 = self.advance(receiver, o0);
                    let data = self.load(t0, p0);
                    let p1 = self.advance(receiver, o1);
                    let vtable = self.load(t1, p1);
                    let slot = self.advance(vtable, index * self.p.intake.pointer_bytes);
                    let address = self.p.types.address();
                    let method = self.load(address, slot);
                    passed[0] = data;
                    self.dispatch(method, ret, passed, result, next, unwind)
                }
                _ => {
                    let mut all = vec![ret];
                    all.extend(passed);
                    Term::Call { callee: self.p.function_of[*i], args: all, result, next, unwind }
                }
            },
            ix::Callee::Pointer(op) => {
                let (f, _) = self.scalar(op);
                self.dispatch(f, ret, passed, result, next, unwind)
            }
        };
        self.finish(term);
        self.start(next);
        self.after_call(destination, dest_scalar, result, temps, target);
    }

    /// After a call returns: its value stored when the destination is in memory, the copied arguments freed, then
    /// the call's target.
    fn after_call(&mut self, destination: &ix::Place, dest_scalar: Option<Ty>, result: Reg, temps: Vec<Reg>, target: Option<ix::BlockId>) {
        if let (Some(s), None) = (dest_scalar, self.register_place(destination)) {
            let at = self.place(destination);
            self.emit(Stmt::Store(s, at.ptr, Operand::Register(result)));
        }
        for t in temps {
            self.emit(Stmt::Free(Operand::Register(t)));
        }
        let term = self.target(target);
        self.finish(term);
    }

    /// A call through a function pointer: `Term.dispatch` over the function table, the selector the pointer's
    /// distance from the first function's address (each function's static is one byte, laid out first).
    fn dispatch(&mut self, f: Operand, ret: Operand, passed: Vec<Operand>, result: Reg, next: BlockId, unwind: Unwind) -> Term {
        let usize = self.usize();
        let a = self.fresh();
        self.emit(Stmt::Address(a, f));
        let selector = self.binary(Op2::Sub, usize, Operand::Register(a), word(FIRST_ADDRESS));
        let candidates = self.p.candidates();
        let mut args = vec![ret];
        args.extend(passed);
        Term::Dispatch { selector, candidates, args, result, next, unwind }
    }

    /// The caller location a call passes (`&'static Location`): the instance's own, or a constant.
    fn caller_location(&mut self, location: Option<&ix::CallerLocation>) -> Operand {
        match location.expect("rustc gives a caller location for a call that passes one") {
            ix::CallerLocation::Caller => Operand::Register(self.location.expect("a #[track_caller] instance")),
            ix::CallerLocation::Constant(c) => {
                let s = self.p.types.scalar(c.ty).expect("a location is a thin reference");
                Operand::Constant(self.constant_value(c, s))
            }
        }
    }

    /// An intrinsic without a fallback body, lowered to lane statements.
    fn intrinsic(
        &mut self,
        name: &str,
        args: &[ix::Operand],
        destination: &ix::Place,
        target: Option<ix::BlockId>,
        location: Option<&ix::CallerLocation>,
    ) {
        let path = format!("core::intrinsics::{name}");
        let value = match name {
            // `caller_location()`: the location the call passes, as rustc's codegen computes it.
            "caller_location" => self.caller_location(location),
            _ => {
                self.reach(&path, Reach::Blocked(format!("intrinsic {name} ({} arguments) has no lowering yet", args.len())));
                self.finish(Term::Unreachable);
                return;
            }
        };
        self.reach(&path, lowered!(intrinsic));
        self.set_scalar(destination, value);
        let term = self.target(target);
        self.finish(term);
    }

    /// Write a register value to a place whose type lives in a register.
    fn set_scalar(&mut self, place: &ix::Place, value: Operand) {
        match self.register_place(place) {
            Some(r) => self.mov(r, value),
            None => {
                let (ty, _) = self.place_ty(place);
                let s = self.p.types.scalar(ty).expect("a register value");
                let at = self.place(place);
                self.emit(Stmt::Store(s, at.ptr, value));
            }
        }
    }
}

/// Locals whose address a body takes (a borrow, raw pointer or drop of a place based on the local itself).
fn address_taken(body: &ix::Body) -> HashSet<Local> {
    let mut out = HashSet::new();
    let mut base = |p: &ix::Place| {
        if !matches!(p.projection.first(), Some(ix::Projection::Deref)) {
            out.insert(p.local);
        }
    };
    for b in &body.blocks {
        for s in &b.statements {
            if let ix::Statement::Assign(_, ix::Rvalue::Ref(_, p) | ix::Rvalue::AddressOf(p) | ix::Rvalue::Reborrow(p)) = s {
                base(p);
            }
        }
        if let ix::Terminator::Drop { place, glue: Some(_), .. } = &b.terminator {
            base(place);
        }
    }
    out
}

/// `value` modulo 2^bits.
fn truncate(value: u128, bits: u64) -> u128 {
    if bits >= u128::BITS as u64 { value } else { value & ((1u128 << bits) - 1) }
}
