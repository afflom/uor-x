#!/usr/bin/env python3
"""Generate the printers and decoders of a module's datatypes from LexLean's own reading of them.

    python3 tools/gen_codecs.py SNAPSHOT printer MODULE OUT.lex.tex
    python3 tools/gen_codecs.py SNAPSHOT decoder MODULE OUT_MODULE OUT.lex.tex [TYPE_MODULE=DECODER_MODULE ...]

SNAPSHOT is LexLean's semantic snapshot of app/ (`sh tools/lx.sh app snapshot --all`), which holds every
member's declarations as typed IR; MODULE names the module whose structures and inductives are read, in
declaration order. Nothing here reads LexLean source text.

`printer` writes Facets.Print: `print<T> : T -> Bytes` for every type T, which writes a value as the LexLean
term that denotes it, so the behaviour facet can write a program back as LexLean source.

`decoder` writes OUT_MODULE: `decode<T> (env) (fuel) (term : App.Decode.Term::Term) : (Option T)` for every
type T, and `decodeList<T>` / `decodeOption<T>` for the containers its fields use: the inverse of the printers.
A term is the one App.Decode.Term::read reads: `(ctor M::T.c args)`, `(record M::T {f := v, ...})`,
`(cons x xs)`, `(nil T)`, `(prim append xs ys : T)`, `(ctor Option.none [T])`, `(ctor Option.some [T] x)`,
numerals, `true`/`false`, string literals and `0x...` bytes. A constructor or record is matched by its name after
the last `::`. A term `(name)` names a definition, looked up in `env`, a list of (name, term). All recursion is on
`fuel`. A type of another module is decoded by that module's decoder module, named as TYPE_MODULE=DECODER_MODULE.

A type with a field of a function type has neither (and so has every type that holds one). A type that holds
itself through a container is generated as one mutual group with its container's printer or decoder. Byte
constants are written as LexLean's `0x` literals. Set the output's axiom policies with tools/verify.sh.
"""
import json, sys

TERM_MODULE = "App.Decode.Term"
TERM = f"{TERM_MODULE}::Term"
TEXT_MODULE = "UorXFacets.Facets.Text"
ENV = f"(List (Bytes * {TERM}))"
PRIMITIVE = {"nat": "Nat", "bool": "Bool", "string": "String", "bytes": "Bytes"}
CONTAINER = {"list": "List", "option": "Option"}
PRINT_MODULE = "UorXFacets.Facets.Print"
TERM_KINDS = ("braces items", "atom word", "text bytes", "number value", "hexBytes bytes", "typeArgument text")


def lit(text):
    """A LexLean bytes literal holding `text`'s UTF-8 bytes."""
    return "0x" + text.encode("utf-8").hex()


def inner(t):
    """A container type's element type (LexLean names it `element` in a list, `value` in an option)."""
    return t["element"] if t["kind"] == "list" else t["value"]


def datatypes(snapshot, module):
    """MODULE's structures and inductives as (kind, name, items): a structure's items are (field, type),
    an inductive's (constructor, [type])."""
    found = [m for m in snapshot["modules"] if m["name"] == module]
    if not found:
        raise SystemExit(f"the snapshot has no module {module}")
    out = []
    for d in found[0]["linked_ir"]["semantic"]["declarations"]:
        if d["kind"] == "structure":
            out.append(("structure", d["name"], [(f["name"], f["type"]) for f in d["fields"]]))
        elif d["kind"] == "inductive":
            out.append(("inductive", d["name"], [(c["name"], c["fields"]) for c in d["constructors"]]))
    return out


def field_types(kind, items):
    return [t for _, t in items] if kind == "structure" else [t for _, ts in items for t in ts]


def named_in(t):
    """The local type names (of the same module) a type mentions."""
    if t["kind"] == "named":
        return ({t["member"]["name"]} if "module" not in t["member"] else set()) | {n for a in t["arguments"] for n in named_in(a)}
    if t["kind"] in CONTAINER:
        return named_in(inner(t))
    return set()


def has_function(t):
    if t["kind"] == "function":
        return True
    if t["kind"] == "named":
        return any(has_function(a) for a in t["arguments"])
    return t["kind"] in CONTAINER and has_function(inner(t))


def skipped(types):
    """Types with a function-typed field, and every type that holds one."""
    skip = {n for k, n, items in types if any(has_function(t) for t in field_types(k, items))}
    while True:
        more = {n for k, n, items in types if n not in skip and any(named_in(t) & skip for t in field_types(k, items))}
        if not more:
            return skip
        skip |= more


def spelled(t, module):
    """The type as LexLean source spells it, local types qualified with `module`."""
    if t["kind"] in PRIMITIVE:
        return PRIMITIVE[t["kind"]]
    if t["kind"] in CONTAINER:
        return f"({CONTAINER[t['kind']]} {spelled(inner(t), module)})"
    if t["kind"] == "named" and not t["arguments"]:
        return f"{t['member'].get('module', module)}::{t['member']['name']}"
    raise SystemExit(f"no spelling for the type {json.dumps(t)}")


def ordered(defs, order, needs):
    """`order` with each definition (or mutual group) after the definitions it calls."""
    groups = {}
    for n in order:
        group = defs[n]["mutual"]
        if group:
            groups.setdefault(group, []).append(n)
    for group, members in groups.items():
        if len(members) == 1:  # a type that refers to itself directly is plain recursion
            defs[members[0]]["mutual"] = None
    final, placed, pending = [], set(), list(order)
    while pending:
        for n in pending:
            group = [m for m in pending if defs[n]["mutual"] and defs[m]["mutual"] == defs[n]["mutual"]] or [n]
            if set().union(*(needs[g] for g in group)) - set(group) <= placed:
                for g in group:
                    final.append(g); placed.add(g); pending.remove(g)
                break
        else:
            raise SystemExit(f"cycle among {pending}")
    return final


def render(d):
    s = f"definition{{\n  name: {d['name']},\n  parameters: [{d['parameters']}],\n  result: {d['result']},\n  body: {d['body']}"
    if d["mutual"]:
        s += f",\n  mutual: {d['mutual']}"
    if d["recursive"]:
        s += f",\n  recursive_argument: {d['recursive']}"
    if d.get("axioms"):
        s += f",\n  axioms: [{', '.join(d['axioms'])}]"
    return s + "\n}\n"


def module_text(name, imports, prelude, body):
    head = f"\\begin{{lexlean}}{{{name}}}\n\\useglossary{{lexlean.std.bool@1.2.0}}\n\\useglossary{{lexlean.std.nat@1.2.0}}\n"
    head += "".join(f"\\importmodule{{{i}}}\n" for i in imports) + "\\title{Natural number addition}\n\\begin{semanticmodule}\n"
    return head + prelude + body + "\\end{semanticmodule}\n\\end{lexlean}\n"


def join(parts, text):
    """A term that concatenates the Bytes terms `parts`."""
    acc = parts[-1]
    for p in reversed(parts[:-1]):
        acc = f"({text}::cat {p} {acc})"
    return acc


def printers(types, module):
    T = "Facets.Text"
    skip = skipped(types)
    defs, needs, order, containers = {}, {}, [], {}

    def fname(t):
        if t["kind"] in CONTAINER:
            return f"print{CONTAINER[t['kind']]}{fname(inner(t))[len('print'):]}"
        return f"print{PRIMITIVE.get(t['kind']) or t['member']['name']}"

    def call(t, x):
        if t["kind"] == "nat":
            return f"({T}::decimal {x})"
        if t["kind"] == "bool":
            return f'(if {x} then {lit("true")} else {lit("false")})'
        if t["kind"] == "string":
            return f"(lexString (prim utf8_encode {x} : Bytes))"
        if t["kind"] in CONTAINER:
            containers.setdefault(fname(t), t)
            return f"({fname(t)} {x})"
        if t["kind"] == "named" and "module" not in t["member"]:
            return f"({fname(t)} {x})"
        raise SystemExit(f"no printer for {json.dumps(t)}")

    def emit(name, parameters, body, calls, recursive=None, mutual=None):
        defs[name] = {"name": name, "parameters": parameters, "result": "Bytes", "body": body, "mutual": mutual, "recursive": recursive}
        needs[name] = calls - {name}

    def type_printer(kind, name, items, mutual):
        q = f"{module}::{name}"
        calls = set()
        if kind == "inductive":
            arms = []
            for c, fields in items:
                if not fields:
                    arms.append(f'    | {q}.{c} => {lit(f"(ctor {q}.{c})")}')
                    continue
                binders = [f"a{i}" for i in range(len(fields))]
                parts = [lit(f"(ctor {q}.{c}")]
                for b, t in zip(binders, fields):
                    parts += [lit(" "), call(t, b)]
                    calls.update(printed_by(t))
                arms.append(f"    | {q}.{c} {' '.join(binders)} => {join(parts + [lit(')')], T)}")
            body = "(match value\n" + "\n".join(arms) + ")"
        else:
            parts = [lit(f"(record {q} {{")]
            for i, (f, t) in enumerate(items):
                parts += [lit(f'{", " if i else ""}{f} := '), call(t, f"(project value {f})")]
                calls.update(printed_by(t))
            body = join(parts + [lit("})")], T)
        emit(f"print{name}", f"value : {q}", body, calls, "value" if mutual else None, mutual)

    def printed_by(t):
        if t["kind"] in CONTAINER or (t["kind"] == "named" and "module" not in t["member"]):
            return {fname(t)}
        return set()

    def container_printer(name, t, mutual):
        e, ety = inner(t), spelled(inner(t), module)
        if t["kind"] == "list":
            body = (f"(match items\n    | List.nil => {lit(f'(nil {ety})')}\n"
                    f"    | List.cons head tail => {join([lit('(cons '), call(e, 'head'), lit(' '), f'({name} tail)', lit(')')], T)})")
            emit(name, f"items : (List {ety})", body, printed_by(e) | {name}, "items", mutual)
        else:
            body = (f"(match items\n    | Option.none => {lit(f'(ctor Option.none [{ety}])')}\n"
                    f"    | Option.some inner => {join([lit(f'(ctor Option.some [{ety}] '), call(e, 'inner'), lit(')')], T)})")
            emit(name, f"items : (Option {ety})", body, printed_by(e), "items" if mutual else None, mutual)

    for kind, name, items in types:
        if name in skip:
            continue
        nested = any(name in named_in(t) for t in field_types(kind, items))
        group = f"Print{name}" if nested else None
        type_printer(kind, name, items, group)
        if nested:
            order.append(f"print{name}")
            for pn, t in list(containers.items()):
                if pn not in defs and named_in(t) == {name} and inner(t)["kind"] == "named":
                    container_printer(pn, t, group)
                    order.append(pn)
        else:
            order.append(f"print{name}")
        for pn, t in list(containers.items()):
            if pn not in defs:
                container_printer(pn, t, None)
            if pn not in order:
                order.insert(order.index(f"print{name}"), pn)
    return [defs[n] for n in ordered(defs, order, needs)]


# Facets.Print's own two definitions, ahead of the printers: a string's bytes as a LexLean string literal.
PRINT_PRELUDE = [
    {"name": "escapeFrom", "parameters": "value : Bytes, offset : Nat, fuel : Nat, out : Bytes", "result": "Bytes", "mutual": None, "recursive": "fuel",
     "body": r'''(match fuel
    | Nat.zero => out
    | Nat.succ more => (let byte : Nat := (Facets.Text::byteAt value offset); (if (byte =? (Facets.Text::noByte)) then out else (if (byte =? (Facets.Text::code 0x22)) then (escapeFrom value (offset + 1) more (Facets.Text::cat out 0x5c22)) else (if (byte =? (Facets.Text::code 0x5c)) then (escapeFrom value (offset + 1) more (Facets.Text::cat out 0x5c5c)) else (if ((byte <? (Facets.Text::code 0x20)) || ((byte =? (Facets.Text::code 0x25)) || (byte =? (Facets.Text::code 0x7f)))) then (escapeFrom value (offset + 1) more (Facets.Text::cat out (Facets.Text::cat 0x5c753030 (Facets.Text::cat (Facets.Text::digitGlyph (prim quotient byte (Facets.Text::hexBase) 0 : Nat)) (Facets.Text::digitGlyph (prim remainder byte (Facets.Text::hexBase) 0 : Nat)))))) else (if ((byte =? (Facets.Text::code 0xc2)) && (((Facets.Text::code 0x80) <=? (Facets.Text::byteAt value (offset + 1))) && ((Facets.Text::byteAt value (offset + 1)) <=? (Facets.Text::code 0x9f)))) then (escapeFrom value (offset + 2) more (Facets.Text::cat out (Facets.Text::cat 0x5c753030 (Facets.Text::cat (Facets.Text::digitGlyph (prim quotient (Facets.Text::byteAt value (offset + 1)) (Facets.Text::hexBase) 0 : Nat)) (Facets.Text::digitGlyph (prim remainder (Facets.Text::byteAt value (offset + 1)) (Facets.Text::hexBase) 0 : Nat)))))) else (escapeFrom value (offset + 1) more (Facets.Text::cat out (Facets.Text::byteOf byte))))))))))'''},
    {"name": "lexString", "parameters": "value : Bytes", "result": "Bytes", "mutual": None, "recursive": None,
     "body": r'''(Facets.Text::cat 0x22 (Facets.Text::cat (escapeFrom value 0 (prim length value : Nat) 0x) 0x22))'''},
]


def decoders(types, module, other):
    TM = TERM_MODULE
    skip = skipped(types)
    defs, needs, order, containers = {}, {}, [], {}

    def key(t):
        if t["kind"] in CONTAINER:
            return CONTAINER[t["kind"]] + key(inner(t))
        return PRIMITIVE.get(t["kind"]) or t["member"]["name"].replace(".", "")

    def call(t, term):
        """A term of type (Option T) decoding `term` with fuel `more`, and the decoder it calls."""
        if t["kind"] == "nat":
            return f"({TM}::natOf {term})", None
        if t["kind"] == "bool":
            return f"({TM}::boolOf {term})", None
        if t["kind"] == "string":
            return f"({TM}::stringOf env {term})", None
        if t["kind"] == "bytes":
            return f"({TM}::bytesOf {term})", None
        if t["kind"] in CONTAINER:
            containers.setdefault(f"decode{key(t)}", t)
            return f"(decode{key(t)} env more {term})", f"decode{key(t)}"
        if t["kind"] == "named" and "module" not in t["member"]:
            return f"(decode{t['member']['name']} env more {term})", f"decode{t['member']['name']}"
        if t["kind"] == "named":
            return f"({other[t['member']['module']]}::decode{t['member']['name']} env more {term})", None
        raise SystemExit(f"no decoder for {json.dumps(t)}")

    def bind_all(pairs, final, result):
        out = final
        for name, opt in reversed(pairs):
            out = f"(match {opt}\n      | Option.none => (ctor Option.none [{result}])\n      | Option.some {name} => {out})"
        return out

    def others(result):
        return "".join(f"      | {TM}::Term.{c} => (ctor Option.none [{result}])\n" for c in TERM_KINDS).rstrip("\n")

    def emit(name, result, body, calls, mutual):
        body = f"(match fuel\n    | Nat.zero => (ctor Option.none [{result}])\n    | Nat.succ more => {body})"
        defs[name] = {"name": name, "parameters": f"env : {ENV}, fuel : Nat, term : {TERM}", "result": f"(Option {result})",
                      "body": body, "mutual": mutual, "recursive": "fuel"}
        needs[name] = {c for c in calls if c} - {name}

    def type_decoder(kind, name, items, mutual):
        result = f"{module}::{name}"
        calls = set()
        if kind == "inductive":
            chain = f"(ctor Option.none [{result}])"
            arms = []
            for c, fields in items:
                vs = [f"v{i}" for i in range(len(fields))]
                pairs = []
                for i, t in enumerate(fields):
                    term, callee = call(t, f"({TM}::argument items {i + 2})")
                    pairs.append((vs[i], term)); calls.add(callee)
                built = bind_all(pairs, f"(ctor Option.some [{result}] (ctor {result}.{c}{''.join(' ' + v for v in vs)}))", result)
                arms.append((c, len(fields), built))
            for c, n, built in reversed(arms):
                chain = f"(if ({TM}::isConstructor items {lit(f"{name}.{c}")} {n}) then {built} else {chain})"
            body = (f"(match ({TM}::resolve env term)\n      | {TM}::Term.node items => {chain}\n"
                    + "".join(f"      | {TM}::Term.{c} => (ctor Option.none [{result}])\n" for c in TERM_KINDS[:1]) + others(result)[len(f"      | {TM}::Term.{TERM_KINDS[0]} => (ctor Option.none [{result}])\n"):] + ")")
        else:
            vs = [f"v{i}" for i in range(len(items))]
            pairs = []
            for i, (f, t) in enumerate(items):
                term, callee = call(t, f"({TM}::fieldOf fields {lit(f)})")
                pairs.append((vs[i], term)); calls.add(callee)
            record = f"(record {result} {{" + ", ".join(f"{f} := {vs[i]}" for i, (f, _) in enumerate(items)) + "})"
            body = (f"(match ({TM}::recordFields env term {lit(name)})\n      | Option.none => (ctor Option.none [{result}])\n"
                    f"      | Option.some fields => {bind_all(pairs, f'(ctor Option.some [{result}] {record})', result)})")
        emit(f"decode{name}", result, body, calls, mutual)

    def container_decoder(dname, t, mutual):
        e = inner(t)
        ety = spelled(e, module)
        if t["kind"] == "list":
            result = f"(List {ety})"
            head, callee = call(e, f"({TM}::argument items 1)")
            rest = lambda i: f"({dname} env more ({TM}::argument items {i}))"
            cons_case = bind_all([("x", head), ("xs", rest(2))], f"(ctor Option.some [{result}] (cons x xs))", result)
            app_case = bind_all([("xs", rest(2)), ("ys", rest(3))], f"(ctor Option.some [{result}] (prim append xs ys : {result}))", result)
            call_case = bind_all([("xs", rest(1)), ("ys", rest(2))], f"(ctor Option.some [{result}] (prim append xs ys : {result}))", result)
            body = (f"(match ({TM}::resolve env term)\n      | {TM}::Term.node items => (if ({TM}::isHead items {lit("nil")}) then (ctor Option.some [{result}] (nil {ety})) else (if ({TM}::isHead items {lit("cons")}) then {cons_case} else (if ({TM}::isAppend items) then {app_case} else (if ({TM}::isAppendCall items) then {call_case} else (ctor Option.none [{result}])))))\n"
                    + others(result) + ")")
        else:
            result = f"(Option {ety})"
            some, callee = call(e, f"({TM}::argument items 3)")
            some_case = bind_all([("x", some)], f"(ctor Option.some [{result}] (ctor Option.some [{ety}] x))", result)
            body = (f"(match ({TM}::resolve env term)\n      | {TM}::Term.node items => (if ({TM}::isConstructor items {lit("Option.none")} 1) then (ctor Option.some [{result}] (ctor Option.none [{ety}])) else (if ({TM}::isConstructor items {lit("Option.some")} 2) then {some_case} else (ctor Option.none [{result}])))\n"
                    + others(result) + ")")
        emit(dname, result, body, {callee, dname}, mutual)

    for kind, name, items in types:
        if name in skip:
            continue
        nested = any(name in named_in(t) for t in field_types(kind, items))
        group = f"Decode{name}" if nested else None
        type_decoder(kind, name, items, group)
        order.append(f"decode{name}")
        for dname, t in list(containers.items()):
            if dname not in defs:
                container_decoder(dname, t, group if (nested and key(inner(t)) == name) else None)
                order.append(dname)
    return [defs[n] for n in ordered(defs, order, needs)]


def policies(snapshot, module):
    """The axiom policy LexLean read for each definition of `module` as it stands, by name: a definition
    generated again keeps it, and tools/verify.sh sets the policy of one that is new or changed."""
    found = [m for m in snapshot["modules"] if m["name"] == module]
    declarations = found[0]["linked_ir"]["semantic"]["declarations"] if found else []
    return {d["name"]: d["axioms"] for d in declarations if d.get("axioms")}


def with_policies(defs, policy):
    return [dict(d, axioms=policy.get(d["name"])) for d in defs]


def main(snapshot_path, mode, module, *rest):
    snapshot = json.load(open(snapshot_path))
    types = datatypes(snapshot, module)
    if mode == "printer":
        (out_path,) = rest
        policy = policies(snapshot, PRINT_MODULE)
        prelude = "".join(render(d) + "\n" for d in with_policies(PRINT_PRELUDE, policy))
        text = module_text("Facets.Print", [module, "Facets.Text"], prelude, "\n".join(render(d) for d in with_policies(printers(types, module), policy)))
    elif mode == "decoder":
        out_module, out_path, *others = rest
        other = dict(o.split("=", 1) for o in others)
        imports = [module, TERM_MODULE, TEXT_MODULE] + sorted(set(other.values()) | set(other))
        defs = with_policies(decoders(types, module, other), policies(snapshot, out_module))
        text = module_text(out_module, imports, "", "\n".join(render(d) for d in defs))
    else:
        raise SystemExit(f"{mode}: printer or decoder")
    open(out_path, "w").write(text)


if __name__ == "__main__":
    main(*sys.argv[1:])
