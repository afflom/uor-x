#!/usr/bin/env python3
"""axioms.py PACKAGE DIAGNOSTICS.json: set each declaration's axiom policy (in authoring/*.lex.src)
to the set Lean observed, from `lexlean --diagnostic-format json verify` LLV7005 diagnostics."""
import json, re, sys, pathlib
pkg, diag = pathlib.Path(sys.argv[1]), json.load(open(sys.argv[2]))
fixes = 0
PACKAGES = {"UorXCore": "core", "UorXRust": "rust", "UorXFacets": "facets", "UorXApp": "app"}
for d in diag.get("diagnostics", []):
    if d["code"] != "LLV7005":
        continue
    m = re.search(r"`[\w.]*\.(\w+)` violates .* observed \[([^\]]*)\]", d["message"])
    if not m:
        continue
    name, observed = m.group(1), [a.strip() for a in m.group(2).split(",") if a.strip()]
    prefix, module = re.search(r"`([\w.]*)\.\w+` violates", d["message"]).group(1).split(".", 1)
    pkg = pkg.parent / PACKAGES.get(prefix, pkg.name)
    rel = pathlib.Path(*module.split("."))
    src = pkg / "authoring" / rel.with_name(rel.name + ".lex.src")
    if not src.exists():
        src = pkg / "src" / rel.with_name(rel.name + ".lex.tex")
    t = src.read_text()
    i = t.index(f"  name: {name},\n")
    j = t.index("\n}", i)
    block = t[i:j]
    block = re.sub(r",\n  axioms: \[[^\]]*\]", "", block)
    tail = ""
    if block.endswith(",\n  executable: true"):
        block, tail = block[: -len(",\n  executable: true")], ",\n  executable: true"
    if observed:
        block += ",\n  axioms: [" + ", ".join(sorted(observed)) + "]"
    block += tail
    t = t[:i] + block + t[j:]
    src.write_text(t)
    fixes += 1
print("fixed", fixes)
