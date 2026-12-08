#!/usr/bin/env python3
"""Write a uor-x proof scope's LexLean project file from the project LexLean itself starts.

    python3 tools/project.py MEMBER PREFIX NAME [PACKAGE=PATH ...]
    python3 tools/project.py --beside SCOPE.toml OUT.toml SOURCE_ROOT
    python3 tools/project.py --equations MEMBER
    python3 tools/project.py --equations-scope MEMBER
    python3 tools/project.py --scope MEMBER ROOT [PACKAGE=PATH ...]
    python3 tools/project.py --frame
    python3 tools/project.py --prefix SCOPE.toml

The first writes MEMBER/lexlean.toml with every MEMBER/src/**/*.lex.tex as an entrypoint (run from the workspace
root). `write()` is the same for a scope of chosen entrypoints (rust's model, laws and fixtures scopes). The second
writes OUT.toml, a scope of SCOPE.toml's project that reads SOURCE_ROOT too, with its own lock file and build root:
what app/host/model.mjs reads a module in, one scope per process, so no two readers share a file. The third writes
MEMBER/equations.lexlean.toml, the member's equation scope: every MEMBER/equations/**/*.lex.tex as an entrypoint, read
with the member's own src/ (a module there imports what it states facts about). LexLean checks the scope (types,
elaboration, linked IR) but nothing kernel-verifies it: its theorems are closed equations that the Verdant guest
evaluates (app/host/equations.mjs, tools/equations.sh), not Lean's kernel. The fourth prints that scope's file and
source root, or nothing for a member with no equation module. The fifth writes MEMBER/ROOT.lexlean.toml, a scope of
the member that reads MEMBER/ROOT beside its src/, with every MEMBER/ROOT/**/*.lex.tex as an entrypoint and the
source packages PACKAGE=PATH as well as the member's own: an application of the member that needs what its kernel scope
does not import (lanes' reference runner, lanes/reference). The sixth prints the module frame (tools/module.toml:
its title and glossaries) as JSON, for the JavaScript front end (js/frontend/frame.mjs). The seventh prints a project's
module prefix, which LexLean puts before the name of each of the project's own modules to make its Lean module
(app/host/model.mjs leanModuleOf).

Nothing in the file is a number or a version of ours. `lexlean init` (the LexLean tools/lexlean.sh gives)
makes a project, and its file supplies the schema, the Lean toolchain and the names of the [limits] LexLean
requires. LexLean requires every limit, positive (SPEC.md 10.2: no hidden defaults), so none can be left out;
each is set to the widest integer TOML holds, which is the widest LexLean can be given, so LexLean bounds no uor-x
model by a size of ours: every model is bounded by its own fuel. The language is 1.2, the language of
source packages, which every scope but core's uses.
"""
import functools, json, pathlib, subprocess, sys, tempfile, tomllib

TOOLS = pathlib.Path(__file__).resolve().parent
LANGUAGE = "1.2"
# TOML 1.0 (Integer): integers are 64-bit signed, so the widest is 2^63 - 1.
TOML_INTEGER_BITS = 64
WIDEST = 2 ** (TOML_INTEGER_BITS - 1) - 1
# The frame every uor-x module carries (tools/module.toml says why): its title, and its glossaries' lines.
# js/frontend/frame.mjs reads it from `project.py --frame`, which prints it as JSON.
FRAME = tomllib.loads((TOOLS / "module.toml").read_text())
TITLE = FRAME["title"]
GLOSSARIES = "".join("\\useglossary{%s}\n" % g for g in FRAME["glossaries"])

# A LexLean string literal of a text (LexLean SPEC.md, the surface lexer's quoted string: `"` and `\` escaped,
# `\uXXXX` four hexadecimal digits for one UTF-16 code unit, no raw control character). TeX's comment sign, the
# C0 and C1 controls (Unicode: C0 is U+0000..U+001F, C1 with DEL is U+007F..U+009F) and the line and paragraph
# separators (U+2028, U+2029, as ECMA-262's LineTerminator names them), which LexLean refuses raw, are written
# as `\u` escapes; every other scalar as itself. js/frontend/emit-lex.mjs (lexString) writes the same.
UNIT_MAX = 0xFFFF  # the largest UTF-16 code unit (Unicode 3.9, D77): a \u escape spells one
ESCAPE_DIGITS = len(f"{UNIT_MAX:x}")
ESCAPED = {"%", *map(chr, range(ord(" "))), *map(chr, range(ord("\x7f"), ord("\xa0"))), "\u2028", "\u2029"}


def string_literal(text):
    out = []
    for ch in text:
        if ch in ('"', "\\"):
            out.append("\\" + ch)
        elif ch in ESCAPED:
            out.append(f"\\u{ord(ch):0{ESCAPE_DIGITS}x}")
        else:
            out.append(ch)
    return '"' + "".join(out) + '"'


@functools.cache
def template():
    """LexLean's own new project, parsed: its project file (spec, Lean toolchain, the [limits] it requires, and the
    build root, lock file and source roots a project has unless it names others) and its Lake file (the version
    LexLean gives a new package)."""
    lexlean = subprocess.run(["sh", str(TOOLS / "lexlean.sh")], check=True, capture_output=True, text=True).stdout.strip()
    with tempfile.TemporaryDirectory() as scratch:
        made = pathlib.Path(scratch) / "project"
        subprocess.run([lexlean, "init", "--name", "template", "--module-prefix", "Template", str(made)], check=True, capture_output=True)
        return tomllib.loads((made / "lexlean.toml").read_text()), tomllib.loads((made / "lakefile.toml").read_text())


def quoted(value):
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def write(path, name, prefix, entries, packages=(), build_root=None, lockfile=None, source_roots=None, lake=True):
    """Write the scope `path` in LexLean's canonical serialization. packages: (package, workspace path) pairs.
    `build_root`, `lockfile` and `source_roots` default to those of the project `lexlean init` makes. Every package
    (a source package's `version`, the Lake package's) has the version `lexlean init` gives a new one.
    `lake`: also write the Lean toolchain and Lake workspace beside it (a scope of a project that has them does not)."""
    made, lakefile = template()
    build_root = build_root or made["build_root"]
    lockfile = lockfile or made["lockfile"]
    source_roots = source_roots or made["source_roots"]
    version = quoted(lakefile["version"])
    lines = [
        f"spec = {quoted(made['spec'])}", f"name = {quoted(name)}", f"language = {quoted(LANGUAGE)}",
        f"module_prefix = {quoted(prefix)}", "source_roots = [" + ", ".join(quoted(r) for r in sorted(source_roots)) + "]",
        "entrypoints = [" + ", ".join(quoted(e) for e in sorted(entries)) + "]",
        f"build_root = {quoted(build_root)}", f"lockfile = {quoted(lockfile)}", 'lean_workspace = "."',
        f"lean_toolchain = {quoted(made['lean_toolchain'])}",
    ]
    for source in made["lexicon_source"]:
        lines += ["", "[[lexicon_source]]"] + [f"{k} = {quoted(v)}" for k, v in source.items()]
    for package, at in sorted(packages):
        lines += ["", "[[source_package]]", f"package = {quoted(package)}", f"version = {version}", 'kind = "path"', f"path = {quoted(at)}"]
    lines += ["", "[limits]"] + [f"{key} = {WIDEST}" for key in made["limits"]]
    pathlib.Path(path).write_text("\n".join(lines) + "\n")
    if not lake:
        return
    root = pathlib.Path(path).parent
    (root / "lean-toolchain").write_text(made["lean_toolchain"] + "\n")
    # The Lake workspace LexLean builds in (lean_workspace = "."): one library, named by the module prefix.
    (root / "lakefile.toml").write_text(
        f'name = {quoted(prefix)}\nversion = {version}\ndefaultTargets = [{quoted(prefix)}]\n\n[[lean_lib]]\nname = {quoted(prefix)}\n')


def main(member, prefix, name, *packages):
    root = pathlib.Path(member)
    entries = [str(p.relative_to(root)) for source in template()[0]["source_roots"] for p in (root / source).rglob("*.lex.tex")]
    write(root / "lexlean.toml", name, prefix, entries, [tuple(p.split("=", 1)) for p in packages])


def beside(scope, out, source_root):
    """Write `out`: the scope `scope` with `source_root` read too, and a lock file and build root of its own."""
    config = tomllib.loads(pathlib.Path(scope).read_text())
    stem = pathlib.Path(out).name.removesuffix(".toml")
    write(out, config["name"], config["module_prefix"], config["entrypoints"],
          [(p["package"], p["path"]) for p in config.get("source_package", [])],
          build_root=f"{config['build_root']}-{stem}", lockfile=f"{stem}.lock",
          source_roots=[*config["source_roots"], source_root], lake=False)


# A member's equation scope: its source root, and the scope file and lock file named after it. tools/equations.sh and
# tools/verify.sh ask for them (--equations-scope), and pass them on to app/host/equations.mjs.
EQUATIONS = "equations"
EQUATION_SCOPE = f"{EQUATIONS}.lexlean.toml"


def equation_entries(root):
    return [str(p.relative_to(root)) for p in (root / EQUATIONS).rglob("*.lex.tex")]


def scope(member, source_root, *packages):
    """Write MEMBER/SOURCE_ROOT.lexlean.toml: the member's project, with SOURCE_ROOT read too and its modules as the
    entrypoints, the source packages `packages` (PACKAGE=PATH) beside the member's own, and a lock file and build root
    named after it."""
    root = pathlib.Path(member)
    config = tomllib.loads((root / "lexlean.toml").read_text())
    entries = [str(p.relative_to(root)) for p in (root / source_root).rglob("*.lex.tex")]
    if not entries:
        sys.exit(f"{member}/{source_root} holds no .lex.tex module")
    own = [(p["package"], p["path"]) for p in config.get("source_package", [])]
    write(root / f"{source_root}.lexlean.toml", f"{config['name']}-{source_root}", config["module_prefix"], entries,
          own + [tuple(p.split("=", 1)) for p in packages],
          build_root=f"{config['build_root']}-{source_root}", lockfile=f"{source_root}.lexlean.lock",
          source_roots=[*config["source_roots"], source_root], lake=False)


def equations(member):
    """Write MEMBER's equation scope: the member's project, with its equation modules as the entrypoints."""
    scope(member, EQUATIONS)


def equation_scope(member):
    """Print MEMBER's equation scope file and its source root, or nothing when MEMBER has no equation module."""
    if equation_entries(pathlib.Path(member)):
        print(EQUATION_SCOPE, EQUATIONS)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--frame"]:
        print(json.dumps(FRAME))
    elif sys.argv[1:2] == ["--prefix"]:
        print(tomllib.loads(pathlib.Path(sys.argv[2]).read_text())["module_prefix"])
    elif sys.argv[1:2] == ["--beside"]:
        beside(*sys.argv[2:])
    elif sys.argv[1:2] == ["--equations"]:
        equations(*sys.argv[2:])
    elif sys.argv[1:2] == ["--equations-scope"]:
        equation_scope(*sys.argv[2:])
    elif sys.argv[1:2] == ["--scope"]:
        scope(*sys.argv[2:])
    else:
        main(*sys.argv[1:])
