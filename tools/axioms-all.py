#!/usr/bin/env python3
"""Set every declaration's axiom policy at once from `#print axioms`, instead of one verify per fix.

    python3 tools/axioms-all.py BUILD_MEMBER_DIR OLEANS PACKAGE_DIR...

Compiles BUILD_MEMBER_DIR's newest build (tools/lean-compile.py), asks Lean for the axioms
of every declaration of each PACKAGE_DIR's modules, and rewrites the `axioms:` field of each
definition and theorem (authoring/*.lex.src, else src/*.lex.tex) to the observed set.
"""
import os, re, sys, subprocess, pathlib, tempfile
member, oleans, *packages = sys.argv[1:]
here = pathlib.Path(__file__).resolve().parent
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
    names = re.findall(r"^(?:definition|theorem)\{\n?\s*name: (\w+),", path.read_text(), re.M)
    decls[mod] = names
lines = [f"import {m}" for m in decls] + [""]
for mod, names in decls.items():
    for n in names:
        lines.append(f"#print axioms {mod}.{n}")
tmp = pathlib.Path(tempfile.mkdtemp()); (tmp / "Ax.lean").write_text("\n".join(lines))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from leantoolchain import lean_of  # noqa: E402
LEAN = lean_of(ws / member)
r = subprocess.run([LEAN, "--root=" + str(tmp), str(tmp / "Ax.lean")], cwd=tmp, capture_output=True, text=True,
                   env=dict(os.environ, LEAN_PATH=str(pathlib.Path(oleans) / "oleans")))
observed = {}
for m in re.finditer(r"'([\w.«»]+)' (?:depends on axioms: \[([^\]]*)\]|does not depend on any axioms)", r.stdout):
    observed[m.group(1).replace("«", "").replace("»", "")] = sorted(a.strip() for a in (m.group(2) or "").replace("\n", " ").split(",") if a.strip())
print("observed", len(observed), "of", sum(map(len, decls.values())))
if r.returncode and not observed: print(r.stdout, r.stderr); sys.exit(1)
changed = 0
for mod, names in decls.items():
    path = files[mod]; t = path.read_text(); orig = t
    for n in names:
        key = f"{mod}.{n}"
        if key not in observed: continue
        ax = observed[key]
        m = re.search(r"^(definition|theorem)\{\n?\s*name: " + n + r",", t, re.M)
        start = m.start()
        one_line = not t[start:].startswith(m.group(1) + "{\n")
        end = t.index("}\n" if not one_line else "}", start) if one_line else t.index("\n}", start)
        block = t[start:end]
        if one_line:
            block2 = re.sub(r", axioms: \[[^\]]*\]", "", block)
            block2 = block2.replace(", executable: true", (f", axioms: [{', '.join(ax)}]" if ax else "") + ", executable: true", 1) if ", executable: true" in block2 else block2 + (f", axioms: [{', '.join(ax)}]" if ax else "")
        else:
            block2 = re.sub(r",\n  axioms: \[[^\]]*\]", "", block)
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
