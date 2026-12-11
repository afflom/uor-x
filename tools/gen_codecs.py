#!/usr/bin/env python3
"""Generate the printers and decoders of a module's datatypes from LexLean's own reading of them.

    python3 tools/gen_codecs.py SNAPSHOT printer OUT.lex.tex MODULE...
    python3 tools/gen_codecs.py SNAPSHOT decoder MODULE OUT_MODULE OUT.lex.tex [TYPE_MODULE=DECODER_MODULE ...]
    python3 tools/gen_codecs.py SNAPSHOT codec MODULE OUT_MODULE OUT.lex.tex PACKED_MODULE [TYPE_MODULE=CODEC_MODULE ...]
    python3 tools/gen_codecs.py SNAPSHOT layout OUT.json MODULE...
    python3 tools/gen_codecs.py frame MODULE OUT.lex.tex

SNAPSHOT is LexLean's semantic snapshot of app/ (`sh tools/lx.sh app snapshot --all`), which holds every
member's declarations as typed IR; MODULE names the module whose structures and inductives are read, in
declaration order. Nothing here reads LexLean source text.

`printer` writes Facets.Print: `print<T> : T -> Bytes` for every type T of the MODULEs, which writes a value as the
LexLean term that denotes it, so the behaviour facet can write a program back as LexLean source. The MODULEs are named
in their import order, so a field of an earlier MODULE's type is printed by that type's printer (core's Syntax after
base's Bits, whose Signed it holds), and no two of them may give a printer one name. Its fixed text is written as text,
`(UorXBase.Bits::bytes "...")`, and its output is facets' source itself (facets/src/Facets/Print.lex.tex).

`decoder` writes OUT_MODULE: `decode<T> (source : Bytes) : (Option T)` for every type T, the T packed in all of
`source`, and `decodeAt<T> source fuel offset : (Option (T * Nat))`, the T packed at `offset` and the offset after it,
with `decodeAt<C>` for the containers (and Bool) its fields use. A value is packed by its type (`layout` says how a
host packs one: app/host/packed.mjs), so the decoders read no name and resolve none: a natural number as unsigned
LEB128 and bytes and a string as their length and bytes (App.Decode.Packed), a choice among constructors (Bool, Option
and every inductive) as the constructor's position, read with a balanced choice, then its fields, a structure as its
fields in declaration order, and a list as its length and its items. A type of another module is decoded by that
module's decoder module, named as TYPE_MODULE=DECODER_MODULE.

`codec` writes OUT_MODULE with the decoders `decoder` writes and the encoders that pack a value as they read it:
`encode<T> (value : T) : Bytes` for every type T, and `pieces<T> value after : (List Bytes)`, the pieces of the packed
T ahead of `after` (joined once, as the printers are), with `pieces<C>` for the containers its fields use. Both read
and write the primitives through PACKED_MODULE, which names App.Decode.Packed's readers (natAt, stringAt, bytesAt), and
their writers natPieces, stringPieces and bytesPieces and its `join`: a member that cannot import app (lanes, whose
reference runner answers with packed channels: lanes/reference) has its own. A type of another module is read and
written by that module's codec module, named as TYPE_MODULE=CODEC_MODULE.

`layout` writes OUT.json, the packed layout of MODULEs' types: each structure's fields and each inductive's
constructors in declaration order with their types, every named type qualified by its module, and the order of
Bool's and Option's constructors.

A type with a field of a function type has neither (and so has every type that holds one). A type that holds
itself through a container is generated as one mutual group with its container's printer or decoder. Fixed text
is written as a LexLean string turned into its UTF-8 bytes by UorXBase.Bits::bytes, which the host folds at link.
Set the output's axiom policies with tools/verify.sh.

`frame` writes MODULE (facets' Facets.Frame): the frame every uor-x module carries (tools/module.toml, as
tools/project.py reads it), `glossaries : List Bytes` and `title : Bytes`, so a model that writes a module
(Facets.Vectors) frames it from the same values. It reads no snapshot.
"""
import json, sys

from project import FRAME, GLOSSARIES, TITLE, string_literal

PACKED_MODULE = "App.Decode.Packed"
PRIMITIVE = {"nat": "Nat", "bool": "Bool", "string": "String", "bytes": "Bytes"}
CONTAINER = {"list": "List", "option": "Option"}
PRINT_MODULE = "UorXFacets.Facets.Print"
BITS_MODULE = "UorXBase.Bits"
LAYOUT_SCHEMA = "uor-x/packed-layout/1"
# The constructors of the types Lean itself declares, in its order: a value of one is packed as its position here.
BOOL = ("false", "true")
OPTION = ("none", "some")
# What App.Decode.Packed reads for each primitive type that is not a choice among constructors.
PACKED_READER = {"nat": "natAt", "string": "stringAt", "bytes": "bytesAt"}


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
    """The Bytes of a fixed text: its LexLean string, as UTF-8 (UorXBase.Bits::bytes)."""
    return f"({BITS_MODULE}::bytes {string_literal(text)})"


def chain(parts, after):
    """A term that puts the List Bytes terms `parts` (each a function of what follows it) ahead of `after`."""
    acc = after
    for p in reversed(parts):
        acc = p(acc)
    return acc


def printers(types, module, earlier=frozenset()):
    """`pieces<T> value after`: the pieces of T's LexLean term, ahead of `after`, so that a value is written
    with one balanced Facets.Text::join (each piece copied about log2 n times for n pieces) rather than by
    nested appends, which copy a subterm once per level of nesting. `print<T> value` joins them. `earlier`: the
    (module, type) pairs whose printers an earlier module's call wrote, which a field of that type calls."""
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
        elif not (t["kind"] == "named" and ("module" not in t["member"] or (t["member"]["module"], t["member"]["name"]) in earlier)):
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


def consumes(t, types):
    """Whether every packed value of type `t` takes at least one byte: all but a structure whose fields take none."""
    if t["kind"] != "named":
        return True
    found = [(k, items) for k, n, items in types if n == t["member"]["name"]] if "module" not in t["member"] else []
    if not found or found[0][0] == "inductive":
        return True
    return any(consumes(f, types) for _, f in found[0][1])


def decoders(types, module, other, packed=PACKED_MODULE):
    """`decode<T> source`: the T packed in all of `source`, and `decodeAt<T> source fuel offset`, the T packed at
    `offset` with the offset after it. A decoder that calls itself, alone or with others, takes a step of `fuel` before
    it reads, and a step is always followed by a byte read before the next, so a payload's length bounds them.
    `packed` names the module that reads the primitives."""
    P = packed
    skip = skipped(types)
    defs, needs, order, containers = {}, {}, [], {}
    none = lambda result: f"(ctor Option.none [{result}])"
    found = lambda result, value, at: f"(ctor Option.some [({result} * Nat)] ({value}, {at}))"

    def key(t):
        if t["kind"] in CONTAINER:
            return CONTAINER[t["kind"]] + key(inner(t))
        return PRIMITIVE.get(t["kind"]) or t["member"]["name"].replace(".", "")

    def call(t, fuel, at):
        """A term of type (Option (T * Nat)) reading the T at `at`, and the decoder of this module it calls."""
        if t["kind"] in PACKED_READER:
            return f"({P}::{PACKED_READER[t['kind']]} source {at})", None
        if t["kind"] == "bool":
            containers.setdefault(f"decodeAt{key(t)}", t)
            return f"(decodeAt{key(t)} source {at})", f"decodeAt{key(t)}"
        if t["kind"] in CONTAINER:
            containers.setdefault(f"decodeAt{key(t)}", t)
            return f"(decodeAt{key(t)} source {fuel} {at})", f"decodeAt{key(t)}"
        if t["kind"] == "named" and "module" not in t["member"]:
            return f"(decodeAt{t['member']['name']} source {fuel} {at})", f"decodeAt{t['member']['name']}"
        if t["kind"] == "named":
            return f"({other[t['member']['module']]}::decodeAt{t['member']['name']} source {fuel} {at})", None
        raise SystemExit(f"no decoder for {json.dumps(t)}")

    def read_all(fields, fuel, at, result, build):
        """Read `fields` one after another from `at`, then give `build` of their values and the offset after them."""
        calls = set()

        def step(i, here):
            if i == len(fields):
                return found(result, build([f"(first r{j})" for j in range(len(fields))]), here)
            term, callee = call(fields[i], fuel, here)
            calls.add(callee)
            return f"(match {term}\n      | Option.none => {none(f'({result} * Nat)')}\n      | Option.some r{i} => {step(i + 1, f'(second r{i})')})"
        return step(0, at), calls

    def choice(arms, result):
        """Read a constructor's position, then the arm `arms[position]` (a function of the offset after it): a
        balanced choice, so a type of n constructors takes about log2 n comparisons. Only the last arm's range is
        open above, so it alone checks its position."""
        def tree(lo, hi):
            if hi - lo == 1 and hi < len(arms):
                return arms[lo]("(second tag)")
            if hi - lo == 1:
                return f"(if ((first tag) =? {lo}) then {arms[lo]('(second tag)')} else {none(f'({result} * Nat)')})"
            mid = (lo + hi) // 2
            return f"(if ((first tag) <? {mid}) then {tree(lo, mid)} else {tree(mid, hi)})"
        return f"(match ({P}::natAt source offset)\n      | Option.none => {none(f'({result} * Nat)')}\n      | Option.some tag => {tree(0, len(arms))})"

    def emit(name, result, body, calls, recursive, mutual, parameters="source : Bytes, fuel : Nat, offset : Nat"):
        if recursive:
            body = f"(match fuel\n    | Nat.zero => {none(f'({result} * Nat)')}\n    | Nat.succ more => {body})"
        defs[name] = {"name": name, "parameters": parameters, "result": f"(Option ({result} * Nat))",
                      "body": body, "mutual": mutual, "recursive": "fuel" if recursive else None}
        needs[name] = {c for c in calls if c} - {name}

    def type_decoder(kind, name, items, mutual):
        result = f"{module}::{name}"
        fuel = "more" if mutual else "fuel"
        calls = set()
        if kind == "inductive":
            arms = []
            for c, fields in items:
                def arm(at, c=c, fields=fields):
                    body, cs = read_all(fields, fuel, at, result, lambda vs, c=c: f"(ctor {result}.{c}{''.join(' ' + v for v in vs)})")
                    calls.update(cs)
                    return body
                arms.append(arm)
            body = choice(arms, result)
        else:
            body, calls = read_all([t for _, t in items], fuel, "offset", result,
                                   lambda vs: f"(record {result} {{" + ", ".join(f"{f} := {v}" for (f, _), v in zip(items, vs)) + "})")
        emit(f"decodeAt{name}", result, body, calls, bool(mutual), mutual)

    def container_decoder(dname, t, mutual):
        fuel = "more" if mutual else "fuel"
        if t["kind"] == "bool":
            arms = [lambda at, c=c: found("Bool", c, at) for c in BOOL]
            emit(dname, "Bool", choice(arms, "Bool"), set(), False, None, "source : Bytes, offset : Nat")
            return
        e = inner(t)
        ety = spelled(e, module)
        if t["kind"] == "option":
            result = f"(Option {ety})"
            arms = {"none": lambda at: found(result, f"(ctor Option.none [{ety}])", at),
                    "some": lambda at: read_all([e], fuel, at, result, lambda vs: f"(ctor Option.some [{ety}] {vs[0]})")[0]}
            _, callee = call(e, fuel, "offset")
            emit(dname, result, choice([arms[c] for c in OPTION], result), {callee}, bool(mutual), mutual)
            return
        if not consumes(e, types):
            raise SystemExit(f"{dname}: a {ety} can be packed in no bytes, so its items would not bound the fuel")
        result = f"(List {ety})"
        items = f"decodeItems{key(t)}"
        head, callee = call(e, "more", "offset")
        cons = (f"(match {head}\n      | Option.none => {none(f'({result} * Nat)')}\n      | Option.some head => "
                f"(match ({items} source more (second head) fewer)\n        | Option.none => {none(f'({result} * Nat)')}\n"
                f"        | Option.some tail => {found(result, '(cons (first head) (first tail))', '(second tail)')}))")
        body = (f"(match count\n      | Nat.zero => {found(result, f'(nil {ety})', 'offset')}\n"
                f"      | Nat.succ fewer => {cons})")
        emit(items, result, body, {callee, items}, True, mutual, "source : Bytes, fuel : Nat, offset : Nat, count : Nat")
        start = (f"(match ({P}::natAt source offset)\n      | Option.none => {none(f'({result} * Nat)')}\n"
                 f"      | Option.some count => ({items} source {fuel} (second count) (first count)))")
        emit(dname, result, start, {items}, bool(mutual), mutual)

    for kind, name, items in types:
        if name in skip:
            continue
        nested = any(name in named_in(t) for t in field_types(kind, items))
        group = f"Decode{name}" if nested else None
        type_decoder(kind, name, items, group)
        order.append(f"decodeAt{name}")
        for dname, t in list(containers.items()):
            if dname not in defs:
                container_decoder(dname, t, group if (nested and t["kind"] in CONTAINER and key(inner(t)) == name) else None)
                if t["kind"] == "list":
                    order.append(f"decodeItems{key(t)}")
                order.append(dname)
    whole = [{"name": f"decode{name}", "parameters": "source : Bytes", "result": f"(Option {module}::{name})", "mutual": None, "recursive": None,
              "body": (f"(let size : Nat := (prim length source : Nat); (match (decodeAt{name} source (size + 1) 0)\n"
                       f"    | Option.none => (ctor Option.none [{module}::{name}])\n"
                       f"    | Option.some read => (if ((second read) =? size) then (ctor Option.some [{module}::{name}] (first read)) else (ctor Option.none [{module}::{name}]))))")}
             for kind, name, items in types if name not in skip]
    return [defs[n] for n in ordered(defs, order, needs)] + whole


# What a packed module writes for each primitive type that is not a choice among constructors (the `codec` mode).
PACKED_WRITER = {"nat": "natPieces", "string": "stringPieces", "bytes": "bytesPieces"}


def encoders(types, module, other, packed):
    """`pieces<T> value after`: the pieces of the packed T ahead of `after`, as the decoders read it (a constructor's
    position then its fields, a structure's fields in order, a list's length then its items), and `encode<T> value`,
    them joined. `packed` names the module that writes the primitives and joins the pieces."""
    P = packed
    skip = skipped(types)
    defs, needs, order, containers = {}, {}, [], {}

    def key(t):
        if t["kind"] in CONTAINER:
            return CONTAINER[t["kind"]] + key(inner(t))
        return PRIMITIVE.get(t["kind"]) or t["member"]["name"].replace(".", "")

    def call(t, x):
        """A function from the term that follows to the term that writes `x`, of type `t`, ahead of it, and the
        encoder of this module it calls."""
        if t["kind"] in PACKED_WRITER:
            return (lambda after: f"({P}::{PACKED_WRITER[t['kind']]} {x} {after})"), None
        if t["kind"] == "bool":
            return (lambda after: f"({P}::natPieces (if {x} then {BOOL.index('true')} else {BOOL.index('false')}) {after})"), None
        if t["kind"] in CONTAINER:
            containers.setdefault(f"pieces{key(t)}", t)
            return (lambda after: f"(pieces{key(t)} {x} {after})"), f"pieces{key(t)}"
        if t["kind"] == "named" and "module" not in t["member"]:
            return (lambda after: f"(pieces{t['member']['name']} {x} {after})"), f"pieces{t['member']['name']}"
        if t["kind"] == "named":
            return (lambda after: f"({other[t['member']['module']]}::pieces{t['member']['name']} {x} {after})"), None
        raise SystemExit(f"no encoder for {json.dumps(t)}")

    def write_all(fields, values):
        """The pieces of `values` (of types `fields`) ahead of `after`, and the encoders called."""
        parts, calls = [], set()
        for t, v in zip(fields, values):
            part, callee = call(t, v)
            parts.append(part)
            calls.add(callee)
        return chain(parts, "after"), calls

    def emit(name, parameters, body, calls, recursive, mutual, result="(List Bytes)"):
        defs[name] = {"name": name, "parameters": f"{parameters}, after : (List Bytes)", "result": result,
                      "body": body, "mutual": mutual, "recursive": recursive}
        needs[name] = {c for c in calls if c} - {name}

    def type_encoder(kind, name, items, mutual):
        q = f"{module}::{name}"
        calls = set()
        if kind == "inductive":
            arms = []
            for i, (c, fields) in enumerate(items):
                binders = [f"a{j}" for j in range(len(fields))]
                written, cs = write_all(fields, binders)
                calls |= cs
                arms.append(f"    | {q}.{c}{''.join(' ' + b for b in binders)} => ({P}::natPieces {i} {written})")
            body = "(match value\n" + "\n".join(arms) + ")"
        else:
            body, calls = write_all([t for _, t in items], [f"(project value {f})" for f, _ in items])
        emit(f"pieces{name}", f"value : {q}", body, calls, "value" if mutual else None, mutual)

    def container_encoder(name, t, mutual):
        e = inner(t)
        ety = spelled(e, module)
        head, callee = call(e, "head" if t["kind"] == "list" else "inner")
        if t["kind"] == "option":
            none_at, some_at = OPTION.index("none"), OPTION.index("some")
            body = (f"(match items\n    | Option.none => ({P}::natPieces {none_at} after)\n"
                    f"    | Option.some inner => ({P}::natPieces {some_at} {head('after')}))")
            emit(name, f"items : (Option {ety})", body, {callee}, "items" if mutual else None, mutual)
            return
        # A list's length goes ahead of its items, so its items are written with their count, in one pass.
        counted = f"counted{key(t)}"
        rest = f"({counted} tail after)"
        body = (f"(match items\n    | List.nil => (0, after)\n"
                f"    | List.cons head tail => (let written : (Nat * (List Bytes)) := {rest}; (((first written) + 1), {head('(second written)')})))")
        emit(counted, f"items : (List {ety})", body, {callee, counted}, "items", mutual, "(Nat * (List Bytes))")
        start = f"(let written : (Nat * (List Bytes)) := ({counted} items after); ({P}::natPieces (first written) (second written)))"
        emit(name, f"items : (List {ety})", start, {counted}, None, mutual)

    for kind, name, items in types:
        if name in skip:
            continue
        nested = any(name in named_in(t) for t in field_types(kind, items))
        group = f"Encode{name}" if nested else None
        type_encoder(kind, name, items, group)
        order.append(f"pieces{name}")
        for pn, t in list(containers.items()):
            if pn not in defs:
                container_encoder(pn, t, group if (nested and key(inner(t)) == name) else None)
                if t["kind"] == "list":
                    order.append(f"counted{key(t)}")
                order.append(pn)
    whole = [{"name": f"encode{name}", "parameters": f"value : {module}::{name}", "result": "Bytes", "mutual": None, "recursive": None,
              "body": f"({P}::join (pieces{name} value (nil Bytes)))"}
             for kind, name, items in types if name not in skip]
    return [defs[n] for n in ordered(defs, order, needs)] + whole


def layout(snapshot, modules):
    """The packed layout of every structure and inductive of `modules` that has a decoder, by qualified name, for a
    host to pack a value as the decoders read it: a structure's fields and an inductive's constructors in declaration order, each
    type with its module named."""
    def qualified(t, module):
        if t["kind"] == "named":
            return {"kind": "named", "member": {"module": t["member"].get("module", module), "name": t["member"]["name"]},
                    "arguments": [qualified(a, module) for a in t["arguments"]]}
        if t["kind"] == "list":
            return {"kind": "list", "element": qualified(t["element"], module)}
        if t["kind"] == "option":
            return {"kind": "option", "value": qualified(t["value"], module)}
        return t
    out = {}
    for module in modules:
        types = datatypes(snapshot, module)
        skip = skipped(types)
        for kind, name, items in types:
            if name in skip:
                continue
            if kind == "structure":
                out[f"{module}::{name}"] = {"fields": [[f, qualified(t, module)] for f, t in items]}
            else:
                out[f"{module}::{name}"] = {"constructors": [[c, [qualified(t, module) for t in ts]] for c, ts in items]}
    return {"schema": LAYOUT_SCHEMA, "bool": list(BOOL), "option": list(OPTION), "types": out}


def policies(snapshot, module):
    """The axiom policy LexLean read for each definition of `module` as it stands, by name: a definition
    generated again keeps it, and tools/verify.sh sets the policy of one that is new or changed."""
    found = [m for m in snapshot["modules"] if m["name"] == module]
    declarations = found[0]["linked_ir"]["semantic"]["declarations"] if found else []
    return {d["name"]: d["axioms"] for d in declarations if d.get("axioms")}


def with_policies(defs, policy):
    return [dict(d, axioms=policy.get(d["name"])) for d in defs]


def main(snapshot_path, mode, *rest):
    snapshot = json.load(open(snapshot_path))
    if mode == "layout":
        out_path, *modules = rest
        open(out_path, "w").write(json.dumps(layout(snapshot, modules), indent=1) + "\n")
        return
    if mode == "printer":
        out_path, *modules = rest
        defs, earlier = [], set()
        for module in modules:
            types = datatypes(snapshot, module)
            defs += printers(types, module, frozenset(earlier))
            earlier |= {(module, name) for kind, name, items in types if name not in skipped(types)}
        names = [d["name"] for d in defs]
        if len(set(names)) != len(names):
            raise SystemExit(f"two printers named {sorted({n for n in names if names.count(n) > 1})}: the modules' types share a name")
        imports = [BITS_MODULE] + [m for m in modules if m != BITS_MODULE] + ["Facets.Text"]
        text = module_text("Facets.Print", imports, "", "\n".join(render(d) for d in with_policies(defs, policies(snapshot, PRINT_MODULE))))
    elif mode == "decoder":
        module, out_module, out_path, *others = rest
        other = dict(o.split("=", 1) for o in others)
        imports = [module, PACKED_MODULE] + sorted(set(other.values()) | set(other))
        defs = with_policies(decoders(datatypes(snapshot, module), module, other), policies(snapshot, out_module))
        text = module_text(out_module, imports, "", "\n".join(render(d) for d in defs))
    elif mode == "codec":
        module, out_module, out_path, packed, *others = rest
        types = datatypes(snapshot, module)
        other = dict(o.split("=", 1) for o in others)
        imports = [module, packed] + sorted(set(other.values()) | set(other))
        made = decoders(types, module, other, packed) + encoders(types, module, other, packed)
        defs = with_policies(made, policies(snapshot, out_module))
        text = module_text(out_module, imports, "", "\n".join(render(d) for d in defs))
    else:
        raise SystemExit(f"{mode}: printer, decoder, codec or layout")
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
