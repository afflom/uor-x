//! Each library item's one path: the path its crate declares it at, under
//! the crate's name, which every path a `use` re-exports it by leads to.
//! std's `std::slice::Iter` is alloc's `alloc::slice::Iter`, which is
//! core's `core::slice::Iter`, declared at `core::slice::iter::Iter`. A
//! crate prints its own items without its name (`slice::iter::Iter` in
//! core) and another crate's under that crate's (`std::slice::Iter`), so
//! two crates' prints of one type have that one path.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::rc::Rc;

use super::core::{crate_scope, crate_sources, uses_of, UseScope};
use super::parse::split_path;

/// The items and `use`s of the library crates under a root, each crate's
/// read from its source the first time a path names it.
pub(crate) struct Paths {
    root: PathBuf,
    crates: RefCell<BTreeMap<String, Option<Rc<Crate>>>>,
}

/// What a crate's source declares, each path qualified by the crate's name.
#[derive(Default)]
struct Crate {
    /// The paths of its modules and of the types it declares.
    declared: BTreeSet<String>,
    /// Each name a `use` binds in a module, by its path there, with the
    /// path it names.
    uses: BTreeMap<String, String>,
}

impl Crate {
    /// The crate `scope` names, read from its `sources`.
    fn read(scope: &UseScope, sources: &[(Vec<String>, syn::File)]) -> Self {
        fn items(scope: &UseScope, module: &[String], list: &[syn::Item], out: &mut Crate) {
            let at = |name: &syn::Ident| {
                let mut path = module.to_vec();
                path.push(name.to_string());
                path
            };
            for item in list {
                let declared = match item {
                    syn::Item::Struct(i) => Some(&i.ident),
                    syn::Item::Enum(i) => Some(&i.ident),
                    syn::Item::Union(i) => Some(&i.ident),
                    syn::Item::Trait(i) => Some(&i.ident),
                    syn::Item::TraitAlias(i) => Some(&i.ident),
                    syn::Item::Type(i) => Some(&i.ident),
                    syn::Item::Mod(i) => Some(&i.ident),
                    _ => None,
                };
                if let Some(name) = declared {
                    out.declared.insert(scope.path(&at(name)));
                }
                match item {
                    syn::Item::Use(u) => {
                        for ((m, name), target) in uses_of(scope, module, u) {
                            out.uses.insert(format!("{m}::{name}"), target);
                        }
                    }
                    syn::Item::Mod(m) => {
                        if let Some((_, inner)) = &m.content {
                            items(scope, &at(&m.ident), inner, out);
                        }
                    }
                    _ => {}
                }
            }
        }
        let mut out = Crate::default();
        for (module, file) in sources {
            // A file's module, and each module it is in.
            for n in 0..=module.len() {
                out.declared.insert(scope.path(&module[..n]));
            }
            items(scope, module, &file.items, &mut out);
        }
        out
    }
}

impl Paths {
    /// The crates of `root`, as `library/<crate>/src` lays out each.
    pub(crate) fn new(root: &std::path::Path) -> Self {
        Paths {
            root: root.to_path_buf(),
            crates: RefCell::default(),
        }
    }

    /// The crate `name`, read the first time; `None` where the root has
    /// no such crate.
    fn krate(&self, name: &str) -> Option<Rc<Crate>> {
        if let Some(found) = self.crates.borrow().get(name) {
            return found.clone();
        }
        let dir = self.root.join("library").join(name).join("src");
        let read = dir.is_dir().then(|| {
            let sources = crate_sources(&self.root, name);
            Rc::new(Crate::read(&crate_scope(name, &sources), &sources))
        });
        self.crates
            .borrow_mut()
            .insert(name.to_string(), read.clone());
        read
    }

    /// The one path of the type or module `printed` names, as the crate
    /// `home` prints it (its own items without its name, another crate's
    /// under that crate's): the path its crate declares it at, under the
    /// crate's name. `None` where no crate of the root declares it.
    pub(crate) fn canonical(&self, home: &str, printed: &str) -> Option<String> {
        let segments = split_path(printed);
        let (first, _) = segments.split_first()?;
        let own = self.krate(home).is_some_and(|c| {
            let at = format!("{home}::{first}");
            c.declared.contains(&at) || c.uses.contains_key(&at)
        });
        let qualified = if own {
            format!("{home}::{printed}")
        } else {
            printed.to_string()
        };
        let path = self.resolve(&qualified, &mut BTreeSet::new())?;
        let krate = split_path(&path).first().copied()?;
        self.krate(krate)?.declared.contains(&path).then_some(path)
    }

    /// The item the crate-qualified `path` names, each of its segments
    /// followed through the `use` that binds it where no item of its
    /// module has its name. `seen` holds the bindings followed, each once.
    fn resolve(&self, path: &str, seen: &mut BTreeSet<String>) -> Option<String> {
        let segments = split_path(path);
        let (krate, rest) = segments.split_first()?;
        let mut at = krate.to_string();
        for segment in rest {
            let next = format!("{at}::{segment}");
            let crate_of = split_path(&at).first().copied()?.to_string();
            let c = self.krate(&crate_of)?;
            at = match c.uses.get(&next) {
                Some(target) if !c.declared.contains(&next) && seen.insert(next.clone()) => {
                    self.resolve(target, seen)?
                }
                _ => next,
            };
        }
        Some(at)
    }
}

#[cfg(test)]
mod paths_tests {
    use super::*;

    /// A library laid out as rust-src lays out core, alloc and std, each
    /// with the re-exports `std::slice::Iter` is printed by.
    fn library(root: &std::path::Path) {
        let files = [
            (
                "core/src/lib.rs",
                "#![no_std]\nextern crate self as core;\npub mod slice;",
            ),
            ("core/src/slice/mod.rs", "mod iter;\npub use iter::Iter;"),
            ("core/src/slice/iter.rs", "pub struct Iter<'a, T>(&'a T);"),
            (
                "alloc/src/lib.rs",
                "#![no_std]\npub mod slice;\npub mod env {}",
            ),
            ("alloc/src/slice.rs", "pub use core::slice::Iter;"),
            (
                "std/src/lib.rs",
                "#![no_std]\nextern crate alloc as alloc_crate;\npub use alloc_crate::slice;\npub use alloc_crate::env;\npub mod env;",
            ),
            ("std/src/env.rs", "pub struct Args;"),
        ];
        for (file, text) in files {
            let path = root.join("library").join(file);
            std::fs::create_dir_all(path.parent().expect("a directory")).expect("makes it");
            std::fs::write(path, text).expect("writes it");
        }
    }

    #[test]
    fn a_reexported_type_has_the_path_its_crate_declares_it_at() {
        let root = std::env::temp_dir().join(format!("uorx-paths-{}", std::process::id()));
        library(&root);
        let paths = Paths::new(&root);
        let declared = Some("core::slice::iter::Iter".to_string());
        // Another crate's print, through std's and alloc's re-exports.
        assert_eq!(paths.canonical("core", "std::slice::Iter"), declared);
        // core's own print, without its name.
        assert_eq!(paths.canonical("core", "slice::iter::Iter"), declared);
        assert_eq!(paths.canonical("core", "slice::Iter"), declared);
        // A module a crate declares is its own, before a `use` of its name.
        assert_eq!(
            paths.canonical("std", "env::Args"),
            Some("std::env::Args".to_string())
        );
        // A path no crate declares has none.
        assert_eq!(paths.canonical("core", "slice::Missing"), None);
        std::fs::remove_dir_all(&root).expect("removes it");
    }
}
