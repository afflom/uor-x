//! A fixture of the rust package, written from the embedding in memory
//! (uor-x's own; not from UORust): the crate's body modules, a module per
//! library body, the identity module of its cases and, for a crate with a
//! structure, its unit, each in uor-x's naming ([`Form::UorX`]); and beside
//! them the JSON the hosts read. No module text is read back.
//!
//! * `<src>/{Crate}Mir/{Module}PartK.lex.tex`: the crate's own bodies.
//! * `<src>/RustLibrary/B<hex>.lex.tex`: each body `--link` brought in, its
//!   definition alone, as module `RustLibrary.B<hex>` (named by its κ).
//! * `<src>/<Fixture>Identity.lex.tex`: `program` (every body), `own` (the
//!   crate's), per case its arguments `args<i>x<j>` and a body of no
//!   arguments `case<i>x<j>` calling the case's body on them, and `cases`
//!   (the crate's bodies and those).
//! * `<src>/<Fixture>Unit.lex.tex`: `tests` and `structure`, where the dumps
//!   have a structure.
//! * `<dir>/`: `fixture.json`, `bodies.json`, `census.toml`, `vectors.json`,
//!   `cases.json`, `library.json`, and the dumps' `tests.json` and
//!   `structure.json` (its modules filled in).

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::Serialize;

use crate::embed::{
    definition, frame, mir_ctor, mir_name, mir_string, no_span, pretty, replace_dir, Embedding,
    Form, Listed, BODIES_JSON, GLOSSARIES, MIR, UORX_TITLE,
};
use crate::structure::{Module, Structure};
use crate::vectors::{Scalar, Vectors};
use crate::UorustError;

/// The namespace of the library bodies' modules.
const LIBRARY: &str = "RustLibrary";

/// The path prefix of a case's body: the case's theorem follows it.
const CASE: &str = "uorx-case ";

/// The namespace of core's structure datatypes.
const STRUCTURE: &str = "UorXCore.Structure::";

/// A case body's blocks: the call of the case's body, then the exit it
/// returns to.
const CALL_BLOCK: usize = 0;
const EXIT_BLOCK: usize = CALL_BLOCK + 1;

/// The return place, local 0, which a case body's call writes.
const RETURN_PLACE: usize = 0;

/// One case, as `cases.json` lists it: the theorem that states it, its
/// arguments' definition, the body it runs, the arguments (`Mir::Value`
/// terms) and the path of its case body.
#[derive(Clone, Debug, Serialize)]
pub struct Case {
    pub theorem: String,
    pub arguments: String,
    pub body: String,
    pub args: Vec<Scalar>,
    pub case: String,
}

/// A library body, as `library.json` lists it: its path, κ, module and
/// definition.
#[derive(Clone, Debug, Serialize)]
pub struct Library {
    pub path: String,
    pub kappa: String,
    pub module: String,
    pub name: String,
}

/// The fixture's name and the prefix of its modules (`fixture.json`).
#[derive(Clone, Debug, Serialize)]
pub struct Named {
    pub name: String,
    pub module: String,
}

/// What [`write`] wrote, by count.
#[derive(Clone, Debug, Default)]
pub struct Written {
    pub bodies: usize,
    pub cases: usize,
    pub library: usize,
    pub unit: bool,
}

/// The module of library body `name` (`b<hex>`): `RustLibrary.B<hex>`.
fn library_module(name: &str) -> String {
    let mut chars = name.chars();
    let first: String = chars
        .next()
        .map(|c| c.to_uppercase().collect())
        .unwrap_or_default();
    format!("{LIBRARY}.{first}{}", chars.as_str())
}

/// The file of a module under `src/`: its dotted name's segments as
/// directories.
fn module_file(module: &str) -> String {
    format!(
        "{}.lex.tex",
        module.split('.').collect::<Vec<_>>().join("/")
    )
}

/// `(cons a (cons b (nil ty)))`.
fn cons_list(items: &[String], ty: &str) -> String {
    items
        .iter()
        .rev()
        .fold(format!("(nil {ty})"), |tail, item| {
            format!("(cons {item} {tail})")
        })
}

/// A `(List ty)` term of `items` whose nesting grows with the logarithm of
/// their count: LexLean reads a module as JSON, which bounds its nesting.
fn balanced(items: &[String], ty: &str) -> String {
    match items {
        [] | [_] => cons_list(items, ty),
        _ => {
            let (left, right) = items.split_at(items.len() / 2);
            format!(
                "(prim append {} {} : (List {ty}))",
                balanced(left, ty),
                balanced(right, ty)
            )
        }
    }
}

/// A module of the rust package: `decls` framed as module `name`, with the
/// imports `imports`.
fn module(name: &str, imports: &[String], decls: &[String]) -> String {
    let imports: String = imports
        .iter()
        .map(|m| format!("\\importmodule{{{m}}}\n"))
        .collect();
    format!(
        "\\begin{{lexlean}}{{{name}}}\n{GLOSSARIES}{imports}\\title{{{UORX_TITLE}}}\n\\begin{{semanticmodule}}\n{}\n\\end{{semanticmodule}}\n\\end{{lexlean}}\n",
        decls.join("\n\n")
    )
}

/// Bytes as a LexLean byte literal.
fn hex_bytes(text: &str) -> String {
    let hex: String = text.bytes().map(|b| format!("{b:02x}")).collect();
    format!("0x{hex}")
}

fn boolean(b: bool) -> &'static str {
    if b {
        "true"
    } else {
        "false"
    }
}

/// The dumps' structure with a module per dumps directory listing the
/// bodies embedded from it (package 0, target 0: the library), where the
/// dumps have one.
pub fn structure(embedding: &Embedding, dumps: &Path) -> Result<Option<Structure>, UorustError> {
    let file = dumps.join("structure.json");
    if !file.exists() {
        return Ok(None);
    }
    let text = crate::embed::read_text(&file)?;
    let mut s: Structure = serde_json::from_str(&text)
        .map_err(|e| UorustError::Tool(format!("{}: {e}", file.display())))?;
    let mut modules: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for b in &embedding.bodies {
        modules
            .entry(b.module.clone())
            .or_default()
            .push(b.path.clone());
    }
    s.modules = modules
        .into_iter()
        .map(|(path, bodies)| Module {
            path,
            package: 0,
            target: 0,
            bodies,
        })
        .collect();
    Ok(Some(s))
}

/// The vectors of the embedding's `bodies`, with its program's facts.
pub fn vectors(embedding: &Embedding, bodies: &[Listed]) -> crate::vectors::File {
    let mut vectors = crate::vectors::vectors(bodies, embedding.width);
    vectors.program = embedding.program;
    vectors
}

/// The files beside the body modules that `uorust embed`'s layout adds:
/// `vectors.json`, and the dumps' `tests.json` and `structure.json`.
pub fn uorust_extras(
    embedding: &Embedding,
    dumps: &Path,
) -> Result<BTreeMap<String, Vec<u8>>, UorustError> {
    let mut files = BTreeMap::new();
    files.insert(
        "vectors.json".to_string(),
        pretty("vectors.json", &vectors(embedding, &embedding.bodies))?.into_bytes(),
    );
    extras(embedding, dumps, &mut files)?;
    Ok(files)
}

/// The dumps' `tests.json`, as it is, and `structure.json`, filled in.
fn extras(
    embedding: &Embedding,
    dumps: &Path,
    files: &mut BTreeMap<String, Vec<u8>>,
) -> Result<Option<Structure>, UorustError> {
    let tests = dumps.join("tests.json");
    if tests.exists() {
        let bytes = std::fs::read(&tests).map_err(|e| crate::error::io(&tests, e))?;
        files.insert("tests.json".into(), bytes);
    }
    let s = structure(embedding, dumps)?;
    if let Some(s) = &s {
        files.insert(
            "structure.json".into(),
            pretty("structure.json", s)?.into_bytes(),
        );
    }
    Ok(s)
}

/// Write the fixture `dir` names (its file name) from `embedding` of
/// `dumps`: its modules under `src`, its JSON in `dir` (see the module's
/// documentation). `dir` is replaced; under `src` the crate's body
/// directory is, and each library body's module is written over its own.
pub fn write(
    embedding: &Embedding,
    dumps: &Path,
    src: &Path,
    dir: &Path,
) -> Result<Written, UorustError> {
    let name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| UorustError::Tool(format!("{}: no fixture name", dir.display())))?
        .to_string();
    let prefix = crate::lex::pascal(&[&name]);
    let facts = embedding
        .program
        .filter(|f| f.big_endian.is_some())
        .ok_or_else(|| {
            UorustError::Tool(format!(
                "{name}: the dumps record no data layout (target.toml)"
            ))
        })?;
    let library = |b: &Listed| embedding.library.contains(&b.module);
    // Each body's definition, by κ, and each part's module, by file.
    let decls: BTreeMap<&str, &str> = embedding
        .parts
        .iter()
        .flat_map(|p| p.decls.iter().map(|(k, d)| (k.as_str(), d.as_str())))
        .collect();
    let part_of: BTreeMap<&str, &str> = embedding
        .parts
        .iter()
        .map(|p| (p.file.as_str(), p.name.as_str()))
        .collect();

    // The bodies, a library body's file its own module's.
    let bodies: Vec<Listed> = embedding
        .bodies
        .iter()
        .map(|b| {
            let mut b = b.clone();
            if library(&b) {
                b.file = module_file(&library_module(&b.name));
            }
            b
        })
        .collect();
    let qualified = |b: &Listed| -> String {
        let module = if library(b) {
            library_module(&b.name)
        } else {
            part_of
                .get(b.file.as_str())
                .map(|m| m.to_string())
                .unwrap_or_default()
        };
        format!("({module}::{})", b.name)
    };

    let mut src_files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut entries: BTreeMap<String, Library> = BTreeMap::new();
    for b in bodies.iter().filter(|b| library(b)) {
        let module = library_module(&b.name);
        let decl = decls.get(b.kappa.as_str()).copied().unwrap_or_default();
        src_files.insert(
            module_file(&module),
            frame(Form::UorX, &module, decl).into_bytes(),
        );
        entries.insert(
            b.path.clone(),
            Library {
                path: b.path.clone(),
                kappa: b.kappa.clone(),
                module,
                name: b.name.clone(),
            },
        );
    }
    let mut home: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut own_parts: BTreeSet<String> = BTreeSet::new();
    for p in embedding
        .parts
        .iter()
        .filter(|p| !embedding.library.contains(&p.module))
    {
        let file = p
            .file
            .strip_prefix(&format!("{}/", embedding.home))
            .unwrap_or(&p.file);
        home.insert(file.to_string(), p.text(Form::UorX).into_bytes());
    }
    for b in bodies.iter().filter(|b| !library(b)) {
        if let Some(m) = part_of.get(b.file.as_str()) {
            own_parts.insert(m.to_string());
        }
    }

    // The identity module.
    let program = |name: &str, items: Vec<String>| {
        definition(
            name,
            &mir_name("Program"),
            &format!(
                "(record {} {{bodies := {}, dictionary := (nil {}), ubChecks := {}, contractChecks := {}, overflowChecks := {}, pointerWidth := {}, bigEndian := {}, globals := {}}})",
                mir_name("Program"),
                balanced(&items, &mir_name("Body")),
                mir_name("Binding"),
                boolean(facts.ub_checks),
                boolean(facts.contract_checks),
                boolean(facts.overflow_checks),
                facts.pointer_width,
                boolean(facts.big_endian.unwrap_or_default()),
                facts.globals,
            ),
        )
    };
    let own: Vec<String> = bodies
        .iter()
        .filter(|b| !library(b))
        .map(qualified)
        .collect();
    let mut decls_out = vec![
        program("program", bodies.iter().map(qualified).collect()),
        program("own", own.clone()),
    ];
    let vectors = vectors(embedding, &bodies);
    let runs_of: BTreeMap<&str, &Vectors> = vectors
        .bodies
        .iter()
        .map(|v| (v.path.as_str(), v))
        .collect();
    let mut cases = Vec::new();
    let mut wrappers = Vec::new();
    for (i, b) in bodies.iter().enumerate() {
        let runs: Vec<Vec<Scalar>> = match runs_of.get(b.path.as_str()) {
            Some(v) if !v.vectors.is_empty() => v.vectors.clone(),
            _ => vec![Vec::new()],
        };
        for (j, args) in runs.into_iter().enumerate() {
            let (theorem, arguments, wrapper) = (
                format!("same{i}x{j}"),
                format!("args{i}x{j}"),
                format!("case{i}x{j}"),
            );
            let values: Vec<String> = args.iter().map(|a| a.value()).collect();
            decls_out.push(definition(
                &arguments,
                &format!("(List {})", mir_name("Value")),
                &cons_list(&values, &mir_name("Value")),
            ));
            let returns = embedding.returns.get(&b.kappa).cloned().unwrap_or_default();
            decls_out.push(case_body(
                &wrapper,
                &format!("{CASE}{theorem}"),
                &b.path,
                &returns,
                &args,
            ));
            wrappers.push(format!("({wrapper})"));
            cases.push(Case {
                case: format!("{CASE}{theorem}"),
                theorem,
                arguments,
                body: b.path.clone(),
                args,
            });
        }
    }
    decls_out.push(program("cases", own.into_iter().chain(wrappers).collect()));
    let imports: BTreeSet<String> = entries
        .values()
        .map(|e| e.module.clone())
        .chain(own_parts)
        .collect();
    let identity = format!("{prefix}Identity");
    let mut head = vec![MIR.to_string()];
    head.extend(imports);
    src_files.insert(
        format!("{identity}.lex.tex"),
        module(&identity, &head, &decls_out).into_bytes(),
    );

    // JSON beside it; the unit where the dumps have a structure.
    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    files.insert(
        "fixture.json".into(),
        pretty(
            "fixture.json",
            &Named {
                name: name.clone(),
                module: prefix.clone(),
            },
        )?
        .into_bytes(),
    );
    files.insert(
        BODIES_JSON.into(),
        pretty(BODIES_JSON, &bodies)?.into_bytes(),
    );
    files.insert("census.toml".into(), embedding.census.render().into_bytes());
    files.insert(
        "vectors.json".into(),
        pretty("vectors.json", &vectors)?.into_bytes(),
    );
    files.insert(
        "cases.json".into(),
        pretty("cases.json", &cases)?.into_bytes(),
    );
    let library_list: Vec<&Library> = entries.values().collect();
    files.insert(
        "library.json".into(),
        pretty("library.json", &library_list)?.into_bytes(),
    );
    let structure = extras(embedding, dumps, &mut files)?;
    let unit_file = src.join(format!("{prefix}Unit.lex.tex"));
    match &structure {
        Some(s) => {
            src_files.insert(
                format!("{prefix}Unit.lex.tex"),
                unit(&prefix, s).into_bytes(),
            );
        }
        None if unit_file.exists() => {
            std::fs::remove_file(&unit_file).map_err(|e| crate::error::io(&unit_file, e))?;
        }
        None => {}
    }

    replace_dir(&src.join(&embedding.home), Some(&home))?;
    for (path, bytes) in &src_files {
        let file = src.join(path);
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent).map_err(|e| crate::error::io(parent, e))?;
        }
        std::fs::write(&file, bytes).map_err(|e| crate::error::io(&file, e))?;
    }
    replace_dir(dir, Some(&files))?;
    Ok(Written {
        bodies: bodies.len(),
        cases: cases.len(),
        library: entries.len(),
        unit: structure.is_some(),
    })
}

/// A case as a body of no arguments, `path`: it calls `callee` on `args`
/// (constants) and returns what that returns, a `returns`.
fn case_body(name: &str, path: &str, callee: &str, returns: &str, args: &[Scalar]) -> String {
    let operands: Vec<String> = args
        .iter()
        .map(|a| mir_ctor("Operand.constant", &[a.constant()]))
        .collect();
    let call = mir_ctor(
        "Terminator.call",
        &[
            format!(
                "(record {} {{base := {RETURN_PLACE}, projection := (nil {})}})",
                mir_name("Place"),
                mir_name("Proj")
            ),
            mir_ctor("Callee.body", &[mir_string(callee)]),
            cons_list(&operands, &mir_name("Operand")),
            format!("(ctor Option.some [Nat] {EXIT_BLOCK})"),
            no_span(),
        ],
    );
    let block = |terminator: String| {
        format!(
            "(record {} {{statements := (nil {}), terminator := {terminator}}})",
            mir_name("Block"),
            mir_name("Statement")
        )
    };
    // In order: CALL_BLOCK, then EXIT_BLOCK.
    let blocks = [block(call), block(mir_ctor("Terminator.exit", &[]))];
    definition(
        name,
        &mir_name("Body"),
        &format!(
            "(record {} {{path := {}, arity := 0, locals := {}, blocks := {}, entry := {CALL_BLOCK}, tracked := (ctor Option.none [Bool])}})",
            mir_name("Body"),
            mir_string(path),
            cons_list(&[returns.to_string()], &mir_name("Ty")),
            cons_list(&blocks, &mir_name("Block")),
        ),
    )
}

/// The unit module of fixture `prefix`: its tests and its structure
/// (effects are `Census.hostCalls` of the lowered program).
fn unit(prefix: &str, s: &Structure) -> String {
    let st = |name: &str| format!("{STRUCTURE}{name}");
    let checksum = |kind: &str, hex: &str| match kind {
        "none" => format!("(ctor {}Checksum.none)", STRUCTURE),
        _ => format!("(ctor {}Checksum.{kind} 0x{hex})", STRUCTURE),
    };
    let packages: Vec<String> = s
        .packages
        .iter()
        .map(|p| {
            let deps: Vec<String> = p.dependencies.iter().map(usize::to_string).collect();
            format!(
                "(record {} {{name := {}, version := {}, ecosystem := (ctor {}Ecosystem.{}), source := {}, checksum := {}, license := {}, dependencies := {}, local := {}}})",
                st("Package"),
                hex_bytes(&p.name),
                hex_bytes(&p.version),
                STRUCTURE,
                p.ecosystem,
                hex_bytes(&p.source),
                checksum(&p.checksum.kind, &p.checksum.hex),
                hex_bytes(&p.license),
                cons_list(&deps, "Nat"),
                boolean(p.local),
            )
        })
        .collect();
    let targets: Vec<String> = s
        .targets
        .iter()
        .map(|t| {
            let roots: Vec<String> = t.roots.iter().map(|r| hex_bytes(r)).collect();
            let settings: Vec<String> = t
                .settings
                .iter()
                .map(|x| {
                    format!(
                        "(record {} {{key := {}, value := {}}})",
                        st("Setting"),
                        hex_bytes(&x.key),
                        hex_bytes(&x.value)
                    )
                })
                .collect();
            format!(
                "(record {} {{name := {}, kind := {}, roots := {}, settings := {}}})",
                st("Target"),
                hex_bytes(&t.name),
                hex_bytes(&t.kind),
                cons_list(&roots, "Bytes"),
                cons_list(&settings, &st("Setting")),
            )
        })
        .collect();
    let modules: Vec<String> = s
        .modules
        .iter()
        .map(|m| {
            let bodies: Vec<String> = m.bodies.iter().map(|b| mir_string(b)).collect();
            format!(
                "(record {} {{path := {}, package := {}, target := {}, bodies := {}}})",
                st("Module"),
                hex_bytes(&m.path),
                m.package,
                m.target,
                cons_list(&bodies, "String"),
            )
        })
        .collect();
    let tests: Vec<String> = s
        .tests
        .iter()
        .map(|t| {
            format!(
                "(record {} {{name := {}, body := {}, expectsPanic := {}}})",
                st("Test"),
                mir_string(&t.name),
                mir_string(&t.body),
                boolean(t.expects_panic)
            )
        })
        .collect();
    let decls = [
        definition("tests", &format!("(List {})", st("Test")), &cons_list(&tests, &st("Test"))),
        definition(
            "structure",
            &st("Structure"),
            &format!(
                "(record {} {{name := {}, version := {}, namespace := {}, created := {}, root := {}, packages := {}, targets := {}, modules := {}, effects := (UorXCore.Census::hostCalls (Lower::lower ({prefix}Identity::program))), tests := (tests)}})",
                st("Structure"),
                hex_bytes(&s.name),
                hex_bytes(&s.version),
                hex_bytes(&s.namespace),
                hex_bytes(&s.created),
                s.root,
                cons_list(&packages, &st("Package")),
                cons_list(&targets, &st("Target")),
                cons_list(&modules, &st("Module")),
            ),
        ),
    ];
    let imports: Vec<String> = [
        format!("{prefix}Identity"),
        "Lower".into(),
        "UorXCore.Census".into(),
        "UorXCore.Structure".into(),
    ]
    .into();
    module(&format!("{prefix}Unit"), &imports, &decls)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_nest_by_halves() {
        let items: Vec<String> = ["a", "b", "c"].iter().map(|s| s.to_string()).collect();
        assert_eq!(cons_list(&items[..2], "T"), "(cons a (cons b (nil T)))");
        assert_eq!(balanced(&[], "T"), "(nil T)");
        assert_eq!(
            balanced(&items, "T"),
            "(prim append (cons a (nil T)) (prim append (cons b (nil T)) (cons c (nil T)) : (List T)) : (List T))"
        );
    }

    #[test]
    fn a_library_body_is_its_own_module() {
        assert_eq!(library_module("b0ee1"), "RustLibrary.B0ee1");
        assert_eq!(
            module_file("RustLibrary.B0ee1"),
            "RustLibrary/B0ee1.lex.tex"
        );
        assert_eq!(hex_bytes("ab"), "0x6162");
        assert_eq!(hex_bytes(""), "0x");
    }

    #[test]
    fn a_unit_states_its_tests_and_structure() {
        let s = Structure {
            name: "u".into(),
            version: "1".into(),
            namespace: "n".into(),
            created: crate::structure::CREATED.into(),
            root: 0,
            packages: vec![],
            targets: vec![],
            modules: vec![Module {
                path: "crate".into(),
                package: 0,
                target: 0,
                bodies: vec!["f".into()],
            }],
            tests: vec![crate::dump::Test {
                name: "t".into(),
                body: "f".into(),
                expects_panic: true,
            }],
        };
        let text = unit("U", &s);
        assert!(text.starts_with("\\begin{lexlean}{UUnit}\n"));
        assert!(text.contains("\\importmodule{UIdentity}\n\\importmodule{Lower}\n"));
        assert!(text.contains("body: (cons (record UorXCore.Structure::Test {name := \"t\", body := \"f\", expectsPanic := true}) (nil UorXCore.Structure::Test))"));
        assert!(text.contains("bodies := (cons \"f\" (nil String))"));
        assert!(text.contains(
            "effects := (UorXCore.Census::hostCalls (Lower::lower (UIdentity::program)))"
        ));
        assert!(!text.contains("theorem{"));
        assert!(!text.contains("\\importmodule{Testing}"));
    }

    #[test]
    fn a_case_body_calls_its_body_on_constants() {
        let text = case_body(
            "case0x0",
            "uorx-case same0x0",
            "f",
            "(ctor Mir::Ty.bool)",
            &[Scalar::Boolean(true)],
        );
        assert!(text.contains("(ctor Mir::Callee.body \"f\") (cons (ctor Mir::Operand.constant (ctor Mir::Const.boolean true)) (nil Mir::Operand))"));
        assert!(text.contains("locals := (cons (ctor Mir::Ty.bool) (nil Mir::Ty))"));
    }
}
