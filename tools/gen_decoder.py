#!/usr/bin/env python3
"""Generate a decoder module: LexLean term text -> typed values, the inverse of the printers.

    python3 tools/gen_decoder.py SOURCE.lex.tex MODULE OUT_MODULE OUT.lex.src [OTHER_MODULE=DECODER_MODULE ...]

For every inductive and structure T of MODULE (read from SOURCE) it writes
`decode<T> (env) (fuel) (term : App.Decode.Term::Term) : (Option T)`, and
`decodeList<T>` / `decodeOption<T>` for the containers its fields use. A term
is the one App.Decode.Term::read reads: `(ctor M::T.c args)`, `(record M::T {f := v, ...})`,
`(cons x xs)`, `(nil T)`, `(prim append xs ys : T)`, `(ctor Option.none [T])`,
`(ctor Option.some [T] x)`, numerals, `true`/`false`, string literals and `0x...`
bytes. A constructor or record is matched by its name after the last `::`, so
`Mir::Ty.int` and `UorXRust.Mir::Ty.int` both read. A term `(name)` names a
definition: it is looked up in `env`, a list of (name, term). All recursion is
on `fuel`. Types with a field of a function type are skipped.
"""
import re, sys, pathlib

src_path, MOD, OUT_MOD, out_path, *others = sys.argv[1:]
OTHER = dict(o.split("=") for o in others)  # type-module -> decoder-module
SRC = pathlib.Path(src_path).read_text()
TM = "App.Decode.Term"
TT = f"{TM}::Term"
TXT = "UorXFacets.Facets.Text"
ENV = f"(List (Bytes * {TT}))"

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

decls = []
for m in re.finditer(r"(inductive|structure)\{\s*name: (\w+),.*?(constructors|fields): \[(.*?)\]\s*\n\}", SRC, re.S):
    kind, name, body = m.group(1), m.group(2), m.group(4)
    items = []
    for it in re.finditer(r"\{name: (\w+), (fields|type): (\[.*?\]|[^}]+?)\}(?=,|\s*$|\n)", body, re.S):
        items.append((it.group(1), split_top(it.group(3).strip()[1:-1]) if kind == "inductive" else it.group(3).strip()))
    decls.append((kind, name, items))
names = {n for _, n, _ in decls}

def ftypes(kind, items):
    return [f for _, f in items] if kind == "structure" else [x for _, fs in items for x in fs]

skip = {n for k, n, its in decls if any("Fn" in t for t in ftypes(k, its))}
changed = True
while changed:
    changed = False
    for k, n, its in decls:
        if n not in skip and any(re.search(r"\b%s\b" % s, t) for t in ftypes(k, its) for s in skip):
            skip.add(n); changed = True

def qual(t):
    t = t.strip()
    m = re.fullmatch(r"\((List|Option) (.+)\)", t)
    if m: return f"({m.group(1)} {qual(m.group(2))})"
    if t in names: return f"{MOD}::{t}"
    if "::" in t: return t
    return t

def key(t):
    t = t.strip()
    m = re.fullmatch(r"\((List|Option) (.+)\)", t)
    if m: return m.group(1) + key(m.group(2))
    return t.split("::")[-1].replace(".", "")

containers = {}
def call(t, term):
    """A term of type (Option qual(t)) decoding `term` with fuel `more`."""
    t = t.strip()
    if t == "Nat": return f"({TM}::natOf {term})"
    if t == "Bool": return f"({TM}::boolOf {term})"
    if t == "String": return f"({TM}::stringOf env {term})"
    if t == "Bytes": return f"({TM}::bytesOf {term})"
    m = re.fullmatch(r"\((List|Option) (.+)\)", t)
    if m:
        containers[f"decode{key(t)}"] = (m.group(1), m.group(2).strip())
        return f"(decode{key(t)} env more {term})"
    if t in names: return f"(decode{t} env more {term})"
    if "::" in t:
        mod, ty = t.rsplit("::", 1)
        return f"({OTHER[mod]}::decode{ty} env more {term})"
    raise SystemExit(f"no decoder for {t}")

def bind_all(pairs, final):
    """Nested matches binding each (name, option-term) in turn, then `final`."""
    out = final
    for name, opt, ty in reversed(pairs):
        out = f"(match {opt}\n      | Option.none => (ctor Option.none [{RESULT}])\n      | Option.some {name} => {out})"
    return out

defs, order = {}, []

def emit(name, result, body, mutual=None):
    s = (f"definition{{\n  name: {name},\n  parameters: [env : {ENV}, fuel : Nat, term : {TT}],\n  result: (Option {result}),\n"
         f"  body: (match fuel\n    | Nat.zero => (ctor Option.none [{result}])\n    | Nat.succ more => {body})")
    if mutual: s += f",\n  mutual: {mutual}"
    s += ",\n  recursive_argument: fuel\n}\n"
    defs[name] = s
    order.append(name)

def decl_decoder(kind, name, items, mutual):
    global RESULT
    RESULT = qual(name)
    if kind == "inductive":
        arms = []
        for c, fields in items:
            vs = [f"v{i}" for i in range(len(fields))]
            pairs = [(vs[i], call(ft, f"({TM}::argument items {i + 2})"), ft) for i, ft in enumerate(fields)]
            ctor = f"(ctor {RESULT}.{c}{''.join(' ' + v for v in vs)})"
            built = bind_all(pairs, f"(ctor Option.some [{RESULT}] {ctor})")
            arms.append((c, len(fields), built))
        chain = f"(ctor Option.none [{RESULT}])"
        for c, n, built in reversed(arms):
            chain = f"(if ({TM}::isConstructor items b\"{name}.{c}\" {n}) then {built} else {chain})"
        body = f"(match ({TM}::resolve env term)\n      | {TM}::Term.node items => {chain}\n      | {TM}::Term.braces items => (ctor Option.none [{RESULT}])\n      | {TM}::Term.atom word => (ctor Option.none [{RESULT}])\n      | {TM}::Term.text bytes => (ctor Option.none [{RESULT}])\n      | {TM}::Term.number value => (ctor Option.none [{RESULT}])\n      | {TM}::Term.hexBytes bytes => (ctor Option.none [{RESULT}])\n      | {TM}::Term.typeArgument text => (ctor Option.none [{RESULT}]))"
    else:
        vs = [f"v{i}" for i in range(len(items))]
        pairs = [(vs[i], call(ft, f"({TM}::fieldOf fields b\"{f}\")"), ft) for i, (f, ft) in enumerate(items)]
        rec = f"(record {RESULT} {{" + ", ".join(f"{f} := {vs[i]}" for i, (f, _) in enumerate(items)) + "})"
        built = bind_all(pairs, f"(ctor Option.some [{RESULT}] {rec})")
        body = f"(match ({TM}::recordFields env term b\"{name}\")\n      | Option.none => (ctor Option.none [{RESULT}])\n      | Option.some fields => {built})"
    emit(f"decode{name}", RESULT, body, mutual)

def container_decoder(dname, kind, elem, mutual):
    global RESULT
    if kind == "List":
        RESULT = f"(List {qual(elem)})"
        head = call(elem, f"({TM}::argument items 1)")
        cons_case = bind_all([("x", head, elem), ("xs", f"({dname} env more ({TM}::argument items 2))", None)], f"(ctor Option.some [{RESULT}] (cons x xs))")
        app_case = bind_all([("xs", f"({dname} env more ({TM}::argument items 2))", None), ("ys", f"({dname} env more ({TM}::argument items 3))", None)], f"(ctor Option.some [{RESULT}] (prim append xs ys : {RESULT}))")
        call_case = bind_all([("xs", f"({dname} env more ({TM}::argument items 1))", None), ("ys", f"({dname} env more ({TM}::argument items 2))", None)], f"(ctor Option.some [{RESULT}] (prim append xs ys : {RESULT}))")
        body = (f"(match ({TM}::resolve env term)\n      | {TM}::Term.node items => (if ({TM}::isHead items b\"nil\") then (ctor Option.some [{RESULT}] (nil {qual(elem)})) else (if ({TM}::isHead items b\"cons\") then {cons_case} else (if ({TM}::isAppend items) then {app_case} else (if ({TM}::isAppendCall items) then {call_case} else (ctor Option.none [{RESULT}])))))\n"
                + "".join(f"      | {TM}::Term.{c} => (ctor Option.none [{RESULT}])\n" for c in ("braces items", "atom word", "text bytes", "number value", "hexBytes bytes", "typeArgument text")).rstrip("\n") + ")")
    else:
        RESULT = f"(Option {qual(elem)})"
        some_case = bind_all([("x", call(elem, f"({TM}::argument items 3)"), elem)], f"(ctor Option.some [{RESULT}] (ctor Option.some [{qual(elem)}] x))")
        body = (f"(match ({TM}::resolve env term)\n      | {TM}::Term.node items => (if ({TM}::isConstructor items b\"Option.none\" 1) then (ctor Option.some [{RESULT}] (ctor Option.none [{qual(elem)}])) else (if ({TM}::isConstructor items b\"Option.some\" 2) then {some_case} else (ctor Option.none [{RESULT}])))\n"
                + "".join(f"      | {TM}::Term.{c} => (ctor Option.none [{RESULT}])\n" for c in ("braces items", "atom word", "text bytes", "number value", "hexBytes bytes", "typeArgument text")).rstrip("\n") + ")")
    emit(dname, RESULT, body, mutual)

for kind, name, items in decls:
    if name in skip: continue
    types = ftypes(kind, items)
    nested = any(re.search(r"\b%s\b" % name, t) for t in types)
    before = set(containers)
    group = f"Decode{name}" if nested else None
    decl_decoder(kind, name, items, group)
    for dn, (k, e) in list(containers.items()):
        if dn not in defs:
            container_decoder(dn, k, e, group if (nested and key(e) == name) else None)

# A type that refers to itself directly (Cells in Cells) is plain recursion: `mutual` is only for a group.
for g in {m.group(1) for d in defs.values() for m in [re.search(r"mutual: (\w+)", d)] if m}:
    members = [n for n, d in defs.items() if f"mutual: {g}" in d]
    if len(members) == 1:
        defs[members[0]] = defs[members[0]].replace(f",\n  mutual: {g}", "")

def deps(n): return set(re.findall(r"\((decode\w+) env", defs[n])) - {n}
final, placed, pending = [], set(), list(order)
while pending:
    for n in list(pending):
        mut = re.search(r"mutual: (\w+)", defs[n])
        group = [m for m in pending if mut and f"mutual: {mut.group(1)}" in defs[m]] if mut else [n]
        if (set().union(*(deps(g) for g in group)) - set(group)) <= placed:
            for g in group:
                final.append(g); placed.add(g); pending.remove(g)
            break
    else:
        raise SystemExit(f"cycle among {pending}")

imports = [MOD, TM, TXT] + sorted(set(OTHER.values()) | set(OTHER.keys()))
head = f"\\begin{{lexlean}}{{{OUT_MOD}}}\n\\useglossary{{lexlean.std.bool@1.2.0}}\n\\useglossary{{lexlean.std.nat@1.2.0}}\n" + "".join(f"\\importmodule{{{i}}}\n" for i in imports) + "\\title{Natural number addition}\n\\begin{semanticmodule}\n"
pathlib.Path(out_path).write_text(head + "\n".join(defs[n] for n in final) + "\\end{semanticmodule}\n\\end{lexlean}\n")
print("decoders:", len(final), "skipped:", sorted(skip))
