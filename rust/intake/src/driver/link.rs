//! How a foreign item is linked (docs/completeness.md C10): the name a host is asked for it by, and the foreign math
//! functions the package itself defines in Rust.
//!
//! * A wasm import (`#[link(wasm_import_module = "...")]`) is asked for by its module and field, `module::field`
//!   (the field is its `#[link_name]`, else its name); rustc mangles its symbol, which names nothing on the host.
//! * A C math function (`cbrt`, `atan2f`, ...) resolves to the pure-Rust `libm` the standard library's
//!   `compiler_builtins` carries (`compiler_builtins::math::libm_math`, the `libm` crate's sources), when that crate
//!   has a function of the same name and the same signature: the call is compiled through the same lowering as the
//!   rest of the package, so math has MIR and the same bits on every host.

use std::collections::HashMap;

use rustc_hir::def::DefKind;
use rustc_hir::def_id::{DefId, DefIndex};
use rustc_middle::ty::{FloatTy, TyCtxt};

/// The module of `compiler_builtins` that holds the `libm` crate's sources.
const LIBM_MODULE: &str = "libm_math";
const COMPILER_BUILTINS: &str = "compiler_builtins";
/// C's suffix of a `float` math function (`sinf`), whose `double` one has none (`sin`).
const C_FLOAT_SUFFIX: &str = "f";
/// The separator of a wasm import's module and field in its symbol (a `:` is in no C identifier).
const MODULE_FIELD: &str = "::";

/// The symbol a host is asked for the foreign item `def` by (rustc's `symbol` unless it is a wasm import).
pub fn import_symbol(tcx: TyCtxt<'_>, def: DefId, symbol: String) -> String {
    match tcx.wasm_import_module_map(def.krate).get(&def) {
        Some(module) => {
            let field = tcx.codegen_fn_attrs(def).symbol_name.unwrap_or_else(|| tcx.item_name(def));
            format!("{module}{MODULE_FIELD}{field}")
        }
        None => symbol,
    }
}

/// The `libm` functions with MIR, by name.
pub struct Libm {
    by_name: HashMap<String, Vec<DefId>>,
}

impl Libm {
    pub fn new(tcx: TyCtxt<'_>) -> Libm {
        let mut by_name: HashMap<String, Vec<DefId>> = HashMap::new();
        let crates = tcx.crates(()).iter().copied().filter(|&c| tcx.crate_name(c).as_str() == COMPILER_BUILTINS);
        for krate in crates {
            for index in 0..tcx.num_extern_def_ids(krate) {
                let def = DefId { krate, index: DefIndex::from_usize(index) };
                if tcx.def_kind(def) != DefKind::Fn || !tcx.is_mir_available(def) || !tcx.generics_of(def).is_empty() {
                    continue;
                }
                let in_libm = tcx.def_path(def).data.iter().any(|d| d.data.get_opt_name().is_some_and(|n| n.as_str() == LIBM_MODULE));
                if in_libm {
                    by_name.entry(tcx.item_name(def).to_string()).or_default().push(def);
                }
            }
        }
        Libm { by_name }
    }

    /// The `libm` function the target's code generation calls for the float intrinsic `intrinsic` (one without a
    /// fallback body), as LLVM lowers `llvm.sin.f64` to a call of C's `sin`: the intrinsic's name less its float
    /// format (`sinf64`, `powf32`), with C's suffix for the format (none for `f64`, `f` for `f32`, the format's own
    /// name for the others, as C23's `sinf16` and `sinf128`), when `libm` has a function of that name and the
    /// intrinsic's signature.
    pub fn for_intrinsic(&self, tcx: TyCtxt<'_>, intrinsic: DefId) -> Option<DefId> {
        let sig = tcx.fn_sig(intrinsic).instantiate_identity().skip_binder();
        let &rustc_middle::ty::Float(format) = sig.output().kind() else { return None };
        let name = tcx.item_name(intrinsic);
        let base = name.as_str().strip_suffix(format.name_str())?;
        let suffix = match format {
            FloatTy::F64 => "",
            FloatTy::F32 => C_FLOAT_SUFFIX,
            FloatTy::F16 | FloatTy::F128 => format.name_str(),
        };
        self.by_name.get(&format!("{base}{suffix}"))?.iter().copied().find(|&def| {
            let found = tcx.fn_sig(def).instantiate_identity().skip_binder();
            found.inputs() == sig.inputs() && found.output() == sig.output()
        })
    }

    /// The `libm` function the foreign function `foreign` resolves to: one of its name whose signature is the
    /// foreign declaration's.
    pub fn resolve(&self, tcx: TyCtxt<'_>, foreign: DefId) -> Option<DefId> {
        if tcx.def_kind(foreign) != DefKind::Fn {
            return None;
        }
        let name = tcx.codegen_fn_attrs(foreign).symbol_name.unwrap_or_else(|| tcx.item_name(foreign));
        let declared = tcx.fn_sig(foreign).instantiate_identity().skip_binder();
        self.by_name.get(name.as_str())?.iter().copied().find(|&def| {
            let sig = tcx.fn_sig(def).instantiate_identity().skip_binder();
            sig.inputs() == declared.inputs() && sig.output() == declared.output() && !declared.c_variadic()
        })
    }
}
