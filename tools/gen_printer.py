#!/usr/bin/env python3
"""Generate facets/authoring/Facets/Print.lex.src from core/src/Syntax.lex.tex.

For every inductive and structure of UorXCore.Syntax (except those holding a
function type), it writes `print<T> : T -> Bytes`, which writes a value as the
LexLean term that denotes it, so the behaviour facet can write a program back
as LexLean source. Self-nested types (Value holds (List Value)) get a mutual
group. Re-run whenever core's Syntax changes:

    python3 tools/gen_printer.py && python3 tools/lexsrc.py facets
"""
import re, pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = (ROOT / "core/src/Syntax.lex.tex").read_text()
MOD = "UorXCore.Syntax"
T = "Facets.Text"

def split_top(s):
    out, depth, cur = [], 0, ""
    for ch in s:
        if ch in "([{": depth += 1
        if ch in ")]}": depth -= 1
        if ch == "," and depth == 0:
            out.append(cur.strip()); cur = ""
        else:
            cur += ch
    if cur.strip(): out.append(cur.strip())
    return out

decls = []  # (kind, name, items)
for m in re.finditer(r"(inductive|structure)\{\s*name: (\w+),.*?(constructors|fields): \[(.*?)\]\s*\n\}", SRC, re.S):
    kind, name, body = m.group(1), m.group(2), m.group(4)
    items = []
    for it in re.finditer(r"\{name: (\w+), (fields|type): (\[.*?\]|[^}]+?)\}(?=,|\s*$|\n)", body, re.S):
        if kind == "inductive":
            items.append((it.group(1), split_top(it.group(3).strip()[1:-1])))
        else:
            items.append((it.group(1), it.group(3).strip()))
    decls.append((kind, name, items))

names = {n for _, n, _ in decls}

def has_fn(t): return "Fn" in t
skip = {n for k, n, its in decls if any(has_fn(f if k == "structure" else " ".join(f)) for _, f in its)}
changed = True
while changed:
    changed = False
    for k, n, its in decls:
        if n in skip: continue
        types = [f for _, f in its] if k == "structure" else [x for _, fs in its for x in fs]
        if any(re.search(r"\b%s\b" % s, t) for t in types for s in skip):
            skip.add(n); changed = True

def tyname(t):
    t = t.strip()
    m = re.fullmatch(r"\((List|Option) (.+)\)", t)
    if m: return f"({m.group(1)} {tyname(m.group(2))})"
    m = re.fullmatch(r"\((.+) \* (.+)\)", t)
    if m: return f"({tyname(m.group(1))} * {tyname(m.group(2))})"
    return f"{MOD}::{t}" if t in names else t

def fname(t):
    t = t.strip()
    m = re.fullmatch(r"\((List|Option) (.+)\)", t)
    if m: return f"print{m.group(1)}{fname(m.group(2))[5:]}"
    return f"print{t}"

needed_lists = {}  # printer name -> (kind, elem type)
def printer_call(t, x):
    t = t.strip()
    if t == "Nat": return f"({T}::decimal {x})"
    if t == "Bool": return f'(if {x} then b"true" else b"false")'
    if t == "String": return f"(lexString (prim utf8_encode {x} : Bytes))"
    m = re.fullmatch(r"\((List|Option) (.+)\)", t)
    if m:
        needed_lists[fname(t)] = (m.group(1), m.group(2).strip())
        return f"({fname(t)} {x})"
    if t in names: return f"({fname(t)} {x})"
    raise SystemExit(f"no printer for {t}")

def wrap_args(parts):
    out = "(" + parts[0] + ")" if len(parts) == 1 else None
    return parts

def join(parts):
    """A term that concatenates the Bytes terms `parts`."""
    acc = parts[-1]
    for p in reversed(parts[:-1]):
        acc = f"({T}::cat {p} {acc})"
    return acc

defs = {}
order = []

def emit(name, params, body, rec=None, mutual=None):
    s = f"definition{{\n  name: {name},\n  parameters: [{params}],\n  result: Bytes,\n  body: {body}"
    if mutual: s += f",\n  mutual: {mutual}"
    if rec: s += f",\n  recursive_argument: {rec}"
    s += "\n}\n"
    defs[name] = s

def type_printer(kind, name, items, mutual=None):
    if kind == "inductive":
        arms = []
        for c, fields in items:
            binders = [f"a{i}" for i in range(len(fields))]
            head = f'b"(ctor {MOD}::{name}.{c}'
            if not fields:
                arms.append(f"    | {MOD}::{name}.{c} => {head})\"")
            else:
                parts = [head + ' "'] if False else [f'b"(ctor {MOD}::{name}.{c}"']
                for i, ft in enumerate(fields):
                    parts.append('b" "'); parts.append(printer_call(ft, binders[i]))
                parts.append('b")"')
                arms.append(f"    | {MOD}::{name}.{c} {' '.join(binders)} => {join(parts)}")
        body = "(match value\n" + "\n".join(arms) + ")"
        emit(f"print{name}", f"value : {MOD}::{name}", body, rec="value" if mutual else None, mutual=mutual)
    else:
        parts = [f'b"(record {MOD}::{name} {{"']
        for i, (f, ft) in enumerate(items):
            parts.append(f'b"{", " if i else ""}{f} := "')
            parts.append(printer_call(ft, f"(project value {f})"))
        parts.append('b"})"')
        emit(f"print{name}", f"value : {MOD}::{name}", join(parts), rec="value" if mutual else None, mutual=mutual)

def list_printer(pname, kind, elem, mutual=None):
    ety = tyname(elem)
    if kind == "List":
        body = (f"(match items\n    | List.nil => b\"(nil {ety})\"\n"
                f"    | List.cons head tail => {join(['b\"(cons \"', printer_call(elem, 'head'), 'b\" \"', f'({pname} tail)', 'b\")\"'])})")
        emit(pname, f"items : (List {ety})", body, rec="items", mutual=mutual)
    else:
        body = (f"(match items\n    | Option.none => b\"(ctor Option.none [{ety}])\"\n"
                f"    | Option.some inner => {join([f'b\"(ctor Option.some [{ety}] \"', printer_call(elem, 'inner'), 'b\")\"'])})")
        emit(pname, f"items : (Option {ety})", body, rec="items" if mutual else None, mutual=mutual)

# Order: a declaration after everything it mentions; a self-nested type with its list printer in one group.
for kind, name, items in decls:
    if name in skip: continue
    types = [f for _, f in items] if kind == "structure" else [x for _, fs in items for x in fs]
    self_nested = any(re.search(r"\b%s\b" % name, t) for t in types)
    before = set(needed_lists)
    if self_nested:
        group = f"Print{name}"
        type_printer(kind, name, items, mutual=group)
        for pn, (k, e) in list(needed_lists.items()):
            if e == name and pn not in defs:
                list_printer(pn, k, e, mutual=group)
        order.append(f"print{name}")
        order += [pn for pn, (k, e) in needed_lists.items() if e == name and pn not in order]
    else:
        type_printer(kind, name, items)
        order.append(f"print{name}")
    # list printers of earlier types this one needs, placed before it
    for pn, (k, e) in list(needed_lists.items()):
        if pn not in defs:
            list_printer(pn, k, e)
        if pn not in order:
            order.insert(order.index(f"print{name}"), pn)

# A list printer's element printer must come first; Nat/Bool/String lists need none.
def deps(n):
    return set(re.findall(r"\((print\w+) ", defs[n])) - {n}

final, placed = [], set()
pending = list(order)
while pending:
    progress = False
    for n in list(pending):
        mut = re.search(r"mutual: (\w+)", defs[n])
        group = [m for m in pending if mut and f"mutual: {mut.group(1)}" in defs[m]] if mut else [n]
        need = set().union(*(deps(g) for g in group)) - set(group)
        if need <= placed:
            for g in group:
                final.append(g); placed.add(g); pending.remove(g)
            progress = True
            break
    if not progress:
        raise SystemExit(f"cycle among {pending}")

header = f"""\\begin{{lexlean}}{{Facets.Print}}
\\useglossary{{lexlean.std.bool@1.2.0}}
\\useglossary{{lexlean.std.nat@1.2.0}}
\\importmodule{{UorXCore.Syntax}}
\\importmodule{{Facets.Text}}
\\title{{Natural number addition}}
\\begin{{semanticmodule}}
definition{{
  name: escapeFrom,
  parameters: [value : Bytes, offset : Nat, fuel : Nat, out : Bytes],
  result: Bytes,
  body: (match fuel
    | Nat.zero => out
    | Nat.succ more => (let byte : Nat := ({T}::byteAt value offset); (if (byte =? ({T}::noByte)) then out else (if (byte =? ({T}::code b"\\"")) then (escapeFrom value (offset + 1) more ({T}::cat out b"\\\\\\"")) else (if (byte =? ({T}::code b"\\\\")) then (escapeFrom value (offset + 1) more ({T}::cat out b"\\\\\\\\")) else (if ((byte <? ({T}::code b" ")) || ((byte =? ({T}::code b"\\x25")) || (byte =? ({T}::code b"\\x7f")))) then (escapeFrom value (offset + 1) more ({T}::cat out ({T}::cat b"\\\\u00" ({T}::cat ({T}::digitGlyph (prim quotient byte ({T}::hexBase) 0 : Nat)) ({T}::digitGlyph (prim remainder byte ({T}::hexBase) 0 : Nat)))))) else (if ((byte =? ({T}::code b"\\xc2")) && ((({T}::code b"\\x80") <=? ({T}::byteAt value (offset + 1))) && (({T}::byteAt value (offset + 1)) <=? ({T}::code b"\\x9f")))) then (escapeFrom value (offset + 2) more ({T}::cat out ({T}::cat b"\\\\u00" ({T}::cat ({T}::digitGlyph (prim quotient ({T}::byteAt value (offset + 1)) ({T}::hexBase) 0 : Nat)) ({T}::digitGlyph (prim remainder ({T}::byteAt value (offset + 1)) ({T}::hexBase) 0 : Nat)))))) else (escapeFrom value (offset + 1) more ({T}::cat out ({T}::byteOf byte)))))))))),
  recursive_argument: fuel
}}

definition{{
  name: lexString,
  parameters: [value : Bytes],
  result: Bytes,
  body: ({T}::cat b"\\"" ({T}::cat (escapeFrom value 0 (prim length value : Nat) 0x) b"\\""))
}}

"""
# A type that refers to itself directly (Cells in Cells) is plain recursion: `mutual` is only for a group.
for g in {m.group(1) for d in defs.values() for m in [re.search(r"mutual: (\w+)", d)] if m}:
    members = [n for n, d in defs.items() if f"mutual: {g}" in d]
    if len(members) == 1:
        defs[members[0]] = defs[members[0]].replace(f",\n  mutual: {g}", "")
out = header + "\n".join(defs[n] for n in final) + "\\end{semanticmodule}\n\\end{lexlean}\n"
(ROOT / "facets/authoring/Facets/Print.lex.src").write_text(out)
print("printers:", len(final), "skipped:", sorted(skip))
