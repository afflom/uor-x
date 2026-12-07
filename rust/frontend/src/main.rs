//! `uorx-mir`: dump a Cargo package's MIR, and embed MIR dumps as LexLean.

use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "usage:
  uorx-mir dump [--tests] <cargo-package> <out-dir>
      Dump the package's library MIR with rustc +1.97.1 into <out-dir>: one
      directory per module, beside target.toml (the embedding's input).
      With --tests the library is built as its test target: its #[test]
      functions are dumped too, and listed in <out-dir>/tests.json.
  uorx-mir embed <crate> <library-dir> <dumps-dir> <out-dir> [--only <module>]... [--link <crate>=<dumps>]...
      Embed every body of <dumps-dir> as LexLean modules in <out-dir>, with
      bodies.json, census.toml and vectors.json (and the dumps' tests.json, and
      structure.json with its modules filled in). <library-dir> is a rust-src
      `library` directory: <library-dir>/<crate>/src holds the crate's source
      (and core, alloc, std beside it for a crate that is not core's).";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // The embedding recurses on the depth of the terms it writes, as
    // UORust's projection does: it runs on a thread with a stack of its own.
    let run = std::thread::Builder::new()
        .stack_size(1 << 26)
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
            if args.len() < 5 {
                return Err(USAGE.into());
            }
            let (krate, library, dumps, out) = (
                &args[1],
                PathBuf::from(&args[2]),
                PathBuf::from(&args[3]),
                PathBuf::from(&args[4]),
            );
            let mut only = Vec::new();
            let mut link = Vec::new();
            let mut rest = args[5..].iter();
            while let Some(flag) = rest.next() {
                let value = rest.next().ok_or(USAGE)?;
                match flag.as_str() {
                    "--only" => only.push(value.clone()),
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
            let embedding =
                uorx_mir::embed::embed_with(krate, &[], &library, &dumps, &out, &only, &link)
                    .map_err(|e| e.to_string())?;
            let mut vectors = uorx_mir::vectors::vectors(&embedding.bodies, embedding.width);
            vectors.program = embedding.program;
            let json = serde_json::to_string_pretty(&vectors).map_err(|e| e.to_string())?;
            // A test-profile dump's tests travel with the embedding.
            let tests = dumps.join("tests.json");
            if tests.exists() {
                std::fs::copy(&tests, out.join("tests.json"))
                    .map_err(|e| format!("{}: {e}", tests.display()))?;
            }
            // The dump's structure, with a module per dumps directory listing
            // the bodies embedded from it (package 0, target 0: the library).
            let structure = dumps.join("structure.json");
            if structure.exists() {
                let text = std::fs::read_to_string(&structure)
                    .map_err(|e| format!("{}: {e}", structure.display()))?;
                let mut s: uorx_mir::structure::Structure =
                    serde_json::from_str(&text).map_err(|e| format!("{}: {e}", structure.display()))?;
                let mut modules: std::collections::BTreeMap<String, Vec<String>> = Default::default();
                for b in &embedding.bodies {
                    modules.entry(b.module.clone()).or_default().push(b.path.clone());
                }
                s.modules = modules
                    .into_iter()
                    .map(|(path, bodies)| uorx_mir::structure::Module { path, package: 0, target: 0, bodies })
                    .collect();
                let json = serde_json::to_string_pretty(&s).map_err(|e| e.to_string())?;
                std::fs::write(out.join("structure.json"), format!("{json}\n")).map_err(|e| e.to_string())?;
            }
            let file = out.join("vectors.json");
            std::fs::write(&file, format!("{json}\n")).map_err(|e| format!("{}: {e}", file.display()))?;
            println!(
                "embed: {} bodies embedded, {} of them evaluable; {} with vectors; in {}",
                embedding.census.bodies,
                embedding.census.evaluable,
                vectors.bodies.len(),
                out.display()
            );
            Ok(())
        }
        _ => Err(USAGE.into()),
    }
}
