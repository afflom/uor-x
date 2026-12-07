#!/usr/bin/env python3
"""Authoring preprocessor for uor-x LexLean sources.

LexLean sources may not hold a raw percent sign, a tab, or TeX-active text in
literals, so byte constants are written as hex (`0x...`). This tool lets an
author write `b"text"` (with \\n, \\t, \\r, \\", \\\\ and \\xHH escapes) in a
`.lex.src` file and writes the `.lex.tex` with every such literal as hex.

    python3 tools/lexsrc.py <package-dir>

converts every `authoring/**/*.lex.src` under the package to the same path
under `src/` with the `.lex.tex` suffix. The `.lex.tex` files are generated:
edit the `.lex.src` files.
"""
import pathlib, re, sys

LIT = re.compile(r'(?<![\w"])b"((?:[^"\\]|\\.)*)"')
ESC = {"n": b"\n", "t": b"\t", "r": b"\r", '"': b'"', "\\": b"\\", "0": b"\0"}

def decode(body: str) -> bytes:
    out, i = bytearray(), 0
    while i < len(body):
        c = body[i]
        if c == "\\":
            n = body[i + 1]
            if n == "x":
                out += bytes([int(body[i + 2:i + 4], 16)]); i += 4; continue
            out += ESC[n]; i += 2; continue
        out += c.encode("utf-8"); i += 1
    return bytes(out)

def convert(text: str) -> str:
    return LIT.sub(lambda m: "0x" + decode(m.group(1)).hex(), text)

def main(pkg: str) -> None:
    root = pathlib.Path(pkg)
    for src in sorted((root / "authoring").rglob("*.lex.src")):
        rel = src.relative_to(root / "authoring").with_suffix("").with_suffix(".lex.tex")
        dst = root / "src" / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        out = convert(src.read_text("utf-8"))
        if not out.endswith("\n"):
            out += "\n"
        if not dst.exists() or dst.read_text("utf-8") != out:
            dst.write_text(out, "utf-8")
            print("wrote", dst)

if __name__ == "__main__":
    for p in sys.argv[1:] or ["."]:
        main(p)
