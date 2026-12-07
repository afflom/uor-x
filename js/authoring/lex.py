"""Small helpers for writing LexLean semantic modules from Python.

LexLean's `match` admits no wildcard arm, so `match` here takes the arms
that matter and fills every other constructor of the type with a default
body. The constructor tables below mirror the inductives of core's
`Syntax` module and of `Js.Syntax`; `check_tables` compares them with the
sources so a change to either is caught when the module is regenerated.
"""
import json
import pathlib

_ax = pathlib.Path(__file__).resolve().parent / "axioms.json"

CORE = "UorXCore.Syntax::"
JS = "Js.Syntax::"

_fresh = [0]


def fresh(prefix="u"):
    _fresh[0] += 1
    return f"{prefix}{_fresh[0]}"


# constructor name -> field count, in declaration order
TABLES = {
    CORE + "Value": [("int", 3), ("boolean", 1), ("character", 1), ("unit", 0), ("tuple", 1), ("adt", 3),
                     ("pointer", 2), ("reference", 1), ("function", 1), ("closure", 2), ("text", 1), ("uninit", 0)],
    CORE + "Root": [("local", 2), ("heap", 1)],
    CORE + "Native": [("done", 2), ("resume", 1), ("raised", 2), ("stop", 1)],
    "Option": [("none", 0), ("some", 1)],
    "List": [("nil", 0), ("cons", 2)],
    "Bool": [("false", 0), ("true", 0)],
    JS + "Ref": [("local", 1), ("capture", 1), ("global", 1)],
    JS + "Target": [("binding", 1), ("member", 2), ("index", 2), ("unsupported", 1)],
    JS + "Key": [("static", 1), ("computed", 1)],
    JS + "Capture": [("fromSlot", 1), ("fromCapture", 1)],
    JS + "UnaryOp": [(n, 0) for n in "neg plus logicalNot bitNot typeOf void".split()],
    JS + "LogicalOp": [(n, 0) for n in "conjunction disjunction coalesce".split()],
    JS + "UpdateOp": [("increment", 0), ("decrement", 0)],
    JS + "BinaryOp": [(n, 0) for n in ("add sub mul div rem exp looseEq looseNe strictEq strictNe lt le gt ge "
                                       "bitAnd bitOr bitXor shl shr ushr instanceOf hasIn").split()],
    JS + "Node": [
        ("numberLit", 1), ("textLit", 1), ("stringLit", 1), ("boolLit", 1), ("nullLit", 0), ("thisLit", 0),
        ("read", 1), ("typeofGlobal", 1), ("arrayLit", 1), ("objectLit", 1), ("functionLit", 1),
        ("unary", 2), ("binary", 3), ("logical", 3), ("conditional", 3), ("assign", 3),
        ("update", 3), ("deleteProp", 1), ("member", 2), ("index", 2), ("call", 2),
        ("callMember", 3), ("construct", 2), ("sequence", 1), ("exprStmt", 1), ("blockStmt", 1),
        ("emptyStmt", 0), ("ifStmt", 3), ("whileStmt", 2), ("doWhileStmt", 2), ("forStmt", 4),
        ("forInStmt", 3), ("returnStmt", 1), ("breakStmt", 1), ("continueStmt", 1), ("throwStmt", 1),
        ("tryStmt", 4), ("switchStmt", 2), ("labeledStmt", 2), ("unsupported", 1)],
}


def owner_ref(typ):
    """`Option` -> `Option`, `Syntax::Value` -> `Syntax::Value`."""
    return typ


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


def string(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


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
    cs = ",\n".join(f"    {{name: {c}, fields: [{', '.join(fs)}]}}" for c, fs in ctors)
    return f"inductive{{\n  name: {name},\n  type_parameters: [],\n  parameters: [],\n  constructors: [\n{cs}\n  ]\n}}\n"


def structure(name, fields):
    fs = ",\n".join(f"    {{name: {n}, type: {t}}}" for n, t in fields)
    return f"structure{{\n  name: {name},\n  type_parameters: [],\n  parameters: [],\n  fields: [\n{fs}\n  ]\n}}\n"


def ordered(decls):
    """Declarations in an order where each refers only to earlier ones
    (LexLean has no forward references), otherwise keeping the given order."""
    names = [word_at(d, d.index("name: ") + len("name: ")) for d in decls]
    index = {n: i for i, n in enumerate(names)}
    tokens = [set(identifiers(d)) for d in decls]
    deps = [{index[t] for t in toks if t in index and index[t] != i} for i, toks in enumerate(tokens)]
    out, placed, visiting = [], set(), set()

    def visit(i):
        if i in placed:
            return
        if i in visiting:
            raise SystemExit(f"cyclic declarations through {names[i]}")
        visiting.add(i)
        for j in sorted(deps[i]):
            visit(j)
        visiting.discard(i)
        placed.add(i)
        out.append(decls[i])
    for i in range(len(decls)):
        visit(i)
    return out


def constants(text):
    """Expand each @name to the Js.Constants definition of that name; the
    numbers a module depends on are written only in gen_constants.py. A
    reference is @ then a lower-case letter and letters or digits, not
    preceded by a word character, a dot or another @."""
    from gen_constants import VALUE
    out, i = [], 0
    while True:
        at = text.find("@", i)
        if at < 0:
            out.append(text[i:])
            return "".join(out)
        before = text[at - 1] if at > 0 else ""
        start = at + 1
        if (before and (is_word(before) or before in ".@")) or not (start < len(text) and "a" <= text[start] <= "z"):
            out.append(text[i:start])
            i = start
            continue
        end = start
        while end < len(text) and (text[end].isascii() and text[end].isalnum()):
            end += 1
        name = text[start:end]
        if end < len(text) and is_word(text[end]):
            out.append(text[i:end])
            i = end
            continue
        if name not in VALUE:
            raise SystemExit(f"@{name} is not a constant of gen_constants.py")
        out.append(text[i:at] + f"(Js.Constants::{name})")
        i = end


def module(name, imports, decls, expand=True):
    """expand=False for a module of printed data, whose text names no constant"""
    decls = [constants(d) if expand else d for d in ordered(decls)]
    if name != "Js.Constants" and any("(Js.Constants::" in d for d in decls) and "Js.Constants" not in imports:
        imports = ["Js.Constants"] + list(imports)
    head = f"\\begin{{lexlean}}{{{name}}}\n\\useglossary{{lexlean.std.bool@1.2.0}}\n\\useglossary{{lexlean.std.nat@1.2.0}}\n"
    head += "".join(f"\\importmodule{{{m}}}\n" for m in imports)
    # a title must be a phrase of the glossaries in use; the std glossaries
    # offer this one
    head += "\\title{Natural number addition}\n\\begin{semanticmodule}\n"
    return head + "\n".join(decls) + "\\end{semanticmodule}\n\\end{lexlean}\n"


def check_tables(core_syntax, js_syntax):
    """Compare TABLES with the inductives declared in the two sources."""
    for prefix, path in ((CORE, core_syntax), (JS, js_syntax)):
        text = pathlib.Path(path).read_text()
        for name, body in inductives(text):
            typ = prefix + name
            if typ not in TABLES:
                continue
            found = [(c, 0 if not f.strip() else len(split_fields(f))) for c, f in constructors(body)]
            if found != TABLES[typ]:
                raise SystemExit(f"constructor table of {typ} is stale:\n {found}\n {TABLES[typ]}")


# scanning LexLean text: words, and the inductives and constructors it declares
def is_word(ch):
    return ch == "_" or (ch.isascii() and ch.isalnum())


def word_at(text, i):
    """the word (letters, digits, _) that starts at i"""
    end = i
    while end < len(text) and is_word(text[end]):
        end += 1
    return text[i:end]


def identifiers(text):
    """every word of text that begins with a letter or _"""
    out, i = [], 0
    while i < len(text):
        if is_word(text[i]):
            w = word_at(text, i)
            if not w[0].isdigit():
                out.append(w)
            i += len(w)
        else:
            i += 1
    return out


def inductives(text):
    """(name, body) of each `inductive{ name: N, ... }` block; the block ends
    at the first line that is just }"""
    out, i = [], 0
    while (i := text.find("inductive{", i)) >= 0:
        n = text.index("name: ", i) + len("name: ")
        end = text.index("\n}\n", n)
        name = word_at(text, n)
        out.append((name, text[n + len(name):end]))
        i = end
    return out


def constructors(body):
    """(name, fields text) of each `{name: C, fields: [...]}` in body"""
    out, i = [], 0
    while (i := body.find("{name: ", i)) >= 0:
        name = word_at(body, i + len("{name: "))
        f = body.index("fields: [", i) + len("fields: [")
        depth, j = 1, f
        while depth:
            depth += {"[": 1, "]": -1}.get(body[j], 0)
            j += 1
        out.append((name, body[f:j - 1]))
        i = j
    return out


def split_fields(f):
    depth, parts, cur = 0, [], ""
    for ch in f:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == "," and depth == 0:
            parts.append(cur)
            cur = ""
        else:
            cur += ch
    parts.append(cur)
    return [p for p in parts if p.strip()]
