//! `uorx-mir`: dump a Cargo package's MIR, and embed MIR dumps as LexLean.

use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "usage:
  uorx-mir toolchain
      Print the rustc toolchain the MIR path is pinned to (rustup's name).
  uorx-mir dump [--tests] <cargo-package> <out-dir>
      Dump the package's library MIR with the pinned rustc into <out-dir>: one
      directory per module, beside target.toml (the embedding's input).
      With --tests the library is built as its test target: its #[test]
      functions are dumped too, and listed in <out-dir>/tests.json.
  uorx-mir embed <crate> <library-dir> <dumps-dir> <fixture-dir> --src <src-dir> [--only <module>]... [--link <crate>=<dumps>]...
      Embed every body of <dumps-dir> as a fixture of the rust package, in
      uor-x's naming: under <src-dir> the crate's body modules
      (<Crate>Mir/), a module per body --link brought in
      (RustLibrary/B<hex>), <Fixture>Identity and, where the dumps have a
      structure, <Fixture>Unit; in <fixture-dir> (whose name is the
      fixture's) fixture.json, bodies.json, census.toml, vectors.json,
      cases.json, library.json and the dumps' tests.json and structure.json
      (its modules filled in). <library-dir> is a rust-src `library`
      directory: <library-dir>/<crate>/src holds the crate's source (and
      core, alloc, std beside it for a crate that is not core's).
  uorx-mir embed <crate> <library-dir> <dumps-dir> <out-dir> --uorust [--only <module>]... [--link <crate>=<dumps>]...
      Write what UORust's `uorust embed` writes, byte for byte, in <out-dir>:
      every body module (<Crate>Mir/), census.toml and bodies.json, with
      vectors.json and the dumps' tests.json and structure.json.";

/// The stack the embedding runs on: rustc's own (rustc_interface's
/// `DEFAULT_STACK_SIZE`, the stack rustc compiles on). syn parses the
/// library's sources by recursive descent, a frame chain per level of an
/// expression's nesting, so the sources rustc reads on that stack are read
/// on the same one here, whatever stack the platform gives a main thread.
const STACK_BYTES: usize = 8 << 20;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let run = std::thread::Builder::new()
        .stack_size(STACK_BYTES)
        .spawn(move || run(&args))
        .expect("the embedding's thread")
        .join();
    match run {
        Ok(Ok(())) => ExitCode::SUCCESS,
        Ok(Err(e)) => {
            eprintln!("uorx-mir: {e}");
            ExitCode::FAILURE
        }
        Err(_) => ExitCode::FAILURE,
    }
}

fn run(args: &[String]) -> Result<(), String> {
    match args.first().map(String::as_str) {
        Some("toolchain") if args.len() == 1 => {
            println!("{}", uorx_mir::dump::TOOLCHAIN);
            Ok(())
        }
        Some("dump") => {
            let (tests, rest) = match &args[1..] {
                [flag, rest @ ..] if flag == "--tests" => (true, rest),
                rest => (false, rest),
            };
            let [package, out] = rest else {
                return Err(USAGE.into());
            };
            let out = PathBuf::from(out);
            let work = std::env::temp_dir().join(format!("uorx-mir-dump-{}", std::process::id()));
            let result = uorx_mir::dump::dump_with(&PathBuf::from(package), &work, &out, tests);
            let _ = std::fs::remove_dir_all(&work);
            result.map_err(|e| e.to_string())?;
            eprintln!("dump: shards in {}", out.display());
            Ok(())
        }
        Some("embed") => {
            let [krate, library, dumps, out, rest @ ..] = &args[1..] else {
                return Err(USAGE.into());
            };
            let (library, dumps, out) = (PathBuf::from(library), PathBuf::from(dumps), PathBuf::from(out));
            let mut only = Vec::new();
            let mut link = Vec::new();
            let mut src: Option<PathBuf> = None;
            let mut uorust = false;
            let mut rest = rest.iter();
            while let Some(flag) = rest.next() {
                if flag == "--uorust" {
                    uorust = true;
                    continue;
                }
                let value = rest.next().ok_or(USAGE)?;
                match flag.as_str() {
                    "--only" => only.push(value.clone()),
                    "--src" => src = Some(PathBuf::from(value)),
                    "--link" => {
                        let (k, d) = value
                            .split_once('=')
                            .ok_or_else(|| format!("--link {value}: not <crate>=<dumps>"))?;
                        link.push((k.to_string(), PathBuf::from(d)));
                    }
                    _ => return Err(USAGE.into()),
                }
            }
            let link: Vec<(&str, &std::path::Path)> =
                link.iter().map(|(k, d)| (k.as_str(), d.as_path())).collect();
            let embedding = uorx_mir::embed::embedding(krate, &[], &library, &dumps, &only, &link)
                .map_err(|e| e.to_string())?;
            match (uorust, src) {
                (true, None) => {
                    let mut files = embedding.uorust_files().map_err(|e| e.to_string())?;
                    files.extend(uorx_mir::fixture::uorust_extras(&embedding, &dumps).map_err(|e| e.to_string())?);
                    uorx_mir::embed::write_dir(&out, &files).map_err(|e| e.to_string())?;
                    println!(
                        "embed: {} bodies embedded, {} of them evaluable; in {}",
                        embedding.census.bodies,
                        embedding.census.evaluable,
                        out.display()
                    );
                }
                (false, Some(src)) => {
                    let w = uorx_mir::fixture::write(&embedding, &dumps, &src, &out).map_err(|e| e.to_string())?;
                    println!(
                        "embed: {} bodies embedded, {} of them evaluable; {} cases, {} library bodies{}; modules in {}, JSON in {}",
                        embedding.census.bodies,
                        embedding.census.evaluable,
                        w.cases,
                        w.library,
                        if w.unit { ", a unit" } else { "" },
                        src.display(),
                        out.display()
                    );
                }
                _ => return Err(USAGE.into()),
            }
            Ok(())
        }
        _ => Err(USAGE.into()),
    }
}
