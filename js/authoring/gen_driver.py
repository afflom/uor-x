"""Generate src/Js/Driver.lex.tex: run a script through core and say what happened.

    python3 authoring/gen_driver.py
"""
import pathlib
from lex import *  # noqa

ROOT = pathlib.Path(__file__).resolve().parent.parent
C = CORE
O = C + "Outcome"
TABLES[O] = [("running", 1), ("returned", 1), ("raised", 1), ("effect", 3), ("native", 2), ("ub", 1), ("undefined", 1),
             ("unlinked", 1), ("aborted", 0), ("exhausted", 0)]
R = "Js.Runtime::"


def join(*parts):
    out = parts[-1]
    for part in reversed(parts[:-1]):
        out = f"(Js.Syntax::textAppend {part} {out})"
    return out


decls = [
    definition("valueText", [("v", C + "Value")], "String",
               f"(if (({R}kindOf v) =? (Js.Constants::kindString)) then (Js.Values::unitsText ({R}codesOf v)) else \"a value that is not a string\")"),
    definition("outcomeText", [("o", O)], "String", match("o", O, {
        "running": (["s"], '"running"'),
        "returned": (["v"], "(valueText v)"),
        "raised": (["v"], join('"uncaught "', "(valueText v)")),
        "effect": (["op", "args", "st"], join('"effect "', "op", '" "', f"(valueText (match args\n      | List.nil => (ctor {C}Value.unit)\n      | List.cons h t => ({R}nthOr ({R}tupleOf h) 0)))")),
        "native": (["r", "c"], join('"native "', "(project c name)")),
        "ub": (["why"], join('"ub "', "why")),
        "undefined": (["what"], join('"undefined "', "what")),
        "unlinked": (["path"], join('"unlinked "', "path")),
        "aborted": ([], '"aborted"'),
        "exhausted": ([], '"exhausted"')})),
    # Core stops at each native call (Outcome.native); drive answers it with
    # Js.Runtime::step and runs on, at most `rounds` times.
    definition("drive", [("rounds", "Nat"), ("program", f"{C}Program"), ("outcome", O)], O,
               f"(match rounds\n    | Nat.zero => " + match("outcome", O, {"native": (["r", "c"], f"(ctor {O}.exhausted)")}, default="outcome")
               + "\n    | Nat.succ rest => " + match("outcome", O, {
                   "native": (["r", "c"], f"(drive rest program (UorXCore.Eval::resumeNative (project c fuel) program r c ({R}step c)))")}, default="outcome") + ")",
               recursive="rounds"),
    # one step, a native call answered within it
    definition("stepOnce", [("program", f"{C}Program"), ("store", f"{C}Store")], O,
               lets([("o", O, "(UorXCore.Eval::stepStore program store)")], match("o", O, {
                   "native": (["r", "c"], f"(UorXCore.Eval::nativeAnswer r c ({R}step c))")}, default="o"))),
    definition("runScript", [("fuel", "Nat"), ("script", "Js.Syntax::Script")], O,
               lets([("program", f"{C}Program", "(Js.Lower::lowerScript script)")],
                    f"(drive fuel program (UorXCore.Eval::run fuel program \"js/main\" (nil {C}Value)))")),
    definition("runText", [("fuel", "Nat"), ("script", "Js.Syntax::Script")], "String",
               "(outcomeText (runScript fuel script))"),
    # A unit stops with Outcome.effect "uor.load" [path] at its first call of
    # a prelude body: the host answers with the library object of that path
    # (Js.Library) and the run goes on in the program that now holds it
    # (continueLoad). A host call (Outcome.effect "js", or "js.prelude" once
    # the prelude has run) goes on with the host's answer (resumeHost).
    definition("continueLoad", [("fuel", "Nat"), ("program", f"{C}Program"), ("store", f"{C}Store")], O,
               "(drive fuel program (UorXCore.Eval::continueWith fuel program store))"),
    definition("resumeHost", [("fuel", "Nat"), ("program", f"{C}Program"), ("store", f"{C}Store"), ("value", f"{C}Value")], O,
               "(drive fuel program (UorXCore.Eval::resumeEffect fuel program store value))"),
    # The store of a "js.prelude" stop is the same for every unit: the host
    # keeps it once, and a unit starts there with its own js/main.
    definition("withMain", [("store", f"{C}Store"), ("main", f"{C}Body")], f"{C}Store",
               match("(project store frames)", "List", {"nil": ([], "store"),
                     "cons": (["f", "t"], f"(record {C}Store {{frames := (cons (record {C}Frame {{body := main, block := (project f block), statement := (project f statement), locals := (project f locals), destination := (project f destination), target := (project f target), unwind := (project f unwind), onReturn := (project f onReturn), context := (project f context), caller := (project f caller)}}) t), heap := (project store heap), state := (project store state)}})")})),
    definition("fromCheckpoint", [("fuel", "Nat"), ("program", f"{C}Program"), ("checkpoint", f"{C}Store"), ("script", "Js.Syntax::Script")], O,
               f"(resumeHost fuel program (withMain checkpoint (Js.Lower::programMain script)) (ctor {C}Value.unit))"),
]
out = ROOT / "src/Js/Driver.lex.tex"
out.write_text(module("Js.Driver", ["Js.Constants", "UorXCore.Syntax", "UorXCore.Eval", "Js.Syntax", "Js.Values", "Js.Lower", "Js.Runtime"], decls))
print("wrote", out)
