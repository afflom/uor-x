#!/usr/bin/env python3
"""Write a member's lexlean.toml, listing every src/**/*.lex.tex as an entrypoint.

    python3 tools/project.py facets UorXFacets uor-x-facets [package=path ...]

Paths are relative to the workspace root (the current directory). LEAN_TOOLCHAIN overrides the
Lean toolchain. The [limits] table comes from the sources themselves (tools/limits.py).
"""
import os
import pathlib, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from limits import derived  # noqa: E402


def main(member, prefix, name, *packages):
    root = pathlib.Path(member)
    entries = sorted(str(p.relative_to(root)) for p in (root / "src").rglob("*.lex.tex"))
    out = [
        'spec = "lexlean/project/1"',
        f'name = "{name}"',
        'language = "1.2"',
        f'module_prefix = "{prefix}"',
        'source_roots = ["src"]',
        "entrypoints = [" + ", ".join(f'"{e}"' for e in entries) + "]",
        'build_root = ".lexlean"',
        'lockfile = "lexlean.lock"',
        'lean_workspace = "."',
        f'lean_toolchain = "leanprover/lean4:{os.environ.get("LEAN_TOOLCHAIN", "v4.32.1")}"',
        "",
        "[[lexicon_source]]",
        'package = "lexlean.std.nat"',
        'kind = "builtin"',
    ]
    for spec in packages:
        pkg, path = spec.split("=")
        out += ["", "[[source_package]]", f'package = "{pkg}"', 'version = "0.1.0"', 'kind = "path"', f'path = "{path}"']
    roots = [root / "src"] + [pathlib.Path(spec.split("=")[1]) / "src" for spec in packages]
    out += ["", derived(roots)]
    (root / "lexlean.toml").write_text("\n".join(out))


if __name__ == "__main__":
    main(*sys.argv[1:])
