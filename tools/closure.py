#!/usr/bin/env python3
"""Assemble a uor-x root's project: the closure of App.Holo as one LexLean project.

    python3 tools/closure.py OUT_DIR [core|rust|javascript|all]
    python3 tools/closure.py OUT_DIR member:MEMBER[:SCOPE.toml]   (a member's proof scope, theorems kept)

LexLean (as prism-code runs it) takes one project's semantic snapshot, and app/host/roots.mjs turns that
snapshot into κ objects and a κ-root. The workspace keeps its five members (core, rust, js, facets, app)
for ownership; this writes the modules App.Holo reaches through \\importmodule, and only those, into
OUT_DIR/app/src, then the Lake files, lexlean.toml and prism.toml under prism-code's own toolchain and
[limits], and seeds lexlean.lock with the lock prism-code's template ships (all from tools/holo-template/),
which `prism-code lock` then writes again for this project.

Each member names another member's module with its package prefix (UorXCore.Syntax) and its own
modules without one (Syntax). Module names do not collide across members, so in the one project every
module keeps its own name and the prefixes are dropped, outside string literals. The project's prefix
is UorXApp, so a root that app names in a string (UorXApp.App.Holo.dispatch) means the same thing here.

Theorem blocks are left out: each member is verified by LexLean with its theorems (tools/lx.sh MEMBER
verify), so a theorem is proved once, beside the definitions it is about. Only what App.Holo reaches is
written, at the level of declarations, starting from every declaration of App.Holo; names are matched
without their module, which keeps a little more than needed and never less.

App.Language is the one module that names the languages, and app keeps a variant of it per language
(App.Language.Core, .Rust, .JavaScript; App.Language itself is `all`), linked in here as App.Language.
So each language's root reaches only its own language's objects; every object the roots share is
stored once. The root is named uor-x-<language> (uor-x for `all`).
Run tools/lexsrc.py for facets and app first, so their src/ is current.
"""
import pathlib, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from limits import derived
import lexscan

WS = pathlib.Path(__file__).resolve().parent.parent
PACKAGES = {"UorXCore": "core", "UorXRust": "rust", "UorXJs": "js", "UorXFacets": "facets", "UorXApp": "app"}
TEMPLATE = WS / "tools" / "holo-template"
TOOLCHAIN = (TEMPLATE / "lean-toolchain").read_text().strip()
ROOT = ("app", "App.Holo")


VARIANTS = {"core": "Core", "rust": "Rust", "javascript": "JavaScript", "all": None}
LANGUAGE = "App.Language"
variant = None


def path_of(member, module):
    if member == "app" and module == LANGUAGE and variant:
        module = f"{LANGUAGE}.{variant}"
    return WS / member / "src" / (module.replace(".", "/") + ".lex.tex")


def read(member, module):
    text = path_of(member, module).read_text()
    if member == "app" and module == LANGUAGE and variant:
        text = text.replace("\\begin{lexlean}{%s.%s}" % (LANGUAGE, variant), "\\begin{lexlean}{%s}" % LANGUAGE)
    return text


def resolve(member, name):
    for prefix, other in PACKAGES.items():
        if name.startswith(prefix + "."):
            return other, name[len(prefix) + 1:]
    return member, name


def unprefixed(text):
    """`text` with each member's package prefix dropped from the words of its code (strings kept)."""
    out, at = [], 0
    for start, word in lexscan.words(text):
        for prefix in PACKAGES:
            if word.startswith(prefix + "."):
                out.append(text[at:start])
                at = start + len(prefix) + 1
                break
    out.append(text[at:])
    return "".join(out)


blocks = lexscan.declarations


def references(block):
    """The (qualifier or None, name) pairs a declaration's text names, strings left out."""
    out = set()
    for _, word in lexscan.words(block):
        if "::" in word:
            qualifier, name = word.rsplit("::", 1)
            out.add((qualifier, name.split(".")[0]))
        else:
            out.add((None, word.split(".")[0]))
            if "." in word:
                out.add((word.rsplit(".", 1)[0], word.rsplit(".", 1)[1]))
    return out


def prune(texts):
    """Keep the declarations App.Holo's declarations reach, resolved as LexLean resolves a name: a
    qualified name in the module it names, a bare one in its own module, else in the first module its
    imports reach that declares it. texts: module -> text, in closure order."""
    parsed = {m: blocks(t) for m, t in texts.items()}
    declared = {m: {n for k, n, _ in bs if k != "theorem"} for m, (_, bs, _) in parsed.items()}
    imports = {m: lexscan.imports(t) for m, t in texts.items()}
    reach = {}
    def reached(m):
        if m not in reach:
            order, todo = [], list(imports[m])
            while todo:
                x = todo.pop(0)
                if x not in order:
                    order.append(x)
                    todo += imports[x]
            reach[m] = order
        return reach[m]
    def resolve(m, qualifier, name):
        if qualifier is None:
            for x in [m] + reached(m):
                if name in declared[x]:
                    return x
            return None
        for x in [m] + reached(m):
            if (x == qualifier or x.endswith("." + qualifier)) and name in declared[x]:
                return x
        return None
    groups = {}
    for m, (_, bs, _) in parsed.items():
        for k, n, b in bs:
            g = lexscan.after(b, "mutual: ")
            if g:
                groups.setdefault((m, g), []).append(n)
    body = {(m, n): b for m, (_, bs, _) in parsed.items() for k, n, b in bs if k != "theorem"}
    kept, todo = set(), [(ROOT[1], n) for n in declared[ROOT[1]]]
    while todo:
        m, n = todo.pop()
        if (m, n) in kept:
            continue
        kept.add((m, n))
        b = body[(m, n)]
        g = lexscan.after(b, "mutual: ")
        if g:
            todo += [(m, x) for x in groups[(m, g)]]
        for qualifier, name in references(b):
            x = resolve(m, qualifier, name)
            if x is not None:
                todo.append((x, name))
    out = {}
    for m, (head, bs, tail) in parsed.items():
        out[m] = head + "".join(b for k, n, b in bs if (m, n) in kept) + tail
    return out, len(kept), len(body)


def closure(roots):
    seen, order, todo = {}, [], list(roots)
    while todo:
        member, module = todo.pop()
        if module in seen:
            if seen[module] != member:
                raise SystemExit(f"module {module} is in both {seen[module]} and {member}")
            continue
        seen[module] = member
        order.append((member, module))
        text = read(member, module)
        todo += [resolve(member, m) for m in lexscan.imports(text)]
    return order


def limits(name):
    """The [limits] table of prism-code's own template file `name`, verbatim."""
    text = (TEMPLATE / name).read_text()
    return text[text.index("[limits]"):].rstrip() + "\n"


def main(out, language="all"):
    global variant
    if language not in VARIANTS and not language.startswith("member:"):
        raise SystemExit(f"no holo for {language}: one of {', '.join(VARIANTS)}")
    variant = VARIANTS.get(language)
    name = "uor-x" if language == "all" else "uor-x-" + "-".join("".join(c if c.isascii() and c.isalnum() else " " for c in language.lower()).split())
    out = pathlib.Path(out)
    app = out / "app"
    if language.startswith("member:"):
        # A member's proof scope: every module its lexlean.toml names (or the scope file given after a second
        # colon), with every module they import, theorems kept. prism-code checks it and proves its theorems
        # with Lean's kernel, the one toolchain (tools/prove.sh).
        member, _, scope = language[len("member:"):].partition(":")
        variant = None
        toml = (WS / member / (scope or "lexlean.toml")).read_text()
        line = toml[toml.index("entrypoints"):].split("\n", 1)[0]
        entries = [q[len('"src/'):-len('.lex.tex"')] for q in lexscan.strings(line) if q.startswith('"src/') and q.endswith('.lex.tex"')]
        modules = closure([(member, e.replace("/", ".")) for e in entries])
        texts = {module: unprefixed(read(m, module)) for m, module in modules}
        kept = total = sum(len(blocks(t)[1]) for t in texts.values())
    else:
        modules = closure([ROOT])
        texts, kept, total = prune({module: unprefixed(read(member, module)) for member, module in modules})
        texts[ROOT[1]] = texts[ROOT[1]].replace('name := "uor-x"', f'name := "{name}"').replace('cargoName := "uor-x"', f'cargoName := "{name}"')
    for member, module in modules:
        target = app / "src" / (module.replace(".", "/") + ".lex.tex")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(texts[module])
    entries = sorted("src/" + m.replace(".", "/") + ".lex.tex" for _, m in modules)
    (app / "lexlean.toml").write_text("\n".join([
        'spec = "lexlean/project/1"', 'name = "uor-x"', 'language = "1.2"', 'module_prefix = "UorXApp"',
        'source_roots = ["src"]', "entrypoints = [" + ", ".join(f'"{e}"' for e in entries) + "]",
        'build_root = ".lexlean"', 'lockfile = "lexlean.lock"', 'lean_workspace = "."', f'lean_toolchain = "{TOOLCHAIN}"',
        "", "[[lexicon_source]]", 'package = "lexlean.std.nat"', 'kind = "builtin"', "",
        derived([app / "src"]) if language.startswith("member:") else limits("lexlean.toml")]))
    (app / "lean-toolchain").write_text(TOOLCHAIN)
    (app / "lexlean.lock").write_bytes((TEMPLATE / "template.lexlean.lock").read_bytes())
    (app / "lakefile.toml").write_text('name = "UorXApp"\nversion = "0.1.0"\ndefaultTargets = ["UorXApp"]\n\n[[lean_lib]]\nname = "UorXApp"\n')
    (app / "lake-manifest.json").write_text('{"version":"1.2.0","packagesDir":".lake/packages","packages":[],"name":"UorXApp","lakeDir":".lake","fixedToolchain":false}')
    (app / "prismpm.toml").write_text('spec = "prismpm/project/1"\nproject = "UorXApp"\nlexlean_project = "lexlean.toml"\nbuild_root = ".prism"\n\n' + limits("prismpm.toml"))
    (out / "prism.toml").write_text(f'[application]\nname = "{name}"\nversion = "0.1.0"\ndescription = "Converts a program unit into its facets: behaviour, coverage, SPDX, effects, vectors and a BagIt bag."\n\n[model]\nsource = "app"\nwatch = ["app"]\n\n[capabilities]\n')
    by = {}
    for member, _ in modules:
        by[member] = by.get(member, 0) + 1
    print(f"{out}: {len(modules)} modules (" + ", ".join(f"{m} {n}" for m, n in sorted(by.items())) + f"), {kept} of {total} declarations")


if __name__ == "__main__":
    main(*sys.argv[1:])
