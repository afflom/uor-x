//! `uorx-mir register-gen`: the intrinsics and lang items a Rust package's
//! MIR can name, generated from rustc's own sources at the pinned toolchain
//! ([`crate::mir::spec::TOOLCHAIN`]) the way `mir/spec.rs` is from
//! `mir/syntax.rs`.
//!
//! Each source is fetched at the toolchain's tag, its SHA-256 recorded in the
//! generated file's header, and read with `syn`:
//!
//! * the intrinsics are every item carrying `#[rustc_intrinsic]` in
//!   `library/core/src/intrinsics/mod.rs` and every module it declares
//!   (`mod simd;`, `mod gpu;`, ...), each found where rustc's own module
//!   rules put it; a `#[rustc_intrinsic]` on anything that is not read as an
//!   intrinsic stops the generation, so the list is closed;
//! * the lang items are the rows of `language_item_table!` in
//!   `compiler/rustc_hir/src/lang_items.rs`, parsed by the grammar of the
//!   macro's own matcher.
//!
//! The output is `intrinsics.rs` and `lang_items.rs`, enums with `ALL` and
//! `path()` like `spec.rs`; `crate::register` matches each exhaustively.

use std::fmt::Write as _;
use std::path::Path;
use std::process::Command;

use proc_macro2::{Delimiter, Ident, TokenStream, TokenTree};
use sha2::{Digest, Sha256};
use syn::ext::IdentExt;
use syn::parse::{ParseStream, Parser};
use syn::visit::Visit;
use syn::{Attribute, Expr, ForeignItemFn, Item, Token};

use crate::mir::spec::TOOLCHAIN;

/// Where rust-lang/rust's sources are served by tag.
const RAW: &str = "https://raw.githubusercontent.com/rust-lang/rust";
/// The intrinsics' root module, and its path in core.
const INTRINSICS_ROOT: &str = "library/core/src/intrinsics/mod.rs";
const INTRINSICS_MODULE: &[&str] = &["core", "intrinsics"];
/// The attribute that makes an item an intrinsic.
const INTRINSIC_ATTRIBUTE: &str = "rustc_intrinsic";
/// The lang item table, and the macro it is written in.
const LANG_ITEMS: &str = "compiler/rustc_hir/src/lang_items.rs";
const LANG_ITEM_TABLE: &str = "language_item_table";
/// curl's exit status for an HTTP error status (`CURLE_HTTP_RETURNED_ERROR`
/// with `--fail`): the file is not at that path.
const CURL_HTTP_ERROR: i32 = 22;
/// The command that writes the generated files.
const COMMAND: &str = "uorx-mir register-gen src/mir` in `rust/frontend";

/// A source read at the toolchain's tag.
struct Source {
    path: String,
    sha256: String,
    text: String,
    /// How it was read, when not by syn's parse.
    note: Option<String>,
}

/// What a file's tokens (proc-macro2's lexer, the token trees rustc's own
/// macros see) hold: its `#[rustc_intrinsic]` attributes and its `mod`
/// keywords, anywhere, macro bodies included.
struct Tokens {
    attributes: usize,
    modules: usize,
}

fn lexed(source: &Source) -> Result<Tokens, String> {
    let stream: TokenStream = source
        .text
        .parse()
        .map_err(|e| format!("{}: {e:?}", source.path))?;
    let mut tokens = Tokens {
        attributes: 0,
        modules: 0,
    };
    count(stream, &mut tokens);
    Ok(tokens)
}

fn count(stream: TokenStream, tokens: &mut Tokens) {
    let mut previous_pound = false;
    for tree in stream {
        match &tree {
            TokenTree::Group(g) => {
                if previous_pound && g.delimiter() == Delimiter::Bracket {
                    let mut inner = g.stream().into_iter();
                    if let (Some(TokenTree::Ident(i)), None) = (inner.next(), inner.next()) {
                        if i == INTRINSIC_ATTRIBUTE {
                            tokens.attributes += 1;
                        }
                    }
                }
                count(g.stream(), tokens);
            }
            TokenTree::Ident(i) if i == "mod" => tokens.modules += 1,
            _ => {}
        }
        previous_pound = matches!(&tree, TokenTree::Punct(p) if p.as_char() == '#');
    }
}

/// The source at `path` in rust-lang/rust at the pinned tag; `None` when the
/// tag has no file there.
fn fetch(path: &str) -> Result<Option<Source>, String> {
    let url = format!("{RAW}/{TOOLCHAIN}/{path}");
    let out = Command::new("curl")
        .args(["--silent", "--show-error", "--fail", "--location", &url])
        .output()
        .map_err(|e| format!("curl {url}: {e}"))?;
    if !out.status.success() {
        if out.status.code() == Some(CURL_HTTP_ERROR) {
            return Ok(None);
        }
        return Err(format!(
            "curl {url}: {}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    let text = String::from_utf8(out.stdout).map_err(|e| format!("{url}: {e}"))?;
    let sha256 = Sha256::digest(text.as_bytes())
        .iter()
        .fold(String::new(), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        });
    Ok(Some(Source {
        path: path.to_string(),
        sha256,
        text,
        note: None,
    }))
}

fn fetch_required(path: &str) -> Result<Source, String> {
    fetch(path)?.ok_or_else(|| format!("{RAW}/{TOOLCHAIN}/{path}: not found"))
}

fn has_intrinsic_attribute(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|a| a.path().is_ident(INTRINSIC_ATTRIBUTE))
}

/// An intrinsic: its name and the module that declares it.
struct Intrinsic {
    name: Ident,
    module: Vec<String>,
}

/// A module declared without a body (`mod simd;`), to be read from its file.
struct Declared {
    name: String,
    module: Vec<String>,
}

/// The walk of one source file: the intrinsics it declares and the modules it
/// declares without bodies.
struct Walk {
    module: Vec<String>,
    found: Vec<Intrinsic>,
    declared: Vec<Declared>,
    errors: Vec<String>,
}

impl Walk {
    fn intrinsic(&mut self, name: &Ident) {
        self.found.push(Intrinsic {
            name: name.clone(),
            module: self.module.clone(),
        });
    }
}

impl<'ast> Visit<'ast> for Walk {
    fn visit_item_fn(&mut self, f: &'ast syn::ItemFn) {
        if has_intrinsic_attribute(&f.attrs) {
            self.intrinsic(&f.sig.ident);
        }
        syn::visit::visit_item_fn(self, f);
    }

    fn visit_foreign_item_fn(&mut self, f: &'ast ForeignItemFn) {
        if has_intrinsic_attribute(&f.attrs) {
            self.intrinsic(&f.sig.ident);
        }
        syn::visit::visit_foreign_item_fn(self, f);
    }

    fn visit_item(&mut self, item: &'ast Item) {
        // A function without a body (`pub fn abort() -> !;`) is an item syn
        // keeps verbatim; it has a foreign function's grammar.
        if let Item::Verbatim(tokens) = item {
            let split = |input: ParseStream| -> syn::Result<(Vec<Attribute>, TokenStream)> {
                Ok((input.call(Attribute::parse_outer)?, input.parse()?))
            };
            match split.parse2(tokens.clone()) {
                Ok((attrs, _)) if has_intrinsic_attribute(&attrs) => {
                    match syn::parse2::<ForeignItemFn>(tokens.clone()) {
                        Ok(f) => self.intrinsic(&f.sig.ident),
                        Err(e) => self.errors.push(format!(
                            "a #[{INTRINSIC_ATTRIBUTE}] item that is not a function: {e}"
                        )),
                    }
                }
                Ok(_) => {}
                Err(e) => self.errors.push(format!("an item syn keeps verbatim: {e}")),
            }
        }
        syn::visit::visit_item(self, item);
    }

    fn visit_item_mod(&mut self, m: &'ast syn::ItemMod) {
        let name = m.ident.unraw().to_string();
        if m.attrs.iter().any(|a| a.path().is_ident("path")) {
            self.errors.push(format!(
                "mod {name}: a #[path] module, which the walk does not follow"
            ));
        }
        if m.content.is_none() {
            self.declared.push(Declared {
                name,
                module: self.module.clone(),
            });
            return;
        }
        self.module.push(name);
        syn::visit::visit_item_mod(self, m);
        self.module.pop();
    }
}

/// Every intrinsic of core at the pinned tag, with the sources read.
fn intrinsics() -> Result<(Vec<Intrinsic>, Vec<Source>), String> {
    let module: Vec<String> = INTRINSICS_MODULE.iter().map(|s| s.to_string()).collect();
    let dir = Path::new(INTRINSICS_ROOT)
        .parent()
        .ok_or("the intrinsics' directory")?;
    let mut queue = vec![(fetch_required(INTRINSICS_ROOT)?, dir.to_path_buf(), module)];
    let (mut found, mut sources) = (Vec::new(), Vec::new());
    while let Some((mut source, dir, module)) = queue.pop() {
        let tokens = lexed(&source)?;
        let file = match syn::parse_file(&source.text) {
            Ok(file) => file,
            // A file syn does not parse (`pub const trait`, which syn does
            // not know yet) is read only if its tokens show it declares no
            // intrinsic and no module.
            Err(e) if tokens.attributes == 0 && tokens.modules == 0 => {
                source.note = Some(format!(
                    "lexed only (syn: {e}); its tokens carry no #[{INTRINSIC_ATTRIBUTE}] and no `mod`"
                ));
                sources.push(source);
                continue;
            }
            Err(e) => return Err(format!("{}: {e}", source.path)),
        };
        let mut walk = Walk {
            module: module.clone(),
            found: Vec::new(),
            declared: Vec::new(),
            errors: Vec::new(),
        };
        walk.visit_file(&file);
        if let Some(e) = walk.errors.first() {
            return Err(format!("{}: {e}", source.path));
        }
        // Every attribute in the file's tokens, macro bodies included, is an
        // intrinsic read: none is generated out of sight.
        if tokens.attributes != walk.found.len() {
            return Err(format!(
                "{}: {} #[{INTRINSIC_ATTRIBUTE}] attributes, {} intrinsics read",
                source.path,
                tokens.attributes,
                walk.found.len()
            ));
        }
        found.extend(walk.found);
        // rustc's module rules: a module `m` declared in `dir/mod.rs` (or in
        // `dir/x.rs` as `x::m`, the walk's `dir` being `dir/x` then) is
        // `dir/m.rs` or `dir/m/mod.rs`; either way its own modules are in
        // `dir/m/`.
        let mut children = Vec::new();
        for d in walk.declared {
            let mut sub = d.module.clone();
            let inline = &d.module[module.len()..];
            let mut base = dir.clone();
            base.extend(inline);
            let child_dir = base.join(&d.name);
            let flat = base.join(format!("{}.rs", d.name));
            let nested = child_dir.join("mod.rs");
            let text = |p: &Path| {
                p.to_str()
                    .map(str::to_string)
                    .ok_or_else(|| format!("{}: not UTF-8", p.display()))
            };
            let child = match fetch(&text(&flat)?)? {
                Some(s) => s,
                None => fetch(&text(&nested)?)?.ok_or_else(|| {
                    format!(
                        "mod {}: neither {} nor {}",
                        d.name,
                        flat.display(),
                        nested.display()
                    )
                })?,
            };
            sub.push(d.name);
            children.push((child, child_dir, sub));
        }
        // Declaration order: the queue pops from its end.
        queue.extend(children.into_iter().rev());
        sources.push(source);
    }
    // An intrinsic declared under several `cfg`s is one intrinsic.
    let mut seen: std::collections::BTreeMap<String, Vec<String>> =
        std::collections::BTreeMap::new();
    let mut unique = Vec::new();
    for i in found {
        let name = i.name.unraw().to_string();
        match seen.get(&name) {
            Some(module) if *module == i.module => continue,
            Some(module) => {
                return Err(format!(
                    "intrinsic {name} in both {} and {}",
                    module.join("::"),
                    i.module.join("::")
                ))
            }
            None => {
                seen.insert(name, i.module.clone());
                unique.push(i);
            }
        }
    }
    Ok((unique, sources))
}

/// A row of `language_item_table!`, by the macro's matcher:
/// `$(#[$attr:meta])* $variant:ident, $module:ident :: $name:ident,
/// $method:ident, $target:expr, $generics:expr;`.
struct LangItemRow {
    variant: Ident,
    name: Ident,
    target: String,
}

fn lang_item_rows(input: ParseStream) -> syn::Result<Vec<LangItemRow>> {
    let mut rows = Vec::new();
    while !input.is_empty() {
        input.call(Attribute::parse_outer)?;
        let variant: Ident = input.parse()?;
        input.parse::<Token![,]>()?;
        let _module: Ident = input.parse()?;
        input.parse::<Token![::]>()?;
        let name: Ident = input.parse()?;
        input.parse::<Token![,]>()?;
        let _method: Ident = input.parse()?;
        input.parse::<Token![,]>()?;
        let target: Expr = input.parse()?;
        input.parse::<Token![,]>()?;
        let _generics: Expr = input.parse()?;
        input.parse::<Token![;]>()?;
        let head = match &target {
            Expr::Path(p) => &p.path,
            Expr::Call(c) => match &*c.func {
                Expr::Path(p) => &p.path,
                other => {
                    return Err(syn::Error::new_spanned(
                        other,
                        "a target that is not a path",
                    ))
                }
            },
            other => {
                return Err(syn::Error::new_spanned(
                    other,
                    "a target that is not a path",
                ))
            }
        };
        let target = head
            .segments
            .iter()
            .map(|s| s.ident.to_string())
            .collect::<Vec<_>>()
            .join("::");
        rows.push(LangItemRow {
            variant,
            name,
            target,
        });
    }
    Ok(rows)
}

/// Every lang item at the pinned tag, with the source read.
fn lang_items() -> Result<(Vec<LangItemRow>, Source), String> {
    let source = fetch_required(LANG_ITEMS)?;
    let file = syn::parse_file(&source.text).map_err(|e| format!("{}: {e}", source.path))?;
    let tables: Vec<&syn::ItemMacro> = file
        .items
        .iter()
        .filter_map(|i| match i {
            Item::Macro(m) if m.ident.is_none() && m.mac.path.is_ident(LANG_ITEM_TABLE) => Some(m),
            _ => None,
        })
        .collect();
    let [table] = tables.as_slice() else {
        return Err(format!(
            "{}: {} invocations of {LANG_ITEM_TABLE}!, not one",
            source.path,
            tables.len()
        ));
    };
    let rows = lang_item_rows
        .parse2(table.mac.tokens.clone())
        .map_err(|e| format!("{}: {LANG_ITEM_TABLE}!: {e}", source.path))?;
    Ok((rows, source))
}

fn header(out: &mut String, what: &str, sources: &[Source]) {
    let _ = writeln!(
        out,
        "//! {what}, generated from rustc's own sources at toolchain {TOOLCHAIN}"
    );
    let _ = writeln!(
        out,
        "//! (rust-lang/rust at tag {TOOLCHAIN}) by `{COMMAND}`:"
    );
    for s in sources {
        let _ = writeln!(out, "//! `{}`, SHA-256 {}", s.path, s.sha256);
        if let Some(note) = &s.note {
            let _ = writeln!(out, "//!   ({note})");
        }
    }
    let _ = writeln!(
        out,
        "//! Do not edit: `crate::register` matches the enum exhaustively, so a"
    );
    let _ = writeln!(
        out,
        "//! construct added here fails the build until it is registered."
    );
    let _ = writeln!(out);
    let _ = writeln!(out, "/// The toolchain these sources are.");
    let _ = writeln!(out, "pub(crate) const TOOLCHAIN: &str = \"{TOOLCHAIN}\";");
    let _ = writeln!(out);
    let _ = writeln!(out, "/// The sources read, with their SHA-256.");
    let _ = writeln!(out, "pub(crate) const SOURCES: &[(&str, &str)] = &[");
    for s in sources {
        let _ = writeln!(out, "    (\"{}\", \"{}\"),", s.path, s.sha256);
    }
    let _ = writeln!(out, "];");
    let _ = writeln!(out);
}

/// `intrinsics.rs`.
fn intrinsics_file(intrinsics: &[Intrinsic], sources: &[Source]) -> String {
    let mut out = String::new();
    header(
        &mut out,
        "core's intrinsics (every item carrying `#[rustc_intrinsic]`)",
        sources,
    );
    let _ = writeln!(
        out,
        "/// An intrinsic of `core::intrinsics` or one of its modules, by its own name."
    );
    let _ = writeln!(
        out,
        "#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]"
    );
    let _ = writeln!(out, "#[allow(non_camel_case_types)] // rustc's own names");
    let _ = writeln!(out, "pub(crate) enum Intrinsic {{");
    for i in intrinsics {
        let _ = writeln!(out, "    {},", i.name);
    }
    let _ = writeln!(out, "}}");
    let _ = writeln!(out);
    let _ = writeln!(out, "impl Intrinsic {{");
    let _ = writeln!(out, "    /// Every intrinsic, in declaration order.");
    let _ = writeln!(out, "    pub(crate) const ALL: &[Self] = &[");
    for i in intrinsics {
        let _ = writeln!(out, "        Self::{},", i.name);
    }
    let _ = writeln!(out, "    ];");
    let _ = writeln!(out);
    let _ = writeln!(out, "    /// The intrinsic's path, `module::name`.");
    let _ = writeln!(out, "    pub(crate) fn path(self) -> &'static str {{");
    let _ = writeln!(out, "        match self {{");
    for i in intrinsics {
        let _ = writeln!(
            out,
            "            Self::{} => \"{}::{}\",",
            i.name,
            i.module.join("::"),
            i.name.unraw()
        );
    }
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out);
    let _ = writeln!(out, "    /// The module that declares the intrinsic.");
    let _ = writeln!(out, "    pub(crate) fn module(self) -> &'static str {{");
    let _ = writeln!(out, "        match self {{");
    for i in intrinsics {
        let _ = writeln!(
            out,
            "            Self::{} => \"{}\",",
            i.name,
            i.module.join("::")
        );
    }
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}");
    out
}

/// `lang_items.rs`.
fn lang_items_file(rows: &[LangItemRow], source: Source) -> String {
    let mut out = String::new();
    header(
        &mut out,
        "rustc's lang items (the rows of `language_item_table!`)",
        &[source],
    );
    let _ = writeln!(
        out,
        "/// The kinds of `rustc_hir::LangItem`: an item the compiler itself knows."
    );
    let _ = writeln!(
        out,
        "#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]"
    );
    let _ = writeln!(out, "pub(crate) enum LangItem {{");
    for r in rows {
        let _ = writeln!(out, "    {},", r.variant);
    }
    let _ = writeln!(out, "}}");
    let _ = writeln!(out);
    let _ = writeln!(out, "impl LangItem {{");
    let _ = writeln!(out, "    /// Every lang item, in the table's order.");
    let _ = writeln!(out, "    pub(crate) const ALL: &[Self] = &[");
    for r in rows {
        let _ = writeln!(out, "        Self::{},", r.variant);
    }
    let _ = writeln!(out, "    ];");
    let _ = writeln!(out);
    let _ = writeln!(out, "    /// The lang item's path, `LangItem::Variant`.");
    let _ = writeln!(out, "    pub(crate) fn path(self) -> &'static str {{");
    let _ = writeln!(out, "        match self {{");
    for r in rows {
        let _ = writeln!(
            out,
            "            Self::{0} => \"LangItem::{0}\",",
            r.variant
        );
    }
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "    /// The symbol `#[lang = \"...\"]` names it by (`sym::name`)."
    );
    let _ = writeln!(out, "    pub(crate) fn name(self) -> &'static str {{");
    let _ = writeln!(out, "        match self {{");
    for r in rows {
        let _ = writeln!(
            out,
            "            Self::{} => \"{}\",",
            r.variant,
            r.name.unraw()
        );
    }
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out);
    let _ = writeln!(out, "    /// The kind of item it must be (`Target::...`).");
    let _ = writeln!(out, "    pub(crate) fn target(self) -> &'static str {{");
    let _ = writeln!(out, "        match self {{");
    for r in rows {
        let _ = writeln!(out, "            Self::{} => \"{}\",", r.variant, r.target);
    }
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}");
    out
}

/// What [`generate`] wrote.
pub struct Generated {
    pub intrinsics: usize,
    pub intrinsic_sources: usize,
    pub lang_items: usize,
}

/// Fetch the pinned sources and write `intrinsics.rs` and `lang_items.rs`
/// in `dir` (`rust/frontend/src/mir`).
pub fn generate(dir: &Path) -> Result<Generated, String> {
    let (intrinsics, sources) = intrinsics()?;
    let (rows, lang) = lang_items()?;
    let generated = Generated {
        intrinsics: intrinsics.len(),
        intrinsic_sources: sources.len(),
        lang_items: rows.len(),
    };
    let write = |name: &str, text: String| {
        let path = dir.join(name);
        std::fs::write(&path, text).map_err(|e| format!("{}: {e}", path.display()))
    };
    write("intrinsics.rs", intrinsics_file(&intrinsics, &sources))?;
    write("lang_items.rs", lang_items_file(&rows, lang))?;
    Ok(generated)
}
