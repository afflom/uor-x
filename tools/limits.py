#!/usr/bin/env python3
"""LexLean's [limits] for a member, from its sources instead of chosen numbers.

`derived(roots)` gives each limit a bound the sources imply: a file's bytes for the largest file,
all bytes for the total, and the total again for every count LexLean makes of them (atoms, lattice
edges, parse states, IR nodes, diagnostics), since each is made from the bytes it reads; the largest
file's bytes for scope depth (a scope opens on a byte of its own) and the number of modules for import
depth. The child process limits are the widest LexLean's i64 fields hold: a child is bounded by its
own fuel, not by a clock or an output size of ours.

When LexLean still finds a limit exceeded (its builtin lexicons count too), `python3 tools/limits.py
MEMBER_DIR OUTPUT...` raises that limit in MEMBER_DIR/lexlean.toml: to the value LexLean observed when
it names one, else to twice the configured value. It exits 0 when it raised one (run again), else 1.
"""
import pathlib, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import lexscan  # noqa: E402

WIDEST = 2 ** 63 - 1  # LexLean reads limits as i64 (it refuses 2**64 - 1 as "too large to fit")
LETTERS = set("abcdefghijklmnopqrstuvwxyz_")


def exceeded(text):
    """The first limit LexLean reports exceeded in `text` ("<field> exceeded ... configured N[, observed M]"):
    (field, configured, observed or None), or None."""
    for line in text.split("\n"):
        at = line.find(" exceeded")
        while at >= 0:
            start = at
            while start > 0 and line[start - 1] in LETTERS:
                start -= 1
            field, rest = line[start:at], line[at:]
            configured = None
            if field.startswith(("max_", "child_")) and "configured " in rest:
                after_configured = rest[rest.index("configured ") + len("configured "):]
                digits = after_configured[:len(after_configured) - len(after_configured.lstrip("0123456789"))]
                if digits:
                    configured = int(digits)
                    tail = after_configured[len(digits):]
                    observed = None
                    if tail.startswith(", observed "):
                        o = tail[len(", observed "):]
                        o = o[:len(o) - len(o.lstrip("0123456789"))]
                        observed = int(o) if o else None
                    return field, configured, observed
            at = line.find(" exceeded", at + 1)
    return None


def derived(roots):
    files = [p for root in roots for p in pathlib.Path(root).rglob("*.lex.tex")]
    sizes = [p.stat().st_size for p in files]
    total, largest = sum(sizes), max(sizes)
    rows = {
        "max_file_bytes": largest, "max_total_source_bytes": total,
        "max_primitive_atoms": total, "max_token_lattice_edges": total, "max_parse_states": total,
        "max_ir_nodes": total, "max_scope_depth": largest, "max_import_depth": len(files),
        "max_diagnostics": total, "max_child_output_bytes": WIDEST, "child_timeout_ms": WIDEST,
    }
    return "[limits]\n" + "".join(f"{k} = {v}\n" for k, v in rows.items())


def raise_exceeded(member, texts):
    found = exceeded("\n".join(texts))
    if not found:
        return False
    field, configured, observed = found
    wanted = observed if observed else 2 * configured
    path = pathlib.Path(member) / "lexlean.toml"
    text, n = lexscan.setting(path.read_text(), field, max(wanted, configured + 1))
    if not n:
        return False
    path.write_text(text)
    print(f"limits: {field} {configured} -> {max(wanted, configured + 1)}", file=sys.stderr)
    return True


if __name__ == "__main__":
    member, *outputs = sys.argv[1:]
    texts = [pathlib.Path(o).read_text(errors="replace") for o in outputs if pathlib.Path(o).exists()]
    sys.exit(0 if raise_exceeded(member, texts) else 1)
