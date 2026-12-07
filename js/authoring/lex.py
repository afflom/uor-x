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

_ax = pathlib.Path(__file__).resolve().parent / "axioms.json"
_root = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_root.parent / "tools"))
from project import TITLE  # noqa: E402  (the title every uor-x module carries)
from project import string_literal as string  # noqa: E402,F401  (a LexLean string literal of a text)

CORE = "UorXCore.Syntax::"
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
    or the file JS_SNAPSHOT_<MEMBER> names (authoring/build.sh takes each once)"""
    held = os.environ.get(f"JS_SNAPSHOT_{member.upper()}")
    if held:
        return json.loads(pathlib.Path(held).read_text())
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


def nat_value(n):
    """a natural the runtime keeps in a core value (a count, an index, an
    address, a code): Value.adt "nat" with the natural as its unbounded
    discriminant, so it carries no width"""
    return f'(ctor {CORE}Value.adt "nat" (record {CORE}Signed {{negative := false, magnitude := {n}}}) (nil {CORE}Value))'


# definition name -> axioms the verifier observes, which a definition must
# declare; written by harness/runner/axioms.sh from Lean
AXIOMS = json.loads(_ax.read_text()) if _ax.exists() else {}


def definition(name, params, result, body, recursive=None, axioms=None):
    axioms = axioms or AXIOMS.get(name)
    ps = ", ".join(f"{n} : {t}" for n, t in params)
    s = f"definition{{\n  name: {name},\n  parameters: [{ps}],\n  result: {result},\n  body: {body}"
    if axioms:
        s += f",\n  axioms: [{', '.join(axioms)}]"
    if recursive:
        s += f",\n  recursive_argument: {recursive}"
    return s + "\n}\n"


def inductive(name, ctors):
    TABLES[name] = [(c, len(fs)) for c, fs in ctors]
    cs = ",\n".join(f"    {{name: {c}, fields: [{', '.join(fs)}]}}" for c, fs in ctors)
    return f"inductive{{\n  name: {name},\n  type_parameters: [],\n  parameters: [],\n  constructors: [\n{cs}\n  ]\n}}\n"


def structure(name, fields):
    fs = ",\n".join(f"    {{name: {n}, type: {t}}}" for n, t in fields)
    return f"structure{{\n  name: {name},\n  type_parameters: [],\n  parameters: [],\n  fields: [\n{fs}\n  ]\n}}\n"


def module(name, imports, decls):
    head = f"\\begin{{lexlean}}{{{name}}}\n\\useglossary{{lexlean.std.bool@1.2.0}}\n\\useglossary{{lexlean.std.nat@1.2.0}}\n"
    head += "".join(f"\\importmodule{{{m}}}\n" for m in imports)
    head += f"\\title{{{TITLE}}}\n\\begin{{semanticmodule}}\n"
    return head + "\n".join(decls) + "\\end{semanticmodule}\n\\end{lexlean}\n"
