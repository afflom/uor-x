//! What the target's standard library reaches of the platform: every foreign item (an `extern` block's function
//! or static) that a body of `std` reaches, through the bodies of every crate it calls (docs/completeness.md C10).
//!
//! The walk starts at every body `std` has (its functions, closures and statics' initialisers) and follows, in
//! rustc's own MIR (`optimized_mir`, built with `-Zalways-encode-mir` for every crate of the graph), each function
//! item a body names (calls and function pointers alike), each closure or coroutine it builds, and each static a
//! constant points into. Bodies are generic, so a callee is followed by its definition, whatever its arguments. A
//! foreign item reached is a row of the import register ([`uorx_intake::imports`]), with the modules of the bodies
//! that name it (`std::sys::fs`, `alloc::alloc`, ...).

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};

use rustc_hir::def::DefKind;
use rustc_hir::def_id::DefId;
use rustc_hir::definitions::DefPathData;
use rustc_middle::mir::interpret::{GlobalAlloc, Scalar};
use rustc_middle::mir::visit::Visitor;
use rustc_middle::mir::{self, ConstOperand, Location, Rvalue};
use rustc_middle::ty::{self, TyCtxt};
use rustc_span::sym;

use uorx_intake::imports::{Reached, ReachedItem};

/// Every foreign item `std` reaches, by symbol.
pub fn std_imports(tcx: TyCtxt<'_>) -> Vec<Reached> {
    let Some(std) = tcx.crates(()).iter().copied().find(|&c| tcx.crate_name(c) == sym::std) else {
        return Vec::new();
    };
    let libm = super::link::Libm::new(tcx);
    let mut walk = Walk { tcx, seen: HashSet::new(), queue: VecDeque::new(), found: BTreeMap::new(), from: None, libm };
    for index in 0..tcx.num_extern_def_ids(std) {
        let def = DefId { krate: std, index: rustc_hir::def_id::DefIndex::from_usize(index) };
        walk.push(def, def);
    }
    while let Some(def) = walk.queue.pop_front() {
        walk.from = Some(def);
        walk.visit_item(def);
    }
    walk.found.into_values().collect()
}

struct Walk<'tcx> {
    tcx: TyCtxt<'tcx>,
    seen: HashSet<DefId>,
    /// Bodies to read.
    queue: VecDeque<DefId>,
    found: BTreeMap<String, Reached>,
    from: Option<DefId>,
    libm: super::link::Libm,
}

impl<'tcx> Walk<'tcx> {
    /// Reach `def` from the body `origin` names it in: a foreign item is recorded (for every body that names it), a
    /// trait's method reaches every implementation of it, anything else is read once.
    fn push(&mut self, def: DefId, origin: DefId) {
        let tcx = self.tcx;
        if tcx.is_foreign_item(def) {
            self.record(def, origin);
            return;
        }
        if !self.seen.insert(def) {
            return;
        }
        if let Some(trait_def) = tcx.trait_of_assoc(def) {
            for implementation in tcx.all_impls(trait_def) {
                if let Some(&item) = tcx.impl_item_implementor_ids(implementation).get(&def) {
                    self.push(item, origin);
                }
            }
        }
        self.queue.push_back(def);
    }

    /// Read one definition: a body is walked; a static's initialiser is followed.
    fn visit_item(&mut self, def: DefId) {
        let tcx = self.tcx;
        match tcx.def_kind(def) {
            DefKind::Static { .. } => {
                if let Ok(alloc) = tcx.eval_static_initializer(def) {
                    self.provenance(alloc.inner().provenance().ptrs().iter().map(|(_, p)| p.alloc_id()));
                }
            }
            DefKind::Fn | DefKind::AssocFn | DefKind::Closure | DefKind::SyntheticCoroutineBody
                if tcx.is_mir_available(def) =>
            {
                let body = tcx.optimized_mir(def);
                self.visit_body(body);
            }
            _ => {}
        }
    }

    /// Follow the allocations a constant or initialiser points into: functions, statics, memory.
    fn provenance(&mut self, ids: impl Iterator<Item = rustc_middle::mir::interpret::AllocId>) {
        let origin = self.from.expect("a walk's origin");
        let mut pending: Vec<_> = ids.collect();
        let mut seen = HashSet::new();
        while let Some(id) = pending.pop() {
            if !seen.insert(id) {
                continue;
            }
            match self.tcx.try_get_global_alloc(id) {
                Some(GlobalAlloc::Function { instance }) => self.push(instance.def_id(), origin),
                Some(GlobalAlloc::Static(def)) => self.push(def, origin),
                Some(GlobalAlloc::Memory(alloc)) => {
                    pending.extend(alloc.inner().provenance().ptrs().iter().map(|(_, p)| p.alloc_id()))
                }
                _ => {}
            }
        }
    }

    /// A foreign item reached: its symbol, path, ABI and signature, and the module of the body that names it.
    fn record(&mut self, def: DefId, origin: DefId) {
        let tcx = self.tcx;
        let symbol = super::link::import_symbol(tcx, def, tcx.symbol_name(ty::Instance::mono(tcx, def)).name.to_string());
        let libm = self.libm.resolve(tcx, def).map(|f| tcx.def_path_str(f));
        let family = family(tcx, origin);
        let row = self.found.entry(symbol.clone()).or_insert_with(|| {
            let abi = tcx
                .foreign_modules(def.krate)
                .values()
                .find(|m| m.foreign_items.contains(&def))
                .map(|m| m.abi.as_str().to_string())
                .unwrap_or_default();
            let item = match tcx.def_kind(def) {
                DefKind::Static { .. } => ReachedItem::Static {
                    ty: tcx.type_of(def).instantiate_identity().skip_norm_wip().to_string(),
                    weak: tcx.codegen_fn_attrs(def).import_linkage.is_some(),
                },
                _ => ReachedItem::Function { signature: tcx.fn_sig(def).instantiate_identity().skip_norm_wip().to_string() },
            };
            let name = tcx.item_name(def).to_string();
            Reached { symbol, name, path: tcx.def_path_str(def), abi, item, libm, families: BTreeSet::new() }
        });
        row.families.insert(family);
    }
}

impl<'tcx> Visitor<'tcx> for Walk<'tcx> {
    fn visit_const_operand(&mut self, constant: &ConstOperand<'tcx>, location: Location) {
        let origin = self.from.expect("a walk's origin");
        if let ty::FnDef(def, _) = constant.const_.ty().kind() {
            self.push(*def, origin);
        }
        match constant.const_ {
            mir::Const::Val(mir::ConstValue::Scalar(Scalar::Ptr(ptr, _)), _) => {
                self.provenance(std::iter::once(ptr.provenance.alloc_id()))
            }
            mir::Const::Val(mir::ConstValue::Indirect { alloc_id, .. }, _) => {
                self.provenance(std::iter::once(alloc_id))
            }
            mir::Const::Val(mir::ConstValue::Slice { alloc_id, .. }, _) => self.provenance(std::iter::once(alloc_id)),
            _ => {}
        }
        self.super_const_operand(constant, location);
    }

    fn visit_rvalue(&mut self, rvalue: &Rvalue<'tcx>, location: Location) {
        let origin = self.from.expect("a walk's origin");
        if let Rvalue::Aggregate(kind, _) = rvalue {
            match **kind {
                mir::AggregateKind::Closure(def, _)
                | mir::AggregateKind::Coroutine(def, _)
                | mir::AggregateKind::CoroutineClosure(def, _) => self.push(def, origin),
                _ => {}
            }
        }
        if let Rvalue::ThreadLocalRef(def) = rvalue {
            self.push(*def, origin);
        }
        self.super_rvalue(rvalue, location);
    }
}

/// The module a body is in: its crate's module under `sys` (`std::sys::fs`, `std::sys::net`, ...), else its crate's
/// first module (`alloc::alloc`), from rustc's def path (`DefPathData::TypeNs`).
fn family(tcx: TyCtxt<'_>, def: DefId) -> String {
    let names: Vec<String> = tcx
        .def_path(def)
        .data
        .iter()
        .filter_map(|d| match d.data {
            DefPathData::TypeNs(name) => Some(name.to_string()),
            _ => None,
        })
        .collect();
    let crate_name = tcx.crate_name(def.krate).to_string();
    let sys = names.iter().position(|n| n == "sys");
    let module = match sys {
        Some(at) => names.get(at + 1),
        None => names.first(),
    };
    match module {
        Some(m) if sys.is_some() => format!("{crate_name}::sys::{m}"),
        Some(m) => format!("{crate_name}::{m}"),
        None => crate_name,
    }
}
