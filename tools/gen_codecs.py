#!/usr/bin/env python3
"""Generate the printers and decoders of a module's datatypes from LexLean's own reading of them.

    python3 tools/gen_codecs.py SNAPSHOT printer MODULE OUT.lex.tex
    python3 tools/gen_codecs.py SNAPSHOT decoder MODULE OUT_MODULE OUT.lex.tex [TYPE_MODULE=DECODER_MODULE ...]
    python3 tools/gen_codecs.py frame MODULE OUT.lex.tex

SNAPSHOT is LexLean's semantic snapshot of app/ (`sh tools/lx.sh app snapshot --all`), which holds every
member's declarations as typed IR; MODULE names the module whose structures and inductives are read, in
declaration order. Nothing here reads LexLean source text.

`printer` writes Facets.Print: `print<T> : T -> Bytes` for every type T, which writes a value as the LexLean
term that denotes it, so the behaviour facet can write a program back as LexLean source. Its fixed text is written
as text, `(UorXCore.Bits::bytes "...")`, and its output is facets' source itself (facets/src/Facets/Print.lex.tex).

`decoder` writes OUT_MODULE: `decode<T> (env) (fuel) (term : App.Decode.Term::Term) : (Option T)` for every
type T, and `decodeList<T>` / `decodeOption<T>` for the containers its fields use: the inverse of the printers.
A term is the one App.Decode.Term::read reads: `(ctor M::T.c args)`, `(record M::T {f := v, ...})`,
`(cons x xs)`, `(nil T)`, `(prim append xs ys : T)`, `(ctor Option.none [T])`, `(ctor Option.some [T] x)`,
numerals, `true`/`false`, string literals and `0x...` bytes. A constructor or record is matched by its name after
the last `::`. A term `(name)` names a definition, looked up in `env`, a list of (name, term). All recursion is on
`fuel`. A type of another module is decoded by that module's decoder module, named as TYPE_MODULE=DECODER_MODULE.

A type with a field of a function type has neither (and so has every type that holds one). A type that holds
itself through a container is generated as one mutual group with its container's printer or decoder. Fixed text
is written as a LexLean string turned into its UTF-8 bytes by UorXCore.Bits::bytes, which the host folds at link.
Set the output's axiom policies with tools/verify.sh.

`frame` writes MODULE (facets' Facets.Frame): the frame every uor-x module carries (tools/module.toml, as
tools/project.py reads it), `glossaries : List Bytes` and `title : Bytes`, so a model that writes a module
(Facets.Vectors) frames it from the same values. It reads no snapshot.
"""
import json, sys

from project import FRAME, GLOSSARIES, TITLE, string_literal

TERM_MODULE = "App.Decode.Term"
TERM = f"{TERM_MODULE}::Term"
TEXT_MODULE = "UorXFacets.Facets.Text"
ENV = f"(List (Bytes * {TERM}))"
PRIMITIVE = {"nat": "Nat", "bool": "Bool", "string": "String", "bytes": "Bytes"}
CONTAINER = {"list": "List", "option": "Option"}
PRINT_MODULE = "UorXFacets.Facets.Print"
BITS_MODULE = "UorXCore.Bits"
TERM_KINDS = ("braces items", "atom word", "text bytes", "number value", "hexBytes bytes", "typeArgument text")

# The items of the printed terms the decoders take apart, as App.Decode.Term::argument numbers them: each shape is
# spelled item by item, and an argument's position is where its name stands. A constructor's arguments follow
# CONSTRUCTOR (what App.Decode.Term::afterHead drops; isConstructor's arity counts what follows it).
CONSTRUCTOR = ("ctor", "NAME")
CONS = ("cons", "x", "xs")
APPEND = ("prim", "append", "xs", "ys", ":", "T")
APPEND_CALL = ("M::append", "xs", "ys")
OPTION_NONE = ("ctor", "Option.none", "[T]")
OPTION_SOME = ("ctor", "Option.some", "[T]", "x")


def arity(shape):
    """What App.Decode.Term::isConstructor counts of a constructor term: its items after CONSTRUCTOR."""
    return len(shape) - len(CONSTRUCTOR)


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
    head = f"\\begin{{lexlean}}{{{name}}}\n{GLOSSARIES}"
    head += "".join(f"\\importmodule{{{i}}}\n" for i in imports) + f"\\title{{{TITLE}}}\n\\begin{{semanticmodule}}\n"
    return head + prelude + body + "\\end{semanticmodule}\n\\end{lexlean}\n"


def lit(text):
    """The Bytes of a fixed text: its LexLean string, as UTF-8 (UorXCore.Bits::bytes)."""
    return f"({BITS_MODULE}::bytes {string_literal(text)})"


def chain(parts, after):
    """A term that puts the List Bytes terms `parts` (each a function of what follows it) ahead of `after`."""
    acc = after
    for p in reversed(parts):
        acc = p(acc)
    return acc


def printers(types, module):
    """`pieces<T> value after`: the pieces of T's LexLean term, ahead of `after`, so that a value is written
    with one balanced Facets.Text::join (each piece copied about log2 n times for n pieces) rather than by
    nested appends, which copy a subterm once per level of nesting. `print<T> value` joins them."""
    T = "Facets.Text"
    skip = skipped(types)
    defs, needs, order, containers = {}, {}, [], {}

    def fname(t):
        if t["kind"] in CONTAINER:
            return f"pieces{CONTAINER[t['kind']]}{fname(inner(t))[len('pieces'):]}"
        return f"pieces{PRIMITIVE.get(t['kind']) or t['member']['name']}"

    def piece(term):
        return lambda after: f"(cons {term} {after})"

    def call(t, x):
        if t["kind"] == "nat":
            return piece(f"({T}::decimal {x})")
        if t["kind"] == "bool":
            return piece(f"(if {x} then {lit('true')} else {lit('false')})")
        if t["kind"] == "string":
            return piece(f"({T}::lexString (prim utf8_encode {x} : Bytes))")
        if t["kind"] in CONTAINER:
            containers.setdefault(fname(t), t)
        elif not (t["kind"] == "named" and "module" not in t["member"]):
            raise SystemExit(f"no printer for {json.dumps(t)}")
        return lambda after: f"({fname(t)} {x} {after})"

    def emit(name, parameters, body, calls, recursive=None, mutual=None):
        defs[name] = {"name": name, "parameters": f"{parameters}, after : (List Bytes)", "result": "(List Bytes)",
                      "body": body, "mutual": mutual, "recursive": recursive}
        needs[name] = calls - {name}

    def type_printer(kind, name, items, mutual):
        q = f"{module}::{name}"
        calls = set()
        if kind == "inductive":
            arms = []
            for c, fields in items:
                if not fields:
                    arms.append(f"    | {q}.{c} => (cons {lit(f'(ctor {q}.{c})')} after)")
                    continue
                binders = [f"a{i}" for i in range(len(fields))]
                parts = [piece(lit(f"(ctor {q}.{c}"))]
                for b, t in zip(binders, fields):
                    parts += [piece(lit(" ")), call(t, b)]
                    calls.update(printed_by(t))
                arms.append(f"    | {q}.{c} {' '.join(binders)} => {chain(parts + [piece(lit(')'))], 'after')}")
            body = "(match value\n" + "\n".join(arms) + ")"
        else:
            parts = [piece(lit(f"(record {q} {{"))]
            for i, (f, t) in enumerate(items):
                parts += [piece(lit(f"{', ' if i else ''}{f} := ")), call(t, f"(project value {f})")]
                calls.update(printed_by(t))
            body = chain(parts + [piece(lit("})"))], "after")
        emit(f"pieces{name}", f"value : {q}", body, calls, "value" if mutual else None, mutual)

    def printed_by(t):
        if t["kind"] in CONTAINER or (t["kind"] == "named" and "module" not in t["member"]):
            return {fname(t)}
        return set()

    def container_printer(name, t, mutual):
        e, ety = inner(t), spelled(inner(t), module)
        if t["kind"] == "list":
            rest = lambda after: f"({name} tail {after})"
            body = (f"(match items\n    | List.nil => (cons {lit(f'(nil {ety})')} after)\n"
                    f"    | List.cons head tail => {chain([piece(lit('(cons ')), call(e, 'head'), piece(lit(' ')), rest, piece(lit(')'))], 'after')})")
            emit(name, f"items : (List {ety})", body, printed_by(e) | {name}, "items", mutual)
        else:
            body = (f"(match items\n    | Option.none => (cons {lit(f'(ctor Option.none [{ety}])')} after)\n"
                    f"    | Option.some inner => {chain([piece(lit(f'(ctor Option.some [{ety}] ')), call(e, 'inner'), piece(lit(')'))], 'after')})")
            emit(name, f"items : (Option {ety})", body, printed_by(e), "items" if mutual else None, mutual)

    for kind, name, items in types:
        if name in skip:
            continue
        nested = any(name in named_in(t) for t in field_types(kind, items))
        group = f"Print{name}" if nested else None
        type_printer(kind, name, items, group)
        if nested:
            order.append(f"pieces{name}")
            for pn, t in list(containers.items()):
                if pn not in defs and named_in(t) == {name} and inner(t)["kind"] == "named":
                    container_printer(pn, t, group)
                    order.append(pn)
        else:
            order.append(f"pieces{name}")
        for pn, t in list(containers.items()):
            if pn not in defs:
                container_printer(pn, t, None)
            if pn not in order:
                order.insert(order.index(f"pieces{name}"), pn)
    printed = [defs[n] for n in ordered(defs, order, needs)]
    joined = [{"name": f"print{name}", "parameters": f"value : {module}::{name}", "result": "Bytes", "mutual": None, "recursive": None,
               "body": f"({T}::join (pieces{name} value (nil Bytes)))"}
              for kind, name, items in types if name not in skip]
    return printed + joined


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
                    term, callee = call(t, f"({TM}::argument items {len(CONSTRUCTOR) + i})")
                    pairs.append((vs[i], term)); calls.add(callee)
                built = bind_all(pairs, f"(ctor Option.some [{result}] (ctor {result}.{c}{''.join(' ' + v for v in vs)}))", result)
                arms.append((c, len(fields), built))
            for c, n, built in reversed(arms):
                chain = f"(if ({TM}::isConstructor items {lit(f"{name}.{c}")} {n}) then {built} else {chain})"
            body = (f"(match ({TM}::resolve env term)\n      | {TM}::Term.node items => {chain}\n"
                    + others(result) + ")")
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
            head, callee = call(e, f"({TM}::argument items {CONS.index('x')})")
            rest = lambda shape, name: f"({dname} env more ({TM}::argument items {shape.index(name)}))"
            cons_case = bind_all([("x", head), ("xs", rest(CONS, "xs"))], f"(ctor Option.some [{result}] (cons x xs))", result)
            app_case = bind_all([("xs", rest(APPEND, "xs")), ("ys", rest(APPEND, "ys"))], f"(ctor Option.some [{result}] (prim append xs ys : {result}))", result)
            call_case = bind_all([("xs", rest(APPEND_CALL, "xs")), ("ys", rest(APPEND_CALL, "ys"))], f"(ctor Option.some [{result}] (prim append xs ys : {result}))", result)
            body = (f"(match ({TM}::resolve env term)\n      | {TM}::Term.node items => (if ({TM}::isHead items {lit("nil")}) then (ctor Option.some [{result}] (nil {ety})) else (if ({TM}::isHead items {lit("cons")}) then {cons_case} else (if ({TM}::isAppend items) then {app_case} else (if ({TM}::isAppendCall items) then {call_case} else (ctor Option.none [{result}])))))\n"
                    + others(result) + ")")
        else:
            result = f"(Option {ety})"
            some, callee = call(e, f"({TM}::argument items {OPTION_SOME.index('x')})")
            some_case = bind_all([("x", some)], f"(ctor Option.some [{result}] (ctor Option.some [{ety}] x))", result)
            body = (f"(match ({TM}::resolve env term)\n      | {TM}::Term.node items => (if ({TM}::isConstructor items {lit("Option.none")} {arity(OPTION_NONE)}) then (ctor Option.some [{result}] (ctor Option.none [{ety}])) else (if ({TM}::isConstructor items {lit("Option.some")} {arity(OPTION_SOME)}) then {some_case} else (ctor Option.none [{result}])))\n"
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
        text = module_text("Facets.Print", [BITS_MODULE, module, "Facets.Text"], "", "\n".join(render(d) for d in with_policies(printers(types, module), policy)))
    elif mode == "decoder":
        out_module, out_path, *others = rest
        other = dict(o.split("=", 1) for o in others)
        imports = [BITS_MODULE, module, TERM_MODULE, TEXT_MODULE] + sorted(set(other.values()) | set(other))
        defs = with_policies(decoders(types, module, other), policies(snapshot, out_module))
        text = module_text(out_module, imports, "", "\n".join(render(d) for d in defs))
    else:
        raise SystemExit(f"{mode}: printer or decoder")
    open(out_path, "w").write(text)


def frame(module, out_path):
    """The module frame as a module of its own: its glossaries and its title, each as text."""
    glossaries = "".join(f"(cons {lit(g)} " for g in FRAME["glossaries"]) + "(nil Bytes)" + ")" * len(FRAME["glossaries"])
    defs = [
        {"name": "glossaries", "result": "(List Bytes)", "body": glossaries},
        {"name": "title", "result": "Bytes", "body": lit(TITLE)},
    ]
    body = "\n".join(f"definition{{\n  name: {d['name']},\n  parameters: [],\n  result: {d['result']},\n  body: {d['body']}\n}}\n" for d in defs)
    open(out_path, "w").write(module_text(module, [BITS_MODULE], "", body))


if __name__ == "__main__":
    if sys.argv[1:2] == ["frame"]:
        frame(*sys.argv[2:])
    else:
        main(*sys.argv[1:])
