//! What a library crate's source declares that names its types, read for
//! the embedding. Ported from UORust `src/mir/core.rs`, trimmed to the
//! declarations (`CoreDecls`), the canonical bindings and the dump
//! normalization; the core register (census, shards, rows) is left out.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::parse;

/// The type each type parameter of a generic body is bound to.
pub const CANONICAL: &str = "u32";

/// A dump's text with its allocations numbered by their first mention and
/// its statics named without their build's indices:
/// rustc numbers them in the order the whole build makes them, which varies
/// from one build of core to the next.
pub(crate) fn numbered_allocations(text: &str) -> String {
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("alloc") {
        out.push_str(&rest[..at]);
        let after = &rest[at + "alloc".len()..];
        let digits = after.len() - after.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        let word_start = !rest[..at].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_');
        if digits > 0 && word_start {
            let n = seen.len();
            let k = *seen.entry(after[..digits].to_string()).or_insert(n);
            out.push_str(&format!("alloc#{k}"));
            rest = &after[digits..];
        } else {
            out.push_str("alloc");
            rest = after;
        }
    }
    out.push_str(rest);
    without_def_ids(&out)
}

/// A dump's text without what names a static by its build: `DefId(0:54051 ~
/// core[59f9]::m::X)` is `DefId(core::m::X)`, its index and the crate's
/// disambiguator varying from one build of core to the next.
fn without_def_ids(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("DefId(") {
        out.push_str(&rest[..at + "DefId(".len()]);
        let after = &rest[at + "DefId(".len()..];
        let after = after
            .find(" ~ ")
            .map_or(after, |i| &after[i + " ~ ".len()..]);
        // The crate's name, then its disambiguator in brackets.
        let name = after.len()
            - after
                .trim_start_matches(|c: char| c.is_ascii_alphanumeric() || c == '_')
                .len();
        out.push_str(&after[..name]);
        let tail = &after[name..];
        rest = match tail
            .strip_prefix('[')
            .and_then(|t| t.find(']').map(|i| &t[i + 1..]))
        {
            Some(t) => t,
            None => tail,
        };
    }
    out.push_str(rest);
    out
}

/// A struct core's source declares: its path from core's root, its type
/// parameters and its fields (a tuple struct's by position), each with its
/// type as written.
#[derive(Clone, Debug)]
pub(crate) struct CoreStruct {
    pub(crate) path: String,
    pub(crate) params: Vec<String>,
    pub(crate) fields: Vec<(Option<String>, String)>,
    /// For an enum whose variants hold no data, its variants; such an enum
    /// has no fields.
    pub(crate) variants: Option<Vec<String>>,
    /// For an enum whose variants hold data, each variant and its fields.
    #[allow(clippy::type_complexity)]
    pub(crate) data: Option<Vec<(String, Vec<(Option<String>, String)>)>>,
    /// Such an enum's discriminants, in its variants' order, where each is
    /// a literal or follows one.
    /// Each is held as its low 64 bits, two's complement, as `discriminant`
    /// reads it back: the workspace's own lift holds no wider signed
    /// integer, and `1 << 63` of a `usize` enum is past `i64`'s range.
    pub(crate) values: Option<Vec<i64>>,
    /// The representations its `#[repr(..)]` attributes name (`transparent`,
    /// `u8`, `C`), as written.
    pub(crate) repr: Vec<String>,
    /// Its type parameters bounded `?Sized`, in its generics or its where
    /// clause: every other type parameter is `Sized`.
    pub(crate) unsized_params: Vec<String>,
}

/// A discriminant `CoreStruct::values` holds, read at an integer type of
/// the given signedness.
pub(crate) fn discriminant(held: i64, signed: bool) -> i128 {
    if signed {
        i128::from(held)
    } else {
        i128::from(held.cast_unsigned())
    }
}

impl CoreStruct {
    /// Its name, the last segment of its path.
    pub(crate) fn name(&self) -> &str {
        self.path.rsplit("::").next().unwrap_or(&self.path)
    }
}

/// What core's source declares that names its types: its structs and enums
/// of unit variants, and each module's `use` names, by module and name, to
/// the path each names from core's root.
#[derive(Clone, Debug, Default)]
pub(crate) struct CoreDecls {
    pub(crate) structs: Vec<CoreStruct>,
    /// The structs and enums a function's body declares, by their paths
    /// through the function's (`try_statx::STATX_STATE`): kept apart from
    /// `structs`, which names are looked up in by their last segment.
    pub(crate) locals: Vec<CoreStruct>,
    /// Each name a `use` brings into a module, by (module, name), with the
    /// path it names, each qualified by its crate's name ([`uses_of`]).
    uses: BTreeMap<(String, String), String>,
    /// Each free function's generic parameters, types and constants in the
    /// order its signature declares them, by its path from core's root.
    pub(crate) generics: BTreeMap<String, Vec<String>>,
    /// The intrinsics core declares without a body of their own, by path.
    pub(crate) intrinsics: std::collections::BTreeSet<String>,
    /// The traits core declares, by path: a field's trait object names one.
    traits: std::collections::BTreeSet<String>,
    /// The unions core declares (`MaybeUninit`), by path: a path a `use`
    /// names one by resolves to it, though no record is made of it here.
    unions: std::collections::BTreeSet<String>,
    /// Each type alias core declares, by path: the module it is written
    /// in, its generic parameters in order and the type it names.
    aliases: BTreeMap<String, (String, Vec<String>, String)>,
    /// The generic parameters in scope in each method of an impl, its
    /// impl's and its own, by the method's path from core's root through
    /// its type's name (several impls of one type's methods of one name
    /// together).
    pub(crate) methods: BTreeMap<String, std::collections::BTreeSet<String>>,
    /// The type of each const parameter in scope in a function or of a
    /// struct, by its path, as [`CoreDecls::parameters`] finds them.
    consts: BTreeMap<String, BTreeMap<String, String>>,
    /// Each associated type an impl of a trait sets, by the type it is for
    /// (as written), the trait's name and the associated type's: the
    /// module the impl is written in and the type it sets.
    assoc: BTreeMap<(String, String, String), (String, String)>,
    /// Each constant item's type and expression, as written, by its path
    /// from core's root: rustc dumps the MIR of only some (`pub` ones), so
    /// a use of another reads its value from the source.
    pub(crate) items: BTreeMap<String, (String, String)>,
    /// Each type parameter a function's generics bound by `Fn` or `FnOnce`,
    /// by the function's path as [`CoreDecls::parameters`] takes it: the
    /// bound as a type, `impl FnOnce(A) -> R`.
    pub(crate) fn_bounds: BTreeMap<String, BTreeMap<String, String>>,
    /// Each struct's or enum's type parameters' defaults, in order, by its
    /// name (`ControlFlow`: `[None, Some("()")]`): MIR prints a type
    /// without the trailing arguments its defaults give. A name two
    /// declarations give other defaults has none.
    pub(crate) defaults: BTreeMap<String, Option<Vec<Option<String>>>>,
    /// Each trait's type parameters, in order, by its path: a call of its
    /// default method, `<X as Trait<A>>::m`, binds them.
    pub(crate) trait_params: BTreeMap<String, Vec<String>>,
}

impl CoreDecls {
    /// Each name a `use` brings into a module, by (module, name), with the
    /// path it names, each qualified by its crate's name.
    pub(crate) fn uses(&self) -> impl Iterator<Item = (&str, &str, &str)> {
        self.uses
            .iter()
            .map(|((m, n), t)| (m.as_str(), n.as_str(), t.as_str()))
    }
}

/// The crates a crate's paths name by their first segment, its extern
/// prelude, each by the name it is written as: the crates the language
/// gives every crate ([`IMPLICIT_CRATES`]) and those an `extern crate` item
/// at its root names (`extern crate alloc as alloc_crate`, `extern crate
/// self as core`).
#[derive(Clone, Debug)]
pub(crate) struct UseScope {
    krate: String,
    externs: BTreeMap<String, String>,
}

/// The crates in every crate's extern prelude, each with whether a
/// `#![no_std]` crate has it: `core` always, `std` unless `no_std`.
const IMPLICIT_CRATES: [(&str, bool); 2] = [("core", true), ("std", false)];

impl UseScope {
    /// The scope of `krate`, whose root file has the inner attributes
    /// `attrs` and the items `items`.
    fn of(krate: &str, attrs: &[syn::Attribute], items: &[syn::Item]) -> Self {
        let no_std = attrs.iter().any(|a| a.path().is_ident("no_std"));
        let mut externs: BTreeMap<String, String> = IMPLICIT_CRATES
            .iter()
            .filter(|(_, in_no_std)| *in_no_std || !no_std)
            .map(|(k, _)| (k.to_string(), k.to_string()))
            .collect();
        for item in items {
            if let syn::Item::ExternCrate(e) = item {
                let named = e.ident.to_string();
                let target = if named == "self" {
                    krate.to_string()
                } else {
                    named.clone()
                };
                let name = e.rename.as_ref().map_or(named, |(_, r)| r.to_string());
                externs.insert(name, target);
            }
        }
        UseScope {
            krate: krate.to_string(),
            externs,
        }
    }

    /// `module`'s segments (a path in the crate) under the crate's name.
    fn qualified(&self, module: &[String]) -> Vec<String> {
        std::iter::once(self.krate.clone())
            .chain(module.iter().cloned())
            .collect()
    }

    /// The path of `module`'s item or module under the crate's name.
    pub(crate) fn path(&self, module: &[String]) -> String {
        self.qualified(module).join("::")
    }
}

/// Each name a `use` tree binds in `module` of `scope`'s crate, with the
/// path it names, qualified by its crate's name: `crate::`, `self::` and
/// `super::` as Rust reads them, a crate of the extern prelude by its root,
/// and any other path relative to the module.
fn use_names(
    scope: &UseScope,
    module: &[String],
    prefix: &[String],
    tree: &syn::UseTree,
    out: &mut Vec<(String, String)>,
) {
    let with = |s: String| {
        let mut p = prefix.to_vec();
        p.push(s);
        p
    };
    let use_target = |path: &[String]| -> String {
        let (mut at, rest): (Vec<String>, &[String]) = match path.split_first() {
            Some((first, rest)) if first == "crate" => (vec![scope.krate.clone()], rest),
            Some((first, rest)) if first == "self" => (scope.qualified(module), rest),
            Some((first, rest)) if scope.externs.contains_key(first) => {
                (vec![scope.externs[first].clone()], rest)
            }
            _ => (scope.qualified(module), path),
        };
        let mut rest = rest;
        while let Some(("super", after)) = rest.split_first().map(|(f, r)| (f.as_str(), r)) {
            at.pop();
            rest = after;
        }
        at.extend(rest.iter().cloned());
        at.join("::")
    };
    match tree {
        syn::UseTree::Path(p) => use_names(scope, module, &with(p.ident.to_string()), &p.tree, out),
        syn::UseTree::Name(n) if n.ident == "self" => {
            if let Some(last) = prefix.last() {
                out.push((last.clone(), use_target(prefix)));
            }
        }
        syn::UseTree::Name(n) => {
            out.push((n.ident.to_string(), use_target(&with(n.ident.to_string()))))
        }
        syn::UseTree::Rename(r) => {
            out.push((r.rename.to_string(), use_target(&with(r.ident.to_string()))))
        }
        syn::UseTree::Group(g) => {
            for t in &g.items {
                use_names(scope, module, prefix, t, out);
            }
        }
        syn::UseTree::Glob(_) => {}
    }
}

/// Each name the `use` item `u` of `module` binds, by the module's path
/// and the name, with the path it names, each qualified by its crate's
/// name ([`use_names`]).
pub(crate) fn uses_of(
    scope: &UseScope,
    module: &[String],
    u: &syn::ItemUse,
) -> Vec<((String, String), String)> {
    let mut names = Vec::new();
    use_names(scope, module, &[], &u.tree, &mut names);
    let at = scope.path(module);
    names
        .into_iter()
        .map(|(name, target)| ((at.clone(), name), target))
        .collect()
}

/// Each source file of the library crate `krate` under `root`
/// (`library/<krate>/src`), parsed, by the path of the module it is in the
/// crate (`slice::iter`; the root's is empty), in the order of their paths.
pub(crate) fn crate_sources(root: &Path, krate: &str) -> Vec<(Vec<String>, syn::File)> {
    fn walk(dir: &Path, files: &mut Vec<PathBuf>) {
        let Ok(entries) = crate::embed::dir_paths(dir) else {
            return;
        };
        for p in entries {
            if p.is_dir() {
                walk(&p, files);
            } else if p.extension().is_some_and(|x| x == "rs") {
                files.push(p);
            }
        }
    }
    let src = root.join("library").join(krate).join("src");
    let mut files = Vec::new();
    walk(&src, &mut files);
    files.sort();
    let mut out = Vec::new();
    for file in files {
        let Ok(text) = crate::embed::read_text(&file) else {
            continue;
        };
        let Some(parsed) = parse_source(&text) else {
            continue;
        };
        let rel = file.strip_prefix(&src).unwrap_or(&file).with_extension("");
        let mut module: Vec<String> = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect();
        if matches!(module.last().map(String::as_str), Some("mod" | "lib")) {
            module.pop();
        }
        out.push((module, parsed));
    }
    out
}

/// The scope of the crate whose sources `crate_sources` read: its root
/// file's.
pub(crate) fn crate_scope(krate: &str, sources: &[(Vec<String>, syn::File)]) -> UseScope {
    match sources.iter().find(|(m, _)| m.is_empty()) {
        Some((_, lib)) => UseScope::of(krate, &lib.attrs, &lib.items),
        None => UseScope::of(krate, &[], &[]),
    }
}

/// An impl's type as its source writes it, without spaces: `[T]`.
fn self_type_text(ty: &syn::Type) -> String {
    quote::quote!(#ty).to_string().replace(' ', "")
}

/// A signature's const parameters, each with its type as written.
fn const_types(g: &syn::Generics) -> BTreeMap<String, String> {
    g.const_params()
        .map(|c| {
            let ty = &c.ty;
            (
                c.ident.to_string(),
                quote::quote!(#ty).to_string().replace(' ', ""),
            )
        })
        .collect()
}

/// A function's generic parameters in the order MIR prints its type
/// arguments: those its signature declares, then one for each argument
/// written `impl Trait`, which rustc adds after them.
fn signature_generic_names(sig: &syn::Signature) -> Vec<String> {
    let mut out = generic_names(&sig.generics);
    for input in &sig.inputs {
        if let syn::FnArg::Typed(t) = input {
            let ty = &t.ty;
            let text = quote::quote!(#ty).to_string();
            if let Some(at) = text.find("impl ") {
                out.push(
                    text[at..]
                        .trim_end_matches([')', ']', '>', ' '])
                        .to_string(),
                );
            }
        }
    }
    out
}

/// A signature's generic parameters, types and constants, in order.
/// The type parameters a declaration's generics bound `?Sized`, in its
/// parameter list or its where clause.
fn maybe_sized(g: &syn::Generics) -> Vec<String> {
    let relaxed = |bounds: &syn::punctuated::Punctuated<syn::TypeParamBound, syn::Token![+]>| {
        bounds
            .iter()
            .any(|b| matches!(b, syn::TypeParamBound::Trait(t) if t.maybe.is_some()))
    };
    let mut out: Vec<String> = g
        .type_params()
        .filter(|t| relaxed(&t.bounds))
        .map(|t| t.ident.to_string())
        .collect();
    for p in g.where_clause.iter().flat_map(|w| w.predicates.iter()) {
        if let syn::WherePredicate::Type(t) = p {
            if let syn::Type::Path(tp) = &t.bounded_ty {
                if let (Some(id), true) = (tp.path.get_ident(), relaxed(&t.bounds)) {
                    if !out.contains(&id.to_string()) {
                        out.push(id.to_string());
                    }
                }
            }
        }
    }
    out
}

fn generic_names(g: &syn::Generics) -> Vec<String> {
    g.params
        .iter()
        .filter_map(|p| match p {
            syn::GenericParam::Type(t) => Some(t.ident.to_string()),
            syn::GenericParam::Const(c) => Some(c.ident.to_string()),
            syn::GenericParam::Lifetime(_) => None,
        })
        .collect()
}

/// Every struct and enum of unit variants of core's source under `root` (the
/// directory holding `library/core/src`), and every module's `use` names: a
/// file's module is its path there.
pub(crate) fn core_decls(root: &Path) -> CoreDecls {
    library_decls(root, &["core"])
}

/// What the sources of the library crates `krates` declare, each item by
/// its path in its own crate (`option::Option`, `path::State`): a crate's
/// bodies print its own items by those paths and another crate's by the
/// same path under that crate's name (`core::option::Option`), which a
/// path's suffix finds ([`crate::embed::same_item`]).
pub(crate) fn library_decls(root: &Path, krates: &[&str]) -> CoreDecls {
    fn items(scope: &UseScope, module: &[String], list: &[syn::Item], out: &mut CoreDecls) {
        // The representations the `#[repr(..)]` attributes of an item name:
        // each name at the list's top level (`repr(C, align(8))`), `align`'s
        // argument not being one.
        let reprs = |attrs: &[syn::Attribute]| {
            let mut out = Vec::new();
            for a in attrs {
                if let syn::Meta::List(l) = &a.meta {
                    if l.path.is_ident("repr") {
                        for tree in l.tokens.clone() {
                            if let proc_macro2::TokenTree::Ident(i) = tree {
                                out.push(i.to_string());
                            }
                        }
                    }
                }
            }
            out
        };
        let at = |name: String| {
            let mut path = module.to_vec();
            path.push(name);
            path.join("::")
        };
        // A type as MIR prints it: a path's segments joined without spaces,
        // a pattern type as `(T) is P`.
        let text = |ty: &syn::Type| {
            let t = quote::quote!(#ty)
                .to_string()
                .replace(" :: ", "::")
                .replace(" < ", "<")
                .replace(" >", ">")
                .replace("& ", "&")
                .replace(" ,", ",")
                .replace(" ;", ";");
            match t
                .strip_prefix("pattern_type ! (")
                .and_then(|r| r.strip_suffix(')'))
            {
                Some(inner) => match inner.split_once(" is ") {
                    Some((base, pat)) => format!("({base}) is {}", pat.replace(' ', "")),
                    None => t,
                },
                None => t,
            }
        };
        // Each type parameter bounded by `Fn`, `FnMut` or `FnOnce` of the
        // generics in scope, and the bound, `impl FnOnce(A) -> R`: the
        // parameter is a function, its one method the function itself. A
        // `FnMut` one is bound to `impl Fn(A) -> R`, the functions among
        // its types (every `Fn` is a `FnMut`, whose `call_mut` changes no
        // environment), which its row's instance states.
        let fn_bounds = |scopes: &[&syn::Generics]| -> BTreeMap<String, String> {
            let mut found = BTreeMap::new();
            let mut bound = |p: String, b: &syn::TypeParamBound| {
                let syn::TypeParamBound::Trait(tb) = b else {
                    return;
                };
                let Some(last) = tb.path.segments.last() else {
                    return;
                };
                let name = last.ident.to_string();
                let syn::PathArguments::Parenthesized(args) = &last.arguments else {
                    return;
                };
                let name = match name.as_str() {
                    "Fn" | "FnMut" => "Fn",
                    "FnOnce" => "FnOnce",
                    _ => return,
                };
                let inputs: Vec<String> = args.inputs.iter().map(|a| text(&a.ty)).collect();
                let output = match &args.output {
                    syn::ReturnType::Default => "()".to_string(),
                    syn::ReturnType::Type(_, t) => text(t),
                };
                found.insert(p, format!("impl {name}({}) -> {output}", inputs.join(", ")));
            };
            for g in scopes {
                for param in &g.params {
                    if let syn::GenericParam::Type(t) = param {
                        for b in &t.bounds {
                            bound(t.ident.to_string(), b);
                        }
                    }
                }
                for pred in g.where_clause.iter().flat_map(|w| &w.predicates) {
                    if let syn::WherePredicate::Type(pt) = pred {
                        let p = text(&pt.bounded_ty);
                        for b in &pt.bounds {
                            bound(p.clone(), b);
                        }
                    }
                }
            }
            found
        };
        for item in list {
            match item {
                syn::Item::Const(c) => {
                    let e = &c.expr;
                    out.items.insert(
                        at(c.ident.to_string()),
                        (text(&c.ty), quote::quote!(#e).to_string()),
                    );
                }
                syn::Item::Struct(st) => {
                    let ds: Vec<Option<String>> = st
                        .generics
                        .type_params()
                        .map(|t| t.default.as_ref().map(|(_, d)| text(d)))
                        .collect();
                    if ds.iter().any(Option::is_some) {
                        let entry = out.defaults.entry(st.ident.to_string());
                        let was = entry.or_insert_with(|| Some(ds.clone()));
                        if was.as_ref() != Some(&ds) {
                            *was = None;
                        }
                    }
                    let params = generic_names(&st.generics);
                    out.consts
                        .entry(at(st.ident.to_string()))
                        .or_default()
                        .extend(const_types(&st.generics));
                    let fields = st
                        .fields
                        .iter()
                        .map(|f| (f.ident.as_ref().map(ToString::to_string), text(&f.ty)))
                        .collect();
                    out.structs.push(CoreStruct {
                        path: at(st.ident.to_string()),
                        params,
                        fields,
                        variants: None,
                        data: None,
                        values: None,
                        repr: reprs(&st.attrs),
                        unsized_params: maybe_sized(&st.generics),
                    });
                }
                syn::Item::Enum(e)
                    if e.generics.params.is_empty()
                        && e.variants.iter().all(|v| v.fields.is_empty()) =>
                {
                    out.structs.push(CoreStruct {
                        path: at(e.ident.to_string()),
                        params: Vec::new(),
                        fields: Vec::new(),
                        variants: Some(e.variants.iter().map(|v| v.ident.to_string()).collect()),
                        data: None,
                        // Each variant's discriminant, as Rust assigns them:
                        // the literal it sets, or one past the previous.
                        values: {
                            let mut next = Some(0i128);
                            let mut out = Vec::new();
                            for v in &e.variants {
                                let set = v.discriminant.as_ref().map(|(_, x)| {
                                    let text = quote::quote!(#x).to_string().replace(' ', "");
                                    let (neg, digits) = match text.strip_prefix('-') {
                                        Some(d) => (true, d.to_string()),
                                        None => (false, text),
                                    };
                                    let digits = digits.replace('_', "");
                                    // `1 << k`, as an enum of powers sets.
                                    let shifted = digits.split_once("<<").and_then(|(a, b)| {
                                        let (a, b) =
                                            (a.parse::<i128>().ok()?, b.parse::<u32>().ok()?);
                                        a.checked_shl(b).filter(|v| v >> b == a)
                                    });
                                    let n = if shifted.is_some() {
                                        shifted
                                    } else if let Some(h) = digits.strip_prefix("0x") {
                                        i128::from_str_radix(h, 16).ok()
                                    } else if let Some(b) = digits.strip_prefix("0b") {
                                        i128::from_str_radix(b, 2).ok()
                                    } else if let Some(o) = digits.strip_prefix("0o") {
                                        i128::from_str_radix(o, 8).ok()
                                    } else {
                                        digits.parse::<i128>().ok()
                                    };
                                    n.map(|n| if neg { -n } else { n })
                                });
                                let value = match set {
                                    Some(n) => n,
                                    None => next,
                                };
                                out.push(value);
                                next = value.and_then(|n| n.checked_add(1));
                            }
                            out.into_iter()
                                .map(|v| {
                                    v.and_then(|n| {
                                        i64::try_from(n)
                                            .ok()
                                            .or_else(|| u64::try_from(n).ok().map(u64::cast_signed))
                                    })
                                })
                                .collect::<Option<Vec<i64>>>()
                        },
                        repr: reprs(&e.attrs),
                        unsized_params: Vec::new(),
                    });
                }
                syn::Item::Trait(t) => {
                    out.traits.insert(at(t.ident.to_string()));
                    out.trait_params
                        .insert(at(t.ident.to_string()), generic_names(&t.generics));
                }
                syn::Item::Union(u) => {
                    out.unions.insert(at(u.ident.to_string()));
                }
                syn::Item::Type(t) => {
                    out.aliases.insert(
                        at(t.ident.to_string()),
                        (module.join("::"), generic_names(&t.generics), text(&t.ty)),
                    );
                }
                // An enum whose variants hold data, over its parameters.
                syn::Item::Enum(e) => {
                    let ds: Vec<Option<String>> = e
                        .generics
                        .type_params()
                        .map(|t| t.default.as_ref().map(|(_, d)| text(d)))
                        .collect();
                    if ds.iter().any(Option::is_some) {
                        let entry = out.defaults.entry(e.ident.to_string());
                        let was = entry.or_insert_with(|| Some(ds.clone()));
                        if was.as_ref() != Some(&ds) {
                            *was = None;
                        }
                    }
                    let data = e
                        .variants
                        .iter()
                        .map(|v| {
                            let fields = v
                                .fields
                                .iter()
                                .map(|f| (f.ident.as_ref().map(ToString::to_string), text(&f.ty)))
                                .collect();
                            (v.ident.to_string(), fields)
                        })
                        .collect();
                    out.structs.push(CoreStruct {
                        path: at(e.ident.to_string()),
                        params: generic_names(&e.generics),
                        fields: Vec::new(),
                        variants: None,
                        data: Some(data),
                        values: None,
                        repr: reprs(&e.attrs),
                        unsized_params: maybe_sized(&e.generics),
                    });
                }
                // An impl: its methods' generic parameters, and the
                // associated types an impl of a trait sets.
                syn::Item::Impl(im) => {
                    let ty = match &*im.self_ty {
                        syn::Type::Path(p) => p.path.segments.last().map(|s| s.ident.to_string()),
                        _ => None,
                    };
                    // A method's const parameters, by its impl's type as
                    // written where no path names it (`[T]::as_array`).
                    let written = self_type_text(&im.self_ty);
                    for it in &im.items {
                        if let syn::ImplItem::Fn(f) = it {
                            let consts = out
                                .consts
                                .entry(at(format!(
                                    "{}::{}",
                                    ty.as_deref().unwrap_or(&written),
                                    f.sig.ident
                                )))
                                .or_default();
                            consts.extend(const_types(&im.generics));
                            consts.extend(const_types(&f.sig.generics));
                        }
                        if let (syn::ImplItem::Fn(f), Some(ty)) = (it, &ty) {
                            let path = at(format!("{ty}::{}", f.sig.ident));
                            // An inherent impl's method, by the impl's type:
                            // its own generic parameters, which a call's
                            // turbofish binds.
                            if im.trait_.is_none() {
                                out.generics
                                    .entry(path.clone())
                                    .or_insert_with(|| signature_generic_names(&f.sig));
                            }
                            let fns = fn_bounds(&[&im.generics, &f.sig.generics]);
                            if !fns.is_empty() {
                                out.fn_bounds.entry(path.clone()).or_default().extend(fns);
                            }
                            out.methods.entry(path).or_default().extend(
                                generic_names(&im.generics)
                                    .into_iter()
                                    .chain(generic_names(&f.sig.generics)),
                            );
                        }
                    }
                    let Some((tr, _)) = &im.trait_ else {
                        continue;
                    };
                    let Some(tname) = tr.segments.last().map(|s| s.ident.to_string()) else {
                        continue;
                    };
                    for it in &im.items {
                        if let syn::ImplItem::Type(t) = it {
                            out.assoc.insert(
                                (text(&im.self_ty), tname.clone(), t.ident.to_string()),
                                (module.join("::"), text(&t.ty)),
                            );
                        }
                    }
                }
                syn::Item::Fn(f) => {
                    // The types its body declares, under its path.
                    let inner: Vec<syn::Item> = f
                        .block
                        .stmts
                        .iter()
                        .filter_map(|st| match st {
                            syn::Stmt::Item(i) => Some(i.clone()),
                            _ => None,
                        })
                        .collect();
                    if !inner.is_empty() {
                        let mut local = CoreDecls::default();
                        let mut path = module.to_vec();
                        path.push(f.sig.ident.to_string());
                        items(scope, &path, &inner, &mut local);
                        out.locals.extend(local.structs);
                        out.locals.extend(local.locals);
                    }
                    out.consts
                        .entry(at(f.sig.ident.to_string()))
                        .or_default()
                        .extend(const_types(&f.sig.generics));
                    let fns = fn_bounds(&[&f.sig.generics]);
                    if !fns.is_empty() {
                        out.fn_bounds.insert(at(f.sig.ident.to_string()), fns);
                    }
                    out.generics
                        .insert(at(f.sig.ident.to_string()), signature_generic_names(&f.sig));
                }
                // A function without a body, as core declares an intrinsic.
                syn::Item::Verbatim(tokens) => {
                    if let Ok(f) = syn::parse2::<syn::ForeignItemFn>(tokens.clone()) {
                        let path = at(f.sig.ident.to_string());
                        if f.attrs.iter().any(|a| a.path().is_ident("rustc_intrinsic")) {
                            out.intrinsics.insert(path.clone());
                        }
                        out.consts
                            .entry(path.clone())
                            .or_default()
                            .extend(const_types(&f.sig.generics));
                        out.generics.insert(path, signature_generic_names(&f.sig));
                    }
                    // A `const trait`, which syn reads as tokens: the trait
                    // with `const` left out.
                    let ts: Vec<proc_macro2::TokenTree> = tokens.clone().into_iter().collect();
                    let word = |t: &proc_macro2::TokenTree, s: &str| matches!(t, proc_macro2::TokenTree::Ident(i) if i == s);
                    let at_const = ts
                        .windows(2)
                        .position(|w| word(&w[0], "const") && word(&w[1], "trait"));
                    if let Some(c) = at_const {
                        let rest: proc_macro2::TokenStream = ts
                            .iter()
                            .enumerate()
                            .filter(|(i, _)| *i != c)
                            .map(|(_, t)| t.clone())
                            .collect();
                        if let Ok(t) = syn::parse2::<syn::ItemTrait>(rest) {
                            out.traits.insert(at(t.ident.to_string()));
                            out.trait_params
                                .insert(at(t.ident.to_string()), generic_names(&t.generics));
                        }
                    }
                }
                syn::Item::Use(u) => {
                    out.uses.extend(uses_of(scope, module, u));
                }
                syn::Item::Mod(m) => {
                    if let Some((_, inner)) = &m.content {
                        let mut path = module.to_vec();
                        path.push(m.ident.to_string());
                        items(scope, &path, inner, out);
                    }
                }
                _ => {}
            }
        }
    }
    let mut out = CoreDecls::default();
    // Every file first, for the macros each declares; each file's items
    // are then read with its invocations of them expanded.
    let mut read: Vec<(UseScope, Vec<String>, Vec<syn::Item>)> = Vec::new();
    let mut macros = crate::expand::Macros::default();
    for krate in krates {
        let sources = crate_sources(root, krate);
        let scope = crate_scope(krate, &sources);
        for (module, parsed) in sources {
            macros.collect(&parsed.items);
            read.push((scope.clone(), module, parsed.items));
        }
    }
    let reread = |tokens: proc_macro2::TokenStream| {
        syn::parse2::<syn::File>(tokens.clone())
            .or_else(|_| syn::parse2::<syn::File>(without_const_traits(tokens)))
            .ok()
            .map(|f| f.items)
    };
    for (scope, module, parsed) in read {
        items(&scope, &module, &macros.expand(parsed, &reread), &mut out);
    }
    out
}

/// A source of the library as syn reads it, with the const-trait syntax
/// syn does not read taken out where it is written ([`without_const_traits`]).
pub(crate) fn parse_source(text: &str) -> Option<syn::File> {
    syn::parse_file(text)
        .or_else(|_| {
            let tokens: proc_macro2::TokenStream = text.parse()?;
            syn::parse2::<syn::File>(without_const_traits(tokens))
        })
        .ok()
}

/// `tokens` without the const-trait syntax core is written in and syn does
/// not read: the `const` of `impl const Trait` and `impl<..> const Trait`,
/// and the `const`, `[const]` and `~const` of a bound. What is left declares the
/// same items.
fn without_const_traits(tokens: proc_macro2::TokenStream) -> proc_macro2::TokenStream {
    use proc_macro2::{Group, TokenTree};
    let is = |t: &TokenTree, s: &str| matches!(t, TokenTree::Ident(i) if i == s);
    let punct = |t: &TokenTree, c: char| matches!(t, TokenTree::Punct(p) if p.as_char() == c);
    let mut out: Vec<TokenTree> = Vec::new();
    // Within an impl's generics, the depth of their angle brackets.
    let mut generics: Option<usize> = None;
    let mut after_impl = false;
    let mut iter = tokens.into_iter().peekable();
    while let Some(t) = iter.next() {
        if after_impl && is(&t, "const") {
            after_impl = false;
            continue;
        }
        // A bound `T: const Trait` or `A + const Trait`.
        if is(&t, "const") && out.last().is_some_and(|l| punct(l, ':') || punct(l, '+')) {
            continue;
        }
        if punct(&t, '~') && iter.peek().is_some_and(|n| is(n, "const")) {
            iter.next();
            continue;
        }
        if let TokenTree::Group(g) = &t {
            let inner: Vec<TokenTree> = g.stream().into_iter().collect();
            if g.delimiter() == proc_macro2::Delimiter::Bracket
                && inner.len() == 1
                && is(&inner[0], "const")
            {
                continue;
            }
            let mut ng = Group::new(g.delimiter(), without_const_traits(g.stream()));
            ng.set_span(g.span());
            out.push(TokenTree::Group(ng));
            after_impl = false;
            continue;
        }
        // The `>` of `->` closes no bracket.
        let arrow = out.last().is_some_and(|l| punct(l, '-'));
        match generics {
            _ if arrow => {}
            Some(d) if punct(&t, '<') => generics = Some(d + 1),
            Some(1) if punct(&t, '>') => {
                generics = None;
                after_impl = true;
                out.push(t);
                continue;
            }
            Some(d) if punct(&t, '>') => generics = Some(d - 1),
            _ => {}
        }
        if generics.is_none() {
            after_impl = is(&t, "impl");
            if after_impl && iter.peek().is_some_and(|n| punct(n, '<')) {
                out.push(t);
                out.push(iter.next().expect("peeked"));
                generics = Some(1);
                after_impl = false;
                continue;
            }
        }
        out.push(t);
    }
    out.into_iter().collect()
}


/// The type parameters of a dumped body, each bound to [`CANONICAL`]: the
/// bare capitalized names its locals' types mention (rustc prints those
/// types by their paths, so a bare name is a parameter), `Self`, and those
/// of its signature's types that `declared` holds (the signature prints a
/// type by its bare name too). A const parameter is bound to `#`: a bare
/// name in an array's length, or one a type mentions that the body also
/// reads as a value, `const N` (a constant item is never a type's bare
/// name).
pub(crate) fn canonical_bindings(
    text: &str,
    declared: &dyn Fn(&str) -> bool,
    const_type: &dyn Fn(&str) -> Option<String>,
) -> BTreeMap<String, String> {
    // Each bare name in the types, with whether one mention is a length.
    let mut names: BTreeMap<String, bool> = BTreeMap::new();
    for (signature, ty) in signature_and_local_types(text) {
        let chars: Vec<char> = ty.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            if c.is_ascii_alphabetic() || c == '_' || c == '\'' {
                let start = i;
                i += 1;
                while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                    i += 1;
                }
                let word: String = chars[start..i].iter().collect();
                let before: String = chars[..start].iter().collect();
                let after: String = chars[i..].iter().collect();
                let segment = before.ends_with("::") || after.starts_with("::");
                let named = before.ends_with(" as ")
                    || before.ends_with("dyn ")
                    || before.ends_with("impl ")
                    || after.starts_with('<')
                    || after.starts_with('(')
                    || after.starts_with(" =")
                    || after.starts_with('=');
                let bare = word.starts_with(|c: char| c.is_ascii_uppercase());
                if bare && !segment && !named && (!signature || declared(&word)) {
                    let length = before.trim_end().ends_with(';');
                    *names.entry(word).or_default() |= length;
                }
            } else {
                i += 1;
            }
        }
    }
    // The names the body reads as values: `const N`, not `*const T`.
    let mut values = std::collections::BTreeSet::new();
    let mut rest = text;
    while let Some(at) = rest.find("const ") {
        let pointer = rest[..at].ends_with('*');
        let after = &rest[at + "const ".len()..];
        let word: String = after
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
            .collect();
        let path = after[word.len()..].starts_with([':', '<', '(']);
        if !pointer && !path && !word.is_empty() {
            values.insert(word);
        }
        rest = after;
    }
    names
        .into_iter()
        .map(|(word, length)| {
            let bound = if length || values.contains(&word) {
                const_marker(&word, const_type(&word).as_deref())
            } else {
                CANONICAL.to_string()
            };
            (word, bound)
        })
        .collect()
}

/// The census's binding of the const parameter `name` of type `ty`:
/// `#usize_N`, which no body takes as a type and a lowered body reads as
/// a parameter of that type (`#_N` where the source gives no type).
pub(crate) fn const_marker(name: &str, ty: Option<&str>) -> String {
    format!("#{}_{name}", ty.unwrap_or(""))
}

/// The texts of a dumped body's types, each with whether its `fn` line
/// writes it: its parameters' and its return type's, and each local's.
fn signature_and_local_types(text: &str) -> Vec<(bool, &str)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("let ") {
            if let Some((_, ty)) = rest.split_once(": ") {
                out.push((false, ty.trim_end_matches(';')));
            }
            continue;
        }
        if !line.starts_with("fn ") {
            continue;
        }
        let line = line.trim_end_matches('{').trim_end();
        let (head, ret) = line.rsplit_once(" -> ").unwrap_or((line, ""));
        if !ret.is_empty() {
            out.push((true, ret));
        }
        let Some(open) = head.find("(_") else {
            continue;
        };
        let Some(params) = head[open + 1..].strip_suffix(')') else {
            continue;
        };
        for p in parse::split_top(params, ',') {
            if let Some((_, ty)) = p.split_once(": ") {
                out.push((true, ty.trim()));
            }
        }
    }
    out
}

