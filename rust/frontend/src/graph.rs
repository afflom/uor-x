//! A program of several crates as uor-x's module graph: each crate's bodies
//! embedded once, as the module that crate compiles to, with every path
//! qualified by its crate's name, so a call from one crate into another
//! names the same path the other's module defines (uor-x's own; not from
//! UORust).
//!
//! The crates are given in dependency order. Each is linked as a library
//! ([`crate::embed::link_library`]) with core and the crates before it, so a
//! call into a crate it depends on resolves by that crate's link, as a call
//! into core does, and its bodies are the same bodies whichever crate's
//! embedding reaches them. What a crate depends on is cargo's: the
//! `structure.json` of its dumps (`uorx-mir dump`, from `cargo metadata`)
//! lists its package first, with its dependencies.
//!
//! * `<src>/{Crate}Mir/B<hex>.lex.tex`: each body of each crate, a module
//!   named by its κ.
//! * `<src>/RustLibrary/B<hex>.lex.tex`: each body of a `--link` library
//!   (core) the crates reach, as a fixture writes it.
//! * `<out>/modules.json`: the graph's name (`<out>`'s) and unit prefix, its entry (the last crate), its
//!   program's parameters, and per crate its name, its body modules'
//!   namespace, the crates it imports, its bodies and the library bodies
//!   it reaches; and the entry's tests, their bodies qualified.
//! * `<out>/structure.json`: the entry's structure, with one module per
//!   crate listing its bodies, and its tests.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::Serialize;

use crate::embed::{
    definition, frame, home, link_library, mir_name, pretty, replace_dir, Form, Linked,
};
use crate::fixture::{body_module, library_module, module_file, Library};
use crate::structure::{Module, Structure};
use crate::UorustError;

/// One body of a crate's module: its path, κ, module and definition, and the
/// file its module is written to under the source directory.
#[derive(Clone, Debug, Serialize)]
pub struct Body {
    pub path: String,
    pub kappa: String,
    pub module: String,
    pub name: String,
    pub file: String,
}

/// One crate's module, as `modules.json` lists it.
#[derive(Clone, Debug, Serialize)]
pub struct Crate {
    pub name: String,
    /// The namespace of its body modules (`{Crate}Mir`).
    pub namespace: String,
    /// The crates of the graph it depends on, as cargo resolves them.
    pub imports: Vec<String>,
    pub bodies: Vec<Body>,
    /// The library bodies (of `--link`) its bodies reach.
    pub library: Vec<Library>,
}

/// The parameters of the program the graph runs in, named as `Mir.Program`'s
/// fields, from the entry's dumps: nothing here is chosen by the embedding.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    pub pointer_width: u32,
    pub big_endian: bool,
    pub globals: usize,
    pub overflow_checks: bool,
    pub ub_checks: bool,
    pub contract_checks: bool,
}

/// `modules.json`.
#[derive(Clone, Debug, Serialize)]
pub struct Graph {
    /// The graph's name (its output directory's) and the prefix of its
    /// unit's name, as a fixture's `fixture.json` gives them.
    pub name: String,
    pub module: String,
    pub entry: String,
    pub program: Program,
    pub crates: Vec<Crate>,
    pub tests: Vec<crate::dump::Test>,
}

/// A crate's path for an item of its own: its name, then the item's path in
/// the crate (as [`link_library`] keys it).
fn qualified(krate: &str, path: &str) -> String {
    format!("{krate}::{path}")
}

/// The structure the dumps under `dumps` record (their package first).
fn dumped_structure(dumps: &Path) -> Result<Structure, UorustError> {
    let file = dumps.join("structure.json");
    let text = crate::embed::read_text(&file)?;
    serde_json::from_str(&text).map_err(|e| UorustError::Tool(format!("{}: {e}", file.display())))
}

/// The dumps' tests (`tests.json`), none where the dumps have none.
fn dumped_tests(dumps: &Path) -> Result<Vec<crate::dump::Test>, UorustError> {
    let file = dumps.join("tests.json");
    if !file.exists() {
        return Ok(Vec::new());
    }
    let text = crate::embed::read_text(&file)?;
    serde_json::from_str(&text).map_err(|e| UorustError::Tool(format!("{}: {e}", file.display())))
}

/// Embed the crates `crates` (name and dumps, in dependency order: each
/// after every crate it depends on) as modules linked against the libraries
/// `link` (core), whose sources are under `library` as [`crate::embed::embedding`]
/// reads them, and write them (see the module's documentation).
pub fn write(
    library: &Path,
    link: &[(&str, &Path)],
    crates: &[(&str, &Path)],
    src: &Path,
    out: &Path,
) -> Result<Graph, UorustError> {
    crate::model::evaluator()?;
    let root = library.parent().unwrap_or(library);
    let (entry, entry_dumps) = *crates
        .last()
        .ok_or_else(|| UorustError::Tool("modules: no crate to embed".into()))?;
    let mut linked: Vec<Linked> = Vec::new();
    for (lib, dir) in link {
        linked.push(link_library(lib, &[], root, dir, &linked)?);
    }
    let libraries = linked.len();
    let given: BTreeSet<&str> = crates.iter().map(|(name, _)| *name).collect();
    let mut imports: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (name, dumps) in crates {
        let s = dumped_structure(dumps)?;
        let package = s
            .packages
            .first()
            .filter(|p| p.name == *name)
            .ok_or_else(|| UorustError::Tool(format!("modules: {}'s structure is not {name}'s", dumps.display())))?;
        let deps: Vec<String> = package
            .dependencies
            .iter()
            .filter_map(|&i| s.packages.get(i))
            .map(|p| p.name.clone())
            .collect();
        if let Some(missing) = deps.iter().find(|d| !given.contains(d.as_str())) {
            return Err(UorustError::Tool(format!("modules: {name} depends on {missing}, which is not one of the crates")));
        }
        if let Some(later) = deps.iter().find(|d| !imports.contains_key(*d)) {
            return Err(UorustError::Tool(format!("modules: {name} depends on {later}, which comes after it")));
        }
        linked.push(link_library(name, &deps, root, dumps, &linked)?);
        imports.insert(name.to_string(), deps);
    }
    // A static is a global by its index in its crate's own statics: one
    // numbering, so at most one crate of the graph may hold statics.
    let holding: Vec<&Linked> = linked[libraries..].iter().filter(|l| l.globals > 0).collect();
    if holding.len() > 1 {
        return Err(UorustError::Tool(format!(
            "modules: {} crates hold statics, whose globals would share their indices",
            holding.len()
        )));
    }
    // The entry, linked last.
    let target = linked[linked.len() - 1].target;
    let program = Program {
        pointer_width: target.width,
        big_endian: target.big_endian.ok_or_else(|| {
            UorustError::Tool(format!("modules: {entry}'s dumps record no data layout (target.toml)"))
        })?,
        globals: holding.first().map_or(0, |l| l.globals),
        overflow_checks: target.overflow_checks,
        ub_checks: target.debug_assertions,
        contract_checks: target.contract_checks,
    };
    // Every body of the graph and its libraries, by key, with the index of
    // the crate or library that holds it.
    let mut owner: BTreeMap<&str, (usize, &str, &crate::embed::Embedded)> = BTreeMap::new();
    for (i, l) in linked.iter().enumerate() {
        for (key, (kappa, e)) in &l.every {
            owner.entry(key.as_str()).or_insert((i, kappa.as_str(), e));
        }
    }
    let mut src_files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut listed = Vec::new();
    for (l, (name, _)) in linked[libraries..].iter().zip(crates) {
        let namespace = home(name);
        let mut bodies = Vec::new();
        let mut home_files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        for (key, (kappa, e)) in &l.every {
            let def = crate::embed::def_name(kappa);
            let module = body_module(&namespace, &def);
            let file = module_file(&module);
            let decl = definition(&def, &mir_name("Body"), &e.term);
            home_files.insert(
                file.strip_prefix(&format!("{namespace}/")).unwrap_or(&file).to_string(),
                frame(Form::UorX, &module, &decl).into_bytes(),
            );
            bodies.push(Body { path: key.clone(), kappa: kappa.clone(), module, name: def, file });
        }
        // The library bodies its bodies reach, through other crates' too.
        let mut seen: BTreeSet<&str> = BTreeSet::new();
        let mut work: Vec<&str> = l.every.values().flat_map(|(_, e)| e.callees.iter().map(String::as_str)).collect();
        let mut library_bodies: BTreeMap<String, Library> = BTreeMap::new();
        while let Some(k) = work.pop() {
            if !seen.insert(k) {
                continue;
            }
            let Some(&(i, kappa, e)) = owner.get(k) else { continue };
            work.extend(e.callees.iter().map(String::as_str));
            if i >= libraries {
                continue;
            }
            let def = crate::embed::def_name(kappa);
            let module = library_module(&def);
            let decl = definition(&def, &mir_name("Body"), &e.term);
            src_files.insert(module_file(&module), frame(Form::UorX, &module, &decl).into_bytes());
            library_bodies.insert(
                k.to_string(),
                Library { path: k.to_string(), kappa: kappa.to_string(), module, name: def },
            );
        }
        replace_dir(&src.join(&namespace), Some(&home_files))?;
        listed.push(Crate {
            name: name.to_string(),
            namespace,
            imports: imports.get(*name).cloned().unwrap_or_default(),
            bodies,
            library: library_bodies.into_values().collect(),
        });
    }
    for (path, bytes) in &src_files {
        let file = src.join(path);
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent).map_err(|e| crate::error::io(parent, e))?;
        }
        std::fs::write(&file, bytes).map_err(|e| crate::error::io(&file, e))?;
    }
    // The entry's tests and structure, every body path qualified.
    let tests: Vec<crate::dump::Test> = dumped_tests(entry_dumps)?
        .into_iter()
        .map(|t| crate::dump::Test { body: qualified(entry, &t.body), ..t })
        .collect();
    let mut structure = dumped_structure(entry_dumps)?;
    structure.modules = listed
        .iter()
        .map(|c| Module {
            path: c.name.clone(),
            package: structure.packages.iter().position(|p| p.name == c.name).unwrap_or_default(),
            target: 0,
            bodies: c.bodies.iter().map(|b| b.path.clone()).collect(),
        })
        .collect();
    structure.tests = tests.clone();
    let name = out
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| UorustError::Tool(format!("{}: no graph name", out.display())))?
        .to_string();
    let module = crate::lex::pascal(&[&name]);
    let graph = Graph { name, module, entry: entry.to_string(), program, crates: listed, tests };
    let mut files = BTreeMap::new();
    files.insert("modules.json".to_string(), pretty("modules.json", &graph)?.into_bytes());
    files.insert("structure.json".to_string(), pretty("structure.json", &structure)?.into_bytes());
    for (path, bytes) in &files {
        let file = out.join(path);
        std::fs::create_dir_all(out).map_err(|e| crate::error::io(out, e))?;
        std::fs::write(&file, bytes).map_err(|e| crate::error::io(&file, e))?;
    }
    Ok(graph)
}
