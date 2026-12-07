#!/usr/bin/env python3
"""axioms.py PACKAGE DIAGNOSTICS.json: set each declaration's axiom policy (in authoring/*.lex.src)
to the set Lean observed, from `lexlean --diagnostic-format json verify` LLV7005 diagnostics."""
import json, sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import lexscan  # noqa: E402
pkg, diag = pathlib.Path(sys.argv[1]), json.load(open(sys.argv[2]))
fixes = 0
PACKAGES = {"UorXCore": "core", "UorXRust": "rust", "UorXFacets": "facets", "UorXApp": "app"}
for d in diag.get("diagnostics", []):
    if d["code"] != "LLV7005":
        continue
    # "`<Prefix>.<Module>.<name>` violates ... observed [<axiom>, ...]"
    message = d["message"]
    full = lexscan.first_quoted(message, "`")
    observed = lexscan.listed(message, "observed [")
    if not full or observed is None or "violates" not in message:
        continue
    qualified, name = full.rsplit(".", 1)
    prefix, module = qualified.split(".", 1)
    pkg = pkg.parent / PACKAGES.get(prefix, pkg.name)
    rel = pathlib.Path(*module.split("."))
    src = pkg / "authoring" / rel.with_name(rel.name + ".lex.src")
    if not src.exists():
        src = pkg / "src" / rel.with_name(rel.name + ".lex.tex")
    t = src.read_text()
    i = t.index(f"  name: {name},\n")
    j = t.index("\n}", i)
    block = t[i:j]
    block = lexscan.without_field(block, "axioms")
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
