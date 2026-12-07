#!/usr/bin/env python3
"""Write a uor-x proof scope's LexLean project file from the project LexLean itself starts.

    python3 tools/project.py MEMBER PREFIX NAME [PACKAGE=PATH ...]

writes MEMBER/lexlean.toml with every MEMBER/src/**/*.lex.tex as an entrypoint (run from the workspace root).
`write()` is the same for a scope of chosen entrypoints (rust's model, laws and fixtures scopes).

Nothing in the file is a number or a version of ours. `lexlean init` (the LexLean tools/lexlean.sh gives)
makes a project, and its file supplies the schema, the Lean toolchain and the names of the [limits] LexLean
requires. Each limit is set to the widest value LexLean reads one as (an i64), so LexLean bounds no uor-x
model by a size of ours: every model is bounded by its own fuel. The language is 1.2, the language of
source packages, which every scope but core's uses.
"""
import pathlib, subprocess, sys, tempfile, tomllib

TOOLS = pathlib.Path(__file__).resolve().parent
LANGUAGE = "1.2"
WIDEST = 2 ** 63 - 1  # LexLean reads each [limits] value as an i64


def template():
    """LexLean's own new project file, parsed: spec, Lean toolchain and the [limits] it requires."""
    lexlean = subprocess.run(["sh", str(TOOLS / "lexlean.sh")], check=True, capture_output=True, text=True).stdout.strip()
    with tempfile.TemporaryDirectory() as scratch:
        made = pathlib.Path(scratch) / "project"
        subprocess.run([lexlean, "init", "--name", "template", "--module-prefix", "Template", str(made)], check=True, capture_output=True)
        return tomllib.loads((made / "lexlean.toml").read_text())


def quoted(value):
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def write(path, name, prefix, entries, packages=(), build_root=".lexlean", lockfile="lexlean.lock"):
    """Write the scope `path` in LexLean's canonical serialization. packages: (package, workspace path) pairs."""
    made = template()
    lines = [
        f"spec = {quoted(made['spec'])}", f"name = {quoted(name)}", f"language = {quoted(LANGUAGE)}",
        f"module_prefix = {quoted(prefix)}", 'source_roots = ["src"]',
        "entrypoints = [" + ", ".join(quoted(e) for e in sorted(entries)) + "]",
        f"build_root = {quoted(build_root)}", f"lockfile = {quoted(lockfile)}", 'lean_workspace = "."',
        f"lean_toolchain = {quoted(made['lean_toolchain'])}",
    ]
    for source in made["lexicon_source"]:
        lines += ["", "[[lexicon_source]]"] + [f"{k} = {quoted(v)}" for k, v in source.items()]
    for package, at in sorted(packages):
        lines += ["", "[[source_package]]", f"package = {quoted(package)}", 'version = "0.1.0"', 'kind = "path"', f"path = {quoted(at)}"]
    lines += ["", "[limits]"] + [f"{key} = {WIDEST}" for key in made["limits"]]
    pathlib.Path(path).write_text("\n".join(lines) + "\n")
    root = pathlib.Path(path).parent
    (root / "lean-toolchain").write_text(made["lean_toolchain"] + "\n")
    # The Lake workspace LexLean builds in (lean_workspace = "."): one library, named by the module prefix.
    (root / "lakefile.toml").write_text(
        f'name = {quoted(prefix)}\nversion = "0.1.0"\ndefaultTargets = [{quoted(prefix)}]\n\n[[lean_lib]]\nname = {quoted(prefix)}\n')


def main(member, prefix, name, *packages):
    root = pathlib.Path(member)
    entries = [str(p.relative_to(root)) for p in (root / "src").rglob("*.lex.tex")]
    write(root / "lexlean.toml", name, prefix, entries, [tuple(p.split("=", 1)) for p in packages])


if __name__ == "__main__":
    main(*sys.argv[1:])
