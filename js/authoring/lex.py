"""Small helpers for writing LexLean semantic modules from Python.

LexLean's `match` admits no wildcard arm, so `match` here takes the arms
that matter and fills every other constructor of the type with a default
body, from the constructor tables below. Declarations are written in the
order the generator makes them, which is their dependency order: LexLean
refuses a forward reference.
"""
import json
import os
import pathlib
import subprocess
import sys

_root = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_root.parent / "tools"))
from project import GLOSSARIES, TITLE  # noqa: E402  (the frame every uor-x module carries)
from project import string_literal as string  # noqa: E402,F401  (a LexLean string literal of a text)

CORE = "UorXCore.Syntax::"
# base's Bits, and its Signed: the discriminant of core's Value.adt
BITS = "UorXBase.Bits::"
SIGNED = BITS + "Signed"
JS = "Js.Syntax::"

_fresh = [0]


def fresh(prefix="u"):
    _fresh[0] += 1
    return f"{prefix}{_fresh[0]}"


# constructor name -> field count, in declaration order, for every inductive a
# generated module matches on: the imported ones as LexLean reads them (the
# snapshot of the syntax scope, syntax.lexlean.toml), each one a generator
# declares as it declares it (inductive below)
TABLES = {
    # LexLean's built-in types (its language, not a module: no snapshot declares them)
    "Option": [("none", 0), ("some", 1)],
    "List": [("nil", 0), ("cons", 2)],
    "Bool": [("false", 0), ("true", 0)],
}
SCOPE = "syntax.lexlean.toml"
# where each imported module is read: (member, scope, its name in that
# member's snapshot, the prefix generated modules name its types by)
READ = [("core", "lexlean.toml", "Syntax", CORE), ("js", SCOPE, "Js.Syntax", JS)]


def snapshot(member, scope):
    """LexLean's semantic snapshot of the entrypoints of a member's project scope (tools/lx.sh),
    or the file <member>-<scope>.json in the folder JS_SNAPSHOTS names (authoring/build.sh takes
    each once)"""
    held = os.environ.get("JS_SNAPSHOTS")
    if held:
        return json.loads((pathlib.Path(held) / f"{member}-{scope}.json").read_text())
    return json.loads(subprocess.run(["sh", str(_root.parent / "tools/lx.sh"), member, "--project", scope, "snapshot"],
                                     check=True, capture_output=True, text=True).stdout)


for _member, _scope, _module, _prefix in READ:
    for _m in snapshot(_member, _scope)["modules"]:
        if _m["name"] == _module:
            for _d in _m["linked_ir"]["semantic"]["declarations"]:
                if _d["kind"] == "inductive":
                    TABLES[_prefix + _d["name"]] = [(c["name"], len(c["fields"])) for c in _d["constructors"]]


def match(scrut, typ, arms, default=None):
    """arms: {ctor: (binders list, body)}; others get `default`."""
    out = [f"(match {scrut}"]
    for ctor, n in TABLES[typ]:
        if ctor in arms:
            binders, body = arms[ctor]
            assert len(binders) == n, (typ, ctor, binders)
        else:
            if default is None:
                raise ValueError(f"no arm for {typ}.{ctor}")
            binders, body = [fresh() for _ in range(n)], default
        pat = f"{typ}.{ctor}" + "".join(" " + b for b in binders)
        out.append(f"\n    | {pat} => {body}")
    return "".join(out) + ")"


def let(name, typ, value, body):
    return f"(let {name} : {typ} := {value}; {body})"


def lets(bindings, body):
    for name, typ, value in reversed(bindings):
        body = let(name, typ, value, body)
    return body


def call(f, *args):
    return f"({f}" + "".join(" " + str(a) for a in args) + ")"


def ctor(name, *args):
    return f"(ctor {name}" + "".join(" " + str(a) for a in args) + ")"


def lst(typ, items):
    out = f"(nil {typ})"
    for x in reversed(items):
        out = f"(cons {x} {out})"
    return out


def some(typ, v):
    return f"(ctor Option.some [{typ}] {v})"


def none(typ):
    return f"(ctor Option.none [{typ}])"


def name_switch(key, cases, otherwise):
    """the term `cases` gives the name whose UTF-8 (UorXBase.Bits::bytes) is
    `key`, else `otherwise`: a search of the names in the order compare_bytes
    gives bytes (Python's), one comparison a level"""
    order = sorted(cases, key=str.encode)
    earlier, later = fresh("earlier"), fresh("later")

    def search(lo, hi):
        if lo == hi:
            return otherwise
        mid = (lo + hi) // 2
        o = fresh("order")
        return (f"(let {o} : Ordering := (prim compare_bytes {key} ({BITS}bytes {string(order[mid])}) : Ordering); "
                f"(if (prim equal {o} {earlier} : Bool) then {search(lo, mid)} else "
                f"(if (prim equal {o} {later} : Bool) then {search(mid + 1, hi)} else {cases[order[mid]]})))")
    return lets([(earlier, "Ordering", f"({BITS}earlier)"), (later, "Ordering", f"({BITS}later)")], search(0, len(order)))


def name_in(key, names):
    """whether `key`, a name's UTF-8 (UorXBase.Bits::bytes), is one of `names`"""
    return name_switch(key, {n: "true" for n in names}, "false")


# the name of a natural's Value.adt (nat_value)
NAT_NAME = "nat"


def nat_value(n, name=None):
    """a natural the runtime keeps in a core value (a count, an index, an
    address, a code): Value.adt NAT_NAME with the natural as its unbounded
    discriminant, so it carries no width; name, when given, is a term giving
    NAT_NAME (a module's constant of it), else it is written as a literal"""
    return f'(ctor {CORE}Value.adt {name or string(NAT_NAME)} (record {SIGNED} {{negative := false, magnitude := {n}}}) (nil {CORE}Value))'


def fields(vs, names, body, default):
    """body with names bound to the first items of the list vs, read in one walk (default when vs is shorter)"""
    tails = [vs] + [f"{name}Rest" for name in names]
    for name, here, tail in reversed(list(zip(names, tails, tails[1:]))):
        body = match(here, "List", {"cons": ([name, tail], body)}, default=default)
    return body


# The js scope whose axiom policies a regenerated module keeps (lexlean.toml:
# every module under src/, as it stands before regenerating)
POLICY_SCOPE = "lexlean.toml"


def policies(module):
    """The axiom policy LexLean read for each definition of `module` as it
    stands, by name: a definition generated again keeps it, and
    tools/verify.sh sets the policy of one that is new or changed"""
    found = [m for m in snapshot("js", POLICY_SCOPE)["modules"] if m["name"] == module and "origin" not in m]
    declarations = found[0]["linked_ir"]["semantic"]["declarations"] if found else []
    return {d["name"]: d["axioms"] for d in declarations if d.get("axioms")}


# the module being generated (generating) and its definitions' policies
_writing = {"module": None, "policies": {}}


def generating(module):
    """Begin generating `module`: its definitions keep the policies they hold"""
    _writing["module"] = module
    _writing["policies"] = policies(module)


def definition(name, params, result, body, recursive=None):
    """A definition; its axiom policy, the last member as tools/axioms.mjs
    reads and writes it, is the one it holds in the module being generated"""
    axioms = _writing["policies"].get(name)
    ps = ", ".join(f"{n} : {t}" for n, t in params)
    s = f"definition{{\n  name: {name},\n  parameters: [{ps}],\n  result: {result},\n  body: {body}"
    if recursive:
        s += f",\n  recursive_argument: {recursive}"
    if axioms:
        s += f",\n  axioms: [{', '.join(axioms)}]"
    return s + "\n}\n"


def inductive(name, ctors):
    TABLES[name] = [(c, len(fs)) for c, fs in ctors]
    cs = ",\n".join(f"    {{name: {c}, fields: [{', '.join(fs)}]}}" for c, fs in ctors)
    return f"inductive{{\n  name: {name},\n  type_parameters: [],\n  parameters: [],\n  constructors: [\n{cs}\n  ]\n}}\n"


def structure(name, fields):
    fs = ",\n".join(f"    {{name: {n}, type: {t}}}" for n, t in fields)
    return f"structure{{\n  name: {name},\n  type_parameters: [],\n  parameters: [],\n  fields: [\n{fs}\n  ]\n}}\n"


def module(name, imports, decls):
    assert name == _writing["module"], f"{name} is written while generating {_writing['module']}"
    head = f"\\begin{{lexlean}}{{{name}}}\n" + GLOSSARIES
    head += "".join(f"\\importmodule{{{m}}}\n" for m in imports)
    head += f"\\title{{{TITLE}}}\n\\begin{{semanticmodule}}\n"
    return head + "\n".join(decls) + "\\end{semanticmodule}\n\\end{lexlean}\n"
