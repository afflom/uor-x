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
import pathlib, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import lexscan  # noqa: E402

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
    """`text` with each `b"..."` literal (a `b` that ends no word, then a string) written as `0x` hex."""
    out, at, i = [], 0, 0
    while i < len(text):
        if text[i] == '"':
            end = lexscan.string_end(text, i)
            if i > 0 and text[i - 1] == "b" and (i == 1 or text[i - 2] not in lexscan.IDENT and text[i - 2] != '"'):
                out.append(text[at:i - 1] + "0x" + decode(text[i + 1:end - 1]).hex())
                at = end
            i = end
        else:
            i += 1
    out.append(text[at:])
    return "".join(out)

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
