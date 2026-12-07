#!/usr/bin/env python3
"""Set every declaration's axiom policy at once from `#print axioms`, instead of one verify per fix.

    python3 tools/axioms-all.py BUILD_MEMBER_DIR OLEANS PACKAGE_DIR...

Compiles BUILD_MEMBER_DIR's newest build (tools/lean-compile.py), asks Lean for the axioms
of every declaration of each PACKAGE_DIR's modules, and rewrites the `axioms:` field of each
definition and theorem (authoring/*.lex.src, else src/*.lex.tex) to the observed set.
"""
import os, sys, subprocess, pathlib, tempfile
member, oleans, *packages = sys.argv[1:]
here = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(here))
import lexscan  # noqa: E402
ws = here.parent
PREFIX = {"core": "UorXCore", "rust": "UorXRust", "facets": "UorXFacets", "app": "UorXApp"}
subprocess.run([sys.executable, str(here / "lean-compile.py"), member, oleans], check=True)
files = {}
for pkg in packages:
    root = ws / pkg
    for f in sorted((root / "src").rglob("*.lex.tex")):
        rel = f.relative_to(root / "src")
        mod = str(rel)[: -len(".lex.tex")].replace("/", ".")
        src = root / "authoring" / str(rel).replace(".lex.tex", ".lex.src")
        files[f"{PREFIX[pkg]}.{mod}"] = src if src.exists() else f
decls = {}
for mod, path in files.items():
    if not (pathlib.Path(oleans) / "oleans" / (mod.replace(".", "/") + ".olean")).exists():
        continue
    text = path.read_text()
    names = [lexscan.after(text, "name: ", start) for start, kind in lexscan.declaration_starts(text) if kind in ("definition", "theorem")]
    decls[mod] = names
lines = [f"import {m}" for m in decls] + [""]
for mod, names in decls.items():
    for n in names:
        lines.append(f"#print axioms {mod}.{n}")
tmp = pathlib.Path(tempfile.mkdtemp()); (tmp / "Ax.lean").write_text("\n".join(lines))
from leantoolchain import lean_of  # noqa: E402
LEAN = lean_of(ws / member)
r = subprocess.run([LEAN, "--root=" + str(tmp), str(tmp / "Ax.lean")], cwd=tmp, capture_output=True, text=True,
                   env=dict(os.environ, LEAN_PATH=str(pathlib.Path(oleans) / "oleans")))
# Lean answers each `#print axioms` with "'<name>' depends on axioms: [<axiom>, ...]" (the list may wrap
# across lines) or "'<name>' does not depend on any axioms".
observed = {}
for record in ("\n" + r.stdout).split("\n'")[1:]:
    name, _, rest = record.partition("' ")
    if rest.startswith("depends on axioms: ["):
        observed[name.replace("«", "").replace("»", "")] = sorted(lexscan.listed(rest, "axioms: ["))
    elif rest.startswith("does not depend on any axioms"):
        observed[name.replace("«", "").replace("»", "")] = []
print("observed", len(observed), "of", sum(map(len, decls.values())))
if r.returncode and not observed: print(r.stdout, r.stderr); sys.exit(1)
changed = 0
for mod, names in decls.items():
    path = files[mod]; t = path.read_text(); orig = t
    for n in names:
        key = f"{mod}.{n}"
        if key not in observed: continue
        ax = observed[key]
        start, kind = next((s, k) for s, k in lexscan.declaration_starts(t) if lexscan.after(t, "name: ", s) == n)
        one_line = not t[start:].startswith(kind + "{\n")
        end = t.index("}\n" if not one_line else "}", start) if one_line else t.index("\n}", start)
        block = t[start:end]
        if one_line:
            block2 = lexscan.without_field(block, "axioms")
            block2 = block2.replace(", executable: true", (f", axioms: [{', '.join(ax)}]" if ax else "") + ", executable: true", 1) if ", executable: true" in block2 else block2 + (f", axioms: [{', '.join(ax)}]" if ax else "")
        else:
            block2 = lexscan.without_field(block, "axioms")
            field = f",\n  axioms: [{', '.join(ax)}]" if ax else ""
            for anchor in (",\n  executable: true",):
                if anchor in block2:
                    block2 = block2.replace(anchor, field + anchor, 1); break
            else:
                block2 = block2 + field
        t = t[:start] + block2 + t[end:]
    if t != orig:
        path.write_text(t); changed += 1
print("files changed", changed)
