#!/usr/bin/env python3
"""LexLean [limits] for core and rust, from their sources (tools/limits.py).

    withlimits.py TOML ROOT...         replace TOML's [limits] with the table
                                       the sources under ROOT... imply
    withlimits.py --raise TOML OUT...  when LexLean's output OUT... reports a
                                       limit exceeded, raise it in TOML to
                                       what LexLean observed (exit 0: run
                                       again), else exit 1

LexLean also counts its builtin lexicons, which the sources do not show, so a
derived limit can be short by those: --raise takes LexLean's own count."""
import pathlib, re, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from limits import EXCEEDED, derived  # noqa: E402


def write(toml, roots):
    path = pathlib.Path(toml)
    text = re.sub(r"(?ms)^\[limits\]\n.*?(?=^\[|\Z)", "", path.read_text()).rstrip("\n")
    path.write_text(text + "\n\n" + derived([pathlib.Path(r) for r in roots]))


def raise_exceeded(toml, outputs):
    texts = [pathlib.Path(o).read_text(errors="replace") for o in outputs if pathlib.Path(o).exists()]
    found = EXCEEDED.search("\n".join(texts))
    if not found:
        return False
    field, configured, observed = found.group(1), int(found.group(2)), found.group(3)
    wanted = max(int(observed) if observed else 2 * configured, configured + 1)
    path = pathlib.Path(toml)
    text, n = re.subn(rf"^{field} = \d+$", f"{field} = {wanted}", path.read_text(), flags=re.M)
    if n:
        path.write_text(text)
        print(f"limits: {field} {configured} -> {wanted}", file=sys.stderr)
    return bool(n)


if __name__ == "__main__":
    if sys.argv[1] == "--raise":
        sys.exit(0 if raise_exceeded(sys.argv[2], sys.argv[3:]) else 1)
    write(sys.argv[1], sys.argv[2:])
