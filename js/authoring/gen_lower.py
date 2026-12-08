"""Generate src/Js/Lower.lex.tex: the lowering of JS syntax into core.

    python3 authoring/gen_lower.py

The lowering is one fuelled function `go` over a task, threading a lowering
state (the blocks emitted so far, the open block, fresh block and local
counters). Every child of a node has a smaller index than the node (the
front end writes nodes in post order), so fuel proportional to the node
count bounds the depth of `go` (loweringFuel derives the factor from the
task table); running out emits an `other` statement rather than failing, so
lowering is total.

Frame layout of every lowered JS function (arity 3):
  local 0  return place
  local 1  the closure's captures (a tuple of heap cells)
  local 2  this
  local 3  the arguments (a tuple of values)
  local 4+s  binding s of the function (a value, or a heap cell holding the
             value when an inner function captures it)
  beyond   temporaries
"""
import json
import pathlib
import subprocess
from lex import *  # noqa
from gen_constants import VALUE

generating("Js.Lower")

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent

C = CORE
J = JS
B = "UorXCore.Bits::"
Place = C + "Place"
Operand = C + "Operand"
Value = C + "Value"
Statement = C + "Statement"
Block = C + "Block"
Term = C + "Terminator"
Rvalue = C + "Rvalue"
LState = "LState"
# the fixed locals of a lowered function's frame, before its bindings (the
# frame layout above)
FIXED_LOCALS = ["return", "captures", "this", "arguments"]
BASE = len(FIXED_LOCALS)

decls = []
D = decls.append

# ------------------------------------------------------------------ types --

D(structure("Emitted", [("index", "Nat"), ("block", Block)]))
D(structure("LState", [("done", "(List Emitted)"), ("cur", "Nat"), ("stmts", f"(List {Statement})"),
                       ("catchAt", f"(Option {Place})"), ("nextBlock", "Nat"), ("nextTemp", "Nat"), ("maxTemp", "Nat")]))
D(inductive("Frame", [("target", ["(List String)", "Nat", "(Option Nat)", "Bool"]),
                      ("finalizer", ["(List Nat)"]),
                      ("handler", ["Nat", "Nat"])]))
D(structure("JumpTo", [("block", "Nat"), ("depth", "Nat")]))

D(definition("place", [("n", "Nat")], Place, f"(record {Place} {{base := n, projection := (nil {C}Proj)}})"))
D(definition("readOf", [("p", Place)], Operand,
             match("(project p projection)", "List", {"nil": ([], f"(ctor {C}Operand.local (project p base))"),
                                                      "cons": (["step", "rest"], f"(ctor {C}Operand.copy p)")})))
D(inductive("Loc", [("place", [Place]), ("global", ["String"]), ("property", ["Nat", Operand]),
                    ("invalid", ["String"])]))

# ---------------------------------------------------------- small helpers --

TOP = "Syntax::"
SIGNED0 = f"(record {C}Signed {{negative := false, magnitude := 0}})"


def place(n):
    return f"(place {n})"


def copy(p):
    return ctor(C + "Operand.copy", p)


def local(n):
    return ctor(C + "Operand.local", n)


def read(p):
    """the operand that reads the place `p`, a term: a local when `p` has no projection"""
    return f"(readOf {p})"


def const(v):
    return ctor(C + "Operand.value", v)


def rv_value(op):
    return ctor(C + "Rvalue.value", op)


UNDEF = ctor(C + "Value.unit")
# a binary64 operation of core (Float's), its operator and operands to follow
FLOAT_BINARY = f"(ctor {C}Rvalue.floatBinary (Js.Constants::exponentBits) (Js.Constants::fractionBits)"
D(inductive("Task", [
    ("expr", ["Nat", "Nat"]),               # node, destination local
    ("each", ["(List Nat)", "Nat", "Bool"]),  # nodes evaluated in order into one destination, the last's value used or not
    ("effect", ["Nat", "Nat"]),              # node evaluated for its effects alone, a scratch local
    ("exprs", ["(List Nat)", "Nat", "(List Bool)"]),  # nodes into consecutive locals from the second field, but those direct (directOf)
    ("stmt", ["Nat", "(List String)"]),      # statement with the labels directly on it
    ("stmts", ["(List Nat)"]),
    ("finallyRun", ["Nat"]),                 # inline the finalizers of the top n frames
    ("switchTests", [f"(List {J}Case)", "Nat", "Nat", "Nat"]),   # cases, index, discriminant, first body block
    ("switchBodies", [f"(List {J}Case)", "Nat", "Nat", "Nat", "(List String)"]),  # cases, block, count left, exit, labels
    ("prepare", [J + "Target"]),             # evaluate a target's object and key into two fresh locals
    ("props", [f"(List {J}Property)", "Nat"]),  # property values into consecutive locals
]))
D(definition("derefPlace", [("n", "Nat")], Place,
             f"(record {Place} {{base := n, projection := (cons (ctor {C}Proj.deref) (nil {C}Proj))}})"))
D(definition("capturePlace", [("i", "Nat")], Place,
             f"(record {Place} {{base := 1, projection := (cons (ctor {C}Proj.field i) (cons (ctor {C}Proj.deref) (nil {C}Proj)))}})"))
D(definition("captureCell", [("i", "Nat")], Place,
             f"(record {Place} {{base := 1, projection := (cons (ctor {C}Proj.field i) (nil {C}Proj))}})"))
D(definition("textValue", [("units", "(List Nat)")], Value, "(Js.Values::stringOf units)"))
D(definition("nullValue", [], Value, f"(ctor {C}Value.adt \"null\" {SIGNED0} (nil {Value}))"))
D(definition("numberValue", [("bits", "Nat")], Value, f"(ctor {C}Value.int (Js.Constants::numberBits) false bits)"))
# the decimal digit glyphs, a digit's value its place among them
DIGITS = [chr(VALUE["codeZero"] + d) for d in range(VALUE["decimalBase"])]
natDigit = string(DIGITS[-1])
for d in reversed(range(len(DIGITS) - 1)):
    natDigit = f"(if (d =? {d}) then {string(DIGITS[d])} else {natDigit})"
D(definition("natDigit", [("d", "Nat")], "String", natDigit))
D(definition("natDecimalFrom", [("fuel", "Nat"), ("value", "Nat")], "String",
             "(match fuel\n    | Nat.zero => \"\"\n    | Nat.succ r => (if (value <? (Js.Constants::decimalBase)) then (natDigit value) else (Js.Syntax::textAppend (natDecimalFrom r (prim quotient value (Js.Constants::decimalBase) 0 : Nat)) (natDigit (prim remainder value (Js.Constants::decimalBase) 0 : Nat)))))",
             recursive="fuel"))
D(definition("natDecimal", [("value", "Nat")], "String", "(natDecimalFrom (value + 1) value)"))
# a script's own functions are named js/<ns>f<i>: ns is "" for a program and
# "p" for the prelude (see lowerScript and lowerLibrary)
D(definition("functionPath", [("ns", "String"), ("index", "Nat")], "String",
             "(Js.Syntax::textAppend \"js/\" (Js.Syntax::textAppend ns (Js.Syntax::textAppend \"f\" (natDecimal index))))"))

# lists
D(definition("nthNode", [("nodes", f"(List {J}Node)"), ("index", "Nat")], f"(Option {J}Node)",
             match("nodes", "List", {"nil": ([], none(J + "Node")),
                                      "cons": (["h", "t"], f"(if (index =? 0) then {some(J + 'Node', 'h')} else (nthNode t (prim subtract index 1 : Nat)))")}),
             recursive="nodes"))
D(definition("nthFunction", [("fns", f"(List {J}Function)"), ("index", "Nat")], f"(Option {J}Function)",
             match("fns", "List", {"nil": ([], none(J + "Function")),
                                    "cons": (["h", "t"], f"(if (index =? 0) then {some(J + 'Function', 'h')} else (nthFunction t (prim subtract index 1 : Nat)))")}),
             recursive="fns"))
D(definition("reverseOnto", [("items", f"(List {Statement})"), ("acc", f"(List {Statement})")], f"(List {Statement})",
             match("items", "List", {"nil": ([], "acc"), "cons": (["h", "t"], "(reverseOnto t (cons h acc))")}),
             recursive="items"))
# the blocks emitted, the open one ended with `term`
SEALED = "done := (cons (record Emitted {index := (project st cur), block := (record " + Block + " {statements := (reverseOnto (project st stmts) (nil " + Statement + ")), terminator := term, catch := (project st catchAt)})}) (project st done))"
D(definition("seal", [("st", LState), ("term", Term)], LState,
             f"(record LState {{{SEALED}, cur := (project st cur), stmts := (nil {Statement}), catchAt := (ctor Option.none [{Place}]), nextBlock := (project st nextBlock), nextTemp := (project st nextTemp), maxTemp := (project st maxTemp)}})"))
# seal the open block, then open block b: one state, not seal's and open's
D(definition("sealOpen", [("st", LState), ("term", Term), ("b", "Nat")], LState,
             f"(record LState {{{SEALED}, cur := b, stmts := (nil {Statement}), catchAt := (ctor Option.none [{Place}]), nextBlock := (project st nextBlock), nextTemp := (project st nextTemp), maxTemp := (project st maxTemp)}})"))
D(definition("jumpOpen", [("st", LState), ("target", "Nat"), ("b", "Nat")], LState, f"(sealOpen st (ctor {C}Terminator.jump target) b)"))
# seal the open block, then open a fresh one (the next)
D(definition("sealNext", [("st", LState), ("term", Term)], LState,
             f"(record LState {{{SEALED}, cur := (project st nextBlock), stmts := (nil {Statement}), catchAt := (ctor Option.none [{Place}]), nextBlock := ((project st nextBlock) + 1), nextTemp := (project st nextTemp), maxTemp := (project st maxTemp)}})"))
D(definition("branch", [("st", LState), ("test", "Nat"), ("yes", "Nat"), ("no", "Nat")], LState,
             f"(seal st (ctor {C}Terminator.switch {local('test')} (cons (record {C}Arm {{value := 1, target := yes}}) (nil {C}Arm)) no))"))
# Indexed collections as Braun trees, as core's heap (Eval's Cells) is: index
# 0 at the root, an odd index i in the left subtree at (i-1)/2, an even one in
# the right at i/2-1. `<get>` and `<set>` read and write as core's cellsGet and
# cellsSet do (set places an item at the leaf one past the last index), so the
# guest runs each as one step (app/host/program.mjs JETS); `<fill>`, when
# named, sets a list's items in order from `index` on.
BRAUN = "(UorXCore.Eval::braunBranches)"


def braun_tree(tree, item, get, set_, fill=None):
    leaf, branch = f"(ctor {tree}.leaf)", f"{tree}.branch"
    odd = f"(prim quotient index {BRAUN} 0 : Nat)"
    even = f"(prim subtract (prim quotient index {BRAUN} 0 : Nat) 1 : Nat)"
    is_odd = f"((prim remainder index {BRAUN} 0 : Nat) =? 1)"
    D(inductive(tree, [("leaf", []), ("branch", [item, tree, tree])]))
    D(definition(get, [("tree", tree), ("index", "Nat")], f"(Option {item})",
                 match("tree", tree, {"leaf": ([], none(item)),
                                      "branch": (["x", "l", "r"], f"(if (index =? 0) then {some(item, 'x')} else (if {is_odd} then ({get} l {odd}) else ({get} r {even})))")}),
                 recursive="tree"))
    D(definition(set_, [("tree", tree), ("index", "Nat"), ("value", item)], tree,
                 match("tree", tree, {"leaf": ([], f"(if (index =? 0) then (ctor {branch} value {leaf} {leaf}) else {leaf})"),
                                      "branch": (["x", "l", "r"], f"(if (index =? 0) then (ctor {branch} value l r) else (if {is_odd} then (ctor {branch} x ({set_} l {odd} value) r) else (ctor {branch} x l ({set_} r {even} value))))")}),
                 recursive="tree"))
    if fill is None:
        return
    D(definition(fill, [("tree", tree), ("items", f"(List {item})"), ("index", "Nat")], tree,
                 match("items", "List", {"nil": ([], "tree"), "cons": (["h", "t"], f"({fill} ({set_} tree index h) t (index + 1))")}),
                 recursive="items"))


# The arena's nodes and functions, so that a node is found in O(log n) and
# lowering a script is O(n log n), not O(n^2).
braun_tree("NodeTree", J + "Node", "treeNode", "setNode", "fillNodes")
braun_tree("FunctionTree", J + "Function", "treeFunction", "setFunction", "fillFunctions")
# captured: the bindings of the function being lowered that an inner function
# captures, as a set of slots (capturedSlots), so that a binding's place is
# found in one step, not a walk of the bindings
# stable: the script's global functions a call may enter by path (see
# stableFunctions), none for a library object
D(structure("Stable", [("name", "String"), ("function", "Nat")]))
D(structure("Arena", [("nodes", "NodeTree"), ("functions", "FunctionTree"), ("entry", "Nat"), ("resultSlot", "(Option Nat)"), ("size", "Nat"), ("captured", "Nat"), ("stable", "(List Stable)")]))
for nm, T in (("countNats", "Nat"), ("countNodes", J + "Node"), ("countBindings", J + "Binding"),
              ("countCaptures", J + "Capture"), ("countFrames", "Frame"),
              ("countCases", J + "Case")):
    D(definition(nm, [("items", f"(List {T})")], "Nat",
                 match("items", "List", {"nil": ([], "0"), "cons": (["h", "t"], f"(({nm} t) + 1)")}), recursive="items"))
D(definition("containsLabel", [("labels", "(List String)"), ("label", "String")], "Bool",
             match("labels", "List", {"nil": ([], "false"),
                                       "cons": (["h", "t"], "(if (prim equal h label : Bool) then true else (containsLabel t label))")}),
             recursive="labels"))

# bindings
# a set of slots as a natural: slot s is in it when its binary digit s is 1
D(definition("capturedSlots", [("bs", f"(List {J}Binding)"), ("slot", "Nat")], "Nat",
             match("bs", "List", {"nil": ([], "0"),
                                   "cons": (["h", "t"], f"((if (project h captured) then ({B}pow2 slot) else 0) + (capturedSlots t (slot + 1)))")}),
             recursive="bs"))
D(definition("isCaptured", [("script", "Arena"), ("slot", "Nat")], "Bool",
             f"((prim remainder (prim quotient (project script captured) ({B}pow2 slot) 0 : Nat) ({B}binaryRadix) 0 : Nat) =? 1)"))
D(definition("slotPlace", [("script", "Arena"), ("slot", "Nat")], Place,
             f"(if (isCaptured script slot) then (derefPlace ({BASE} + slot)) else (place ({BASE} + slot)))"))
D(definition("refLoc", [("script", "Arena"), ("rf", J + "Ref")], "Loc",
             match("rf", J + "Ref", {
                 "local": (["slot"], "(ctor Loc.place (slotPlace script slot))"),
                 "capture": (["i"], "(ctor Loc.place (capturePlace i))"),
                 "global": (["name"], "(ctor Loc.global name)")})))

# state
D(definition("emit", [("st", LState), ("s", Statement)], LState,
             "(record LState {done := (project st done), cur := (project st cur), stmts := (cons s (project st stmts)), catchAt := (project st catchAt), nextBlock := (project st nextBlock), nextTemp := (project st nextTemp), maxTemp := (project st maxTemp)})"))
D(definition("assign", [("st", LState), ("p", Place), ("rv", Rvalue)], LState,
             f"(emit st (ctor {C}Statement.assign p rv))"))
D(definition("openAt", [("st", LState), ("b", "Nat"), ("c", f"(Option {Place})")], LState,
             f"(record LState {{done := (project st done), cur := b, stmts := (nil {Statement}), catchAt := c, nextBlock := (project st nextBlock), nextTemp := (project st nextTemp), maxTemp := (project st maxTemp)}})"))
D(definition("open", [("st", LState), ("b", "Nat")], LState, f"(openAt st b (ctor Option.none [{Place}]))"))
D(definition("blocks", [("st", LState), ("k", "Nat")], LState,
             "(record LState {done := (project st done), cur := (project st cur), stmts := (project st stmts), catchAt := (project st catchAt), nextBlock := ((project st nextBlock) + k), nextTemp := (project st nextTemp), maxTemp := (project st maxTemp)})"))
D(definition("temps", [("st", LState), ("k", "Nat")], LState,
             "(record LState {done := (project st done), cur := (project st cur), stmts := (project st stmts), catchAt := (project st catchAt), nextBlock := (project st nextBlock), nextTemp := ((project st nextTemp) + k), maxTemp := (project st maxTemp)})"))
# the locals the function has used so far: nextTemp only grows between two
# withTemp, so the most it has been is maxTemp or what it is now
D(definition("tempsUsed", [("st", LState)], "Nat",
             "(if ((project st maxTemp) <? (project st nextTemp)) then (project st nextTemp) else (project st maxTemp))"))
# a statement's temporaries are dead once it has run: the next statement
# reuses them (maxTemp, the most they have been before, sizes the frame)
D(definition("withTemp", [("st", LState), ("n", "Nat")], LState,
             "(record LState {done := (project st done), cur := (project st cur), stmts := (project st stmts), catchAt := (project st catchAt), nextBlock := (project st nextBlock), nextTemp := n, maxTemp := (tempsUsed st)})"))
D(definition("jump", [("st", LState), ("b", "Nat")], LState, f"(seal st (ctor {C}Terminator.jump b))"))
D(definition("unreachableAfter", [("st", LState), ("term", Term)], LState,
             "(sealNext st term)"))

# calls
# what calling the object a value operand points to calls: the closure in
# its heap cell (Js.Runtime's encodeObj), read in place; for an operand that
# names no place (a constant, never an object) the operand itself
D(definition("appendProjs", [("front", f"(List {C}Proj)"), ("back", f"(List {C}Proj)")], f"(List {C}Proj)",
             match("front", "List", {"nil": ([], "back"), "cons": (["h", "t"], "(cons h (appendProjs t back))")}),
             recursive="front"))
D(definition("callProjs", [], f"(List {C}Proj)",
             f"(cons (ctor {C}Proj.deref) (cons (ctor {C}Proj.field (Js.Constants::objectCallField)) (nil {C}Proj)))"))
D(definition("callField", [("op", Operand)], Operand,
             match("op", C + "Operand", {
                 "copy": (["p"], copy(f"(record {Place} {{base := (project p base), projection := (appendProjs (project p projection) (callProjs))}})")),
                 "local": (["n"], copy(f"(record {Place} {{base := n, projection := (callProjs)}})"))},
                 default="op")))
D(definition("handlerOf", [("stack", "(List Frame)")], "(Option Nat)",
             "(match stack\n    | List.nil => (ctor Option.none [Nat])\n    | List.cons f rest => (match f\n      | Frame.target a b c d => (handlerOf rest)\n      | Frame.finalizer a => (handlerOf rest)\n      | Frame.handler b e => (ctor Option.some [Nat] b)))",
             recursive="stack"))
D(definition("handlerLocal", [("stack", "(List Frame)")], "(Option Nat)",
             "(match stack\n    | List.nil => (ctor Option.none [Nat])\n    | List.cons f rest => (match f\n      | Frame.target a b c d => (handlerLocal rest)\n      | Frame.finalizer a => (handlerLocal rest)\n      | Frame.handler b e => (ctor Option.some [Nat] e)))",
             recursive="stack"))
CALL_TERM = f"(ctor {C}Terminator.call (record {C}Call {{destination := dest, callee := callee, args := args, context := (nil {Operand}), target := (ctor Option.some [Nat] target), unwind := (handlerOf stack), onReturn := (ctor Option.none [String]), site := (ctor Option.none [{C}Span])}}))"
CALL_PARAMS = [("st", LState), ("stack", "(List Frame)"), ("callee", C + "Callee"), ("args", f"(List {Operand})"), ("dest", Place), ("target", "Nat")]
D(definition("callTo", CALL_PARAMS, LState, f"(seal st {CALL_TERM})"))
# a call that ends the open block, returning to a fresh one
D(definition("callHere", [("st", LState), ("stack", "(List Frame)"), ("callee", C + "Callee"), ("args", f"(List {Operand})"), ("dest", Place)], LState,
             f"(let target : Nat := (project st nextBlock); (sealNext st {CALL_TERM}))"))
# A native call starts a block of its own, so that the native can have the
# call run again (after it has called back into JS to convert a value, see
# Js.Runtime's js.memo): re-entering the block re-runs only the call. A JS
# call (Callee.value) runs where it stands, and a native that never calls back
# into JS is a statement (nativeHere).
D(definition("callWith", [("st", LState), ("stack", "(List Frame)"), ("callee", C + "Callee"), ("args", f"(List {Operand})"), ("dest", Place)], LState,
             f"(let st0 : LState := (match (project st stmts)\n      | List.nil => st\n      | List.cons sh srest => (sealNext st (ctor {C}Terminator.jump (project st nextBlock)))); "
             f"(let target : Nat := (project st0 nextBlock); (sealNext st0 {CALL_TERM})))"))
D(definition("native", [("st", LState), ("stack", "(List Frame)"), ("name", "String"), ("args", f"(List {Operand})"), ("dest", "Nat")], LState,
             f"(callWith st stack (ctor {C}Callee.native name) args (place dest))"))
# a native that never asks for a conversion (it may call a getter or setter,
# or raise): a call where it stands. Js.Runtime's js.getGlobal and js.setGlobal
# (a key that is a name), and js.getProp and js.setProp on a key that is a
# number, or a string or a symbol already (a static key, or one through
# js.toPropertyKey).
D(definition("quietNative", [("st", LState), ("stack", "(List Frame)"), ("name", "String"), ("args", f"(List {Operand})"), ("dest", "Nat")], LState,
             f"(callHere st stack (ctor {C}Callee.native name) args (place dest))"))
# dest := a native that never calls back into JS (nor asks for a conversion)
# and never raises, as a statement (core's Rvalue.native)
D(definition("nativeHere", [("st", LState), ("name", "String"), ("args", f"(List {Operand})"), ("dest", Place)], LState,
             f"(assign st dest (ctor {C}Rvalue.native name args))"))
# the same for a native that may raise: a native statement's raise leaves the
# frame (core's raiseFrom), so with a handler on the stack it is a call that
# unwinds to the handler
D(definition("nativeOrRaise", [("st", LState), ("stack", "(List Frame)"), ("name", "String"), ("args", f"(List {Operand})"), ("dest", Place)], LState,
             match("(handlerOf stack)", "Option", {"none": ([], "(nativeHere st name args dest)"),
                                                   "some": (["b"], f"(callHere st stack (ctor {C}Callee.native name) args dest)")})))
# a native call that ends the open block (which holds no statement, so that
# re-entering it re-runs only the call) and returns to block `target`
D(definition("nativeTo", [("st", LState), ("stack", "(List Frame)"), ("name", "String"), ("args", f"(List {Operand})"), ("dest", "Nat"), ("target", "Nat")], LState,
             f"(callTo st stack (ctor {C}Callee.native name) args (place dest) target)"))
# a construct the model refuses (an unsupported node, a regular expression,
# an invalid location): the run stops there with Outcome.undefined naming it
# (Js.Runtime's js.unsupported)
D(definition("other", [("st", LState), ("what", "String")], LState,
             f"(native (temps st 1) (nil Frame) \"js.unsupported\" (cons {const(ctor(C + 'Value.text', 'what'))} (nil {Operand})) (project st nextTemp))"))
D(definition("throwValue", [("st", LState), ("stack", "(List Frame)"), ("value", Operand)], LState,
             match("(handlerOf stack)", "Option", {
                 "none": ([], f"(unreachableAfter st (ctor {C}Terminator.raise value))"),
                 "some": (["b"], match("(handlerLocal stack)", "Option", {
                     "none": ([], f"(unreachableAfter st (ctor {C}Terminator.raise value))"),
                     "some": (["e"], f"(unreachableAfter (assign st (place e) (ctor {C}Rvalue.value value)) (ctor {C}Terminator.jump b))")}))})))


def nat_const(n):
    return const(nat_value(n))


# reading and writing a location
D(definition("readLoc", [("st", LState), ("stack", "(List Frame)"), ("loc", "Loc"), ("dest", "Nat")], LState,
             "(match loc\n    | Loc.place p => (assign st (place dest) %s)\n    | Loc.global name => (quietNative st stack \"js.getGlobal\" (cons %s (nil %s)) dest)\n    | Loc.property o key => (quietNative st stack \"js.getProp\" (cons %s (cons key (nil %s))) dest)\n    | Loc.invalid what => (other st what))"
             % (rv_value(read("p")), const(ctor(C + "Value.text", "name")), Operand, local("o"), Operand)))
D(definition("writeLoc", [("st", LState), ("stack", "(List Frame)"), ("loc", "Loc"), ("value", "Nat")], LState,
             "(match loc\n    | Loc.place p => (assign st p %s)\n    | Loc.global name => (quietNative (temps st 1) stack \"js.setGlobal\" (cons %s (cons %s (nil %s))) (project st nextTemp))\n    | Loc.property o key => (quietNative (temps st 1) stack \"js.setProp\" (cons %s (cons key (cons %s (nil %s)))) (project st nextTemp))\n    | Loc.invalid what => (other st what))"
             % (rv_value(local("value")), const(ctor(C + "Value.text", "name")), local("value"), Operand,
                local("o"), local("value"), Operand)))

# binding initialisation: a captured binding lives in a heap cell
D(definition("bindAs", [("st", LState), ("captured", "Bool"), ("slot", "Nat"), ("value", Operand)], LState,
             f"(if captured then (assign st (place ({BASE} + slot)) (ctor {C}Rvalue.allocate value)) else (assign st (place ({BASE} + slot)) (ctor {C}Rvalue.value value)))"))
D(definition("bindValue", [("st", LState), ("script", "Arena"), ("slot", "Nat"), ("value", Operand)], LState,
             "(bindAs st (isCaptured script slot) slot value)"))
D(definition("containsNat", [("ns", "(List Nat)"), ("n", "Nat")], "Bool",
             match("ns", "List", {"nil": ([], "false"), "cons": (["h", "t"], "(if (h =? n) then true else (containsNat t n))")}),
             recursive="ns"))
# every binding but a parameter (bindParams binds those) starts undefined
D(definition("initBindings", [("st", LState), ("fn", J + "Function"), ("bs", f"(List {J}Binding)"), ("slot", "Nat")], LState,
             match("bs", "List", {"nil": ([], "st"),
                                   "cons": (["h", "t"], f"(initBindings (if (containsNat (project fn params) slot) then st else (bindAs st (project h captured) slot {const(UNDEF)})) fn t (slot + 1))")}),
             recursive="bs"))
# parameter i := argument i (js.argument: undefined past the last), into its
# binding's local, or into a new cell for a captured binding
D(definition("bindParams", [("st", LState), ("script", "Arena"), ("params", "(List Nat)"), ("i", "Nat")], LState,
             match("params", "List", {"nil": ([], "st"),
                                       "cons": (["slot", "t"], lets([
                                           ("tmp", "Nat", "(project st nextTemp)"),
                                           ("argument", f"(List {Operand})", f"(cons {local(3)} (cons {nat_const('i')} (nil {Operand})))"),
                                           ("s1", LState, f"(if (isCaptured script slot) then (bindValue (nativeHere (temps st 1) \"js.argument\" argument (place tmp)) script slot {local('tmp')}) else (nativeHere st \"js.argument\" argument (place ({BASE} + slot))))")],
                                           "(bindParams s1 script t (i + 1))"))}),
             recursive="params"))

# A JS call passes each argument in its own local too (call_args here,
# Js.Runtime's frameArgs), from the first after the fixed ones: parameter i's
# when the parameters are the function's first bindings, in order. Then a
# function finds its parameters in place, unless its last parameter's local
# is uninitialized: fewer arguments than parameters, or a call that passed
# the tuple alone. Then each parameter is bound from the tuple (tupleParams);
# either way a captured one then moves into its cell.
D(definition("inPlace", [("params", "(List Nat)"), ("i", "Nat")], "Bool",
             match("params", "List", {"nil": ([], "true"), "cons": (["slot", "t"], "((slot =? i) && (inPlace t (i + 1)))")}),
             recursive="params"))
D(definition("cellParams", [("st", LState), ("script", "Arena"), ("params", "(List Nat)")], LState,
             match("params", "List", {"nil": ([], "st"),
                                       "cons": (["slot", "t"], f"(cellParams (if (isCaptured script slot) then (assign st (place ({BASE} + slot)) (ctor {C}Rvalue.allocate {local(f'({BASE} + slot)')})) else st) script t)")}),
             recursive="params"))
D(definition("tupleParams", [("st", LState), ("params", "(List Nat)"), ("i", "Nat")], LState,
             match("params", "List", {"nil": ([], "st"),
                                       "cons": (["slot", "t"], f"(tupleParams (nativeHere st \"js.argument\" (cons {local(3)} (cons {nat_const('i')} (nil {Operand}))) (place ({BASE} + slot))) t (i + 1))")}),
             recursive="params"))
D(definition("enterParams", [("st", LState), ("script", "Arena"), ("fn", J + "Function")], LState,
             lets([("params", "(List Nat)", "(project fn params)"), ("k", "Nat", "(countNats params)"),
                   ("bTuple", "Nat", "(project st nextBlock)"), ("bIn", "Nat", "((project st nextBlock) + 1)")],
                  f"(if ((k =? 0) || (not (inPlace params 0))) then (bindParams st script params 0) else "
                  f"(cellParams (jumpOpen (tupleParams (sealOpen (blocks st 2) (ctor {C}Terminator.whenKind (cons {local(f'({BASE} + (prim subtract k 1 : Nat))')} (nil {Operand})) ({C}uninitKind) bTuple bIn) bTuple) params 0) bIn bIn) script params))")))

# closures
D(definition("captureOperands", [("caps", f"(List {J}Capture)")], f"(List {Operand})",
             match("caps", "List", {"nil": ([], f"(nil {Operand})"),
                                     "cons": (["c", "t"], match("c", J + "Capture", {
                                         "fromSlot": (["s"], f"(cons {local(f'({BASE} + s)')} (captureOperands t))"),
                                         "fromCapture": (["i"], f"(cons {copy('(captureCell i)')} (captureOperands t))")}))}),
             recursive="caps"))
D(definition("appendOperands", [("front", f"(List {Operand})"), ("back", f"(List {Operand})")], f"(List {Operand})",
             match("front", "List", {"nil": ([], "back"), "cons": (["h", "t"], "(cons h (appendOperands t back))")}),
             recursive="front"))
D(definition("functionName", [("fn", J + "Function")], Value,
             f"(ctor {C}Value.text (project fn name))"))
# the path of the body function `index` (`fn`) of a script runs: the path the
# function names, for a function that is not the script's own (a library
# object's or another module's, Js.Syntax::Function path), else its own
D(definition("pathOf", [("ns", "String"), ("index", "Nat"), ("fn", J + "Function")], "String",
             match("(project fn path)", "Option", {"none": ([], "(functionPath ns index)"), "some": (["named"], "named")})))
# makeClosure: dest := the function object of function `index`
D(definition("makeClosure", [("st", LState), ("script", "Arena"), ("ns", "String"), ("index", "Nat"), ("dest", "Nat")], LState,
             match("(treeFunction (project script functions) index)", "Option", {
                 "none": ([], "(other st \"function index\")"),
                 "some": (["inner"], lets([
                     ("cell", "Nat", "(project st nextTemp)"),
                     ("clo", "Nat", "((project st nextTemp) + 1)"),
                     ("s0", LState, "(temps st 2)"),
                     ("self", "Bool", match("(project inner selfSlot)", "Option", {"none": ([], "false"), "some": (["x"], "true")})),
                     ("s1", LState, f"(if self then (assign s0 (place cell) (ctor {C}Rvalue.allocate {const(UNDEF)})) else s0)"),
                     ("caps", f"(List {Operand})", f"(appendOperands (captureOperands (project inner captures)) (if self then (cons {local('cell')} (nil {Operand})) else (nil {Operand})))"),
                     ("s2", LState, f"(assign s1 (place clo) (ctor {C}Rvalue.aggregate (ctor {C}Agg.closure (pathOf ns index inner)) caps))"),
                     ("s3", LState, f"(nativeHere s2 \"js.makeFunction\" (cons {local('clo')} (cons {const('(functionName inner)')} (cons {nat_const('(countNats (project inner params))')} (nil {Operand})))) (place dest))")],
                     f"(if self then (assign s3 (derefPlace cell) {rv_value(local('dest'))}) else s3)"))})))
D(definition("hoistFunctions", [("st", LState), ("script", "Arena"), ("ns", "String"), ("fn", J + "Function"), ("hs", f"(List {J}Hoisted)")], LState,
             match("hs", "List", {"nil": ([], "st"),
                                   "cons": (["h", "t"], lets([
                                       ("tmp", "Nat", "(project st nextTemp)"),
                                       ("s1", LState, "(makeClosure (temps st 1) script ns (project h function) tmp)")],
                                       f"(hoistFunctions (assign s1 (slotPlace script (project h slot)) {rv_value(local('tmp'))}) script ns fn t)"))}),
             recursive="hs"))

# jumps
D(definition("findJump", [("stack", "(List Frame)"), ("label", "(Option String)"), ("isContinue", "Bool"), ("depth", "Nat")], "(Option JumpTo)",
             "(match stack\n    | List.nil => (ctor Option.none [JumpTo])\n    | List.cons f rest => (match f\n"
             "      | Frame.target labels exit cont loopish => (let hit : Bool := (match label\n"
             "        | Option.none => loopish\n"
             "        | Option.some l => (containsLabel labels l)); (if hit then (if isContinue then (match cont\n"
             "          | Option.none => (match label\n"
             "            | Option.none => (findJump rest label isContinue (depth + 1))\n"
             "            | Option.some l => (ctor Option.none [JumpTo]))\n"
             "          | Option.some c => (ctor Option.some [JumpTo] (record JumpTo {block := c, depth := depth}))) else (ctor Option.some [JumpTo] (record JumpTo {block := exit, depth := depth}))) else (findJump rest label isContinue (depth + 1))))\n"
             "      | Frame.finalizer a => (findJump rest label isContinue (depth + 1))\n"
             "      | Frame.handler b e => (findJump rest label isContinue (depth + 1))))",
             recursive="stack"))

UN = {"neg": "js.neg", "plus": "js.toNumber", "logicalNot": "js.not", "bitNot": "js.bitNot", "typeOf": "js.typeof", "void": "js.void"}
# the unary operators whose natives never call back into JS nor raise
QUIET_UNARY = ["typeOf", "logicalNot"]
# The globals ES5 makes non-writable and non-configurable (15.1.1): a read
# of one that no binding shadows is its value, a constant
D(definition("globalValue", [("name", "String")], f"(Option {Value})",
             f'(if (prim equal name "undefined" : Bool) then {some(Value, UNDEF)} else (if (prim equal name "NaN" : Bool) then {some(Value, "(numberValue (Js.Constants::nanBits))")} else '
             f'(if (prim equal name "Infinity" : Bool) then {some(Value, "(numberValue (Js.Constants::infinityBits))")} else {none(Value)})))'))
D(definition("readConstant", [("rf", J + "Ref")], f"(Option {Value})",
             match("rf", J + "Ref", {"global": (["name"], "(globalValue name)")}, default=none(Value))))

# node classification
D(definition("isLoop", [("node", J + "Node")], "Bool",
             match("node", J + "Node", {"whileStmt": (["a", "b"], "true"), "doWhileStmt": (["a", "b"], "true"),
                                         "forStmt": (["a", "b", "c", "d"], "true"), "forInStmt": (["a", "b", "c"], "true")},
                   default="false")))
BIN = ("add sub mul div rem exp looseEq looseNe strictEq strictNe lt le gt ge bitAnd bitOr bitXor shl shr ushr "
       "instanceOf hasIn").split()
D(definition("defaultIndex", [("cases", f"(List {J}Case)"), ("i", "Nat")], "(Option Nat)",
             match("cases", "List", {"nil": ([], none("Nat")),
                                      "cons": (["c", "t"], match("(project c test)", "Option", {
                                          "none": ([], some("Nat", "i")), "some": (["x"], "(defaultIndex t (i + 1))")}))}),
             recursive="cases"))

# ------------------------------------------------------------- the fold --

GO = "go r script ns fn"


def G(task, st, stack="stack"):
    return f"({GO} {stack} {task} {st})"


def T(name, *args):
    return ctor("Task." + name, *args)


def temp_lets(names, st="st"):
    """Allocate consecutive temps from st; returns bindings and the new state name."""
    out = []
    for i, n in enumerate(names):
        out.append((n, "Nat", f"((project {st} nextTemp) + {i})"))
    return out


def nat_list(xs):
    return lst("Nat", xs)


def ops(*xs):
    return lst(Operand, list(xs))


NATIVE = 'native {st} stack "{name}" {args} {dest}'


def nat(st, name, args, dest):
    return f"(native {st} stack \"{name}\" {args} {dest})"


EXPR = {}


def expr_arm(ctor_name, binders):
    def deco(f):
        EXPR[ctor_name] = (binders, f())
        return f
    return deco


EXPR["numberLit"] = (["bits"], f"(assign st (place dest) {rv_value(const('(numberValue bits)'))})")
EXPR["textLit"] = (["units"], f"(assign st (place dest) {rv_value(const('(textValue units)'))})")
# a string literal whose units are well-formed UTF-16, kept as its text (the
# front end writes it so: a library object stays near the size of its source)
EXPR["stringLit"] = (["text"], f"(assign st (place dest) {rv_value(const('(textValue (Js.Values::textUnits text))'))})")
EXPR["boolLit"] = (["b"], f"(assign st (place dest) {rv_value(const(ctor(C + 'Value.boolean', 'b')))})")
EXPR["nullLit"] = ([], f"(assign st (place dest) {rv_value(const('(nullValue)'))})")
EXPR["thisLit"] = ([], f"(assign st (place dest) {rv_value(local(2))})")
EXPR["read"] = (["rf"], match("(readConstant rf)", "Option", {"some": (["v"], f"(assign st (place dest) {rv_value(const('v'))})"),
                                                              "none": ([], "(readLoc st stack (refLoc script rf) dest)")}))
EXPR["typeofGlobal"] = (["name"], f"(nativeHere st \"js.typeofGlobal\" {ops(const(ctor(C + 'Value.text', 'name')))} (place dest))")
EXPR["arrayLit"] = (["ids"], lets([
    ("k", "Nat", "(countNats ids)"), ("start", "Nat", "(project st nextTemp)"),
    ("direct", "(List Bool)", "(directOf script fn ids)"),
    ("s1", LState, G(T("exprs", "ids", "start", "direct"), "(temps st k)"))],
    "(nativeHere s1 \"js.makeArray\" (listOperands script fn ids start direct) (place dest))"))
EXPR["objectLit"] = (["props"], lets([
    ("k", "Nat", "(countProps props)"), ("start", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("props", "props", "start"), "(temps st k)"))],
    "(nativeHere s1 \"js.makeObject\" (propOperands props start) (place dest))"))
EXPR["functionLit"] = (["index"], "(makeClosure st script ns index dest)")
def quiet_into(node, t, st):
    """st, then node evaluated into local t unless it is read where it is used (nodeOperand)"""
    return f"(if (isQuiet script fn {node}) then {st} else {G(T('expr', node, t), st)})"


# void is undefined once its operand has run; typeof and ! never call back
# into JS nor raise, so their natives are statements (nativeHere)
EXPR["unary"] = (["op", "a"], lets([("ta", "Nat", "(project st nextTemp)"),
                                    ("s1", LState, quiet_into("a", "ta", "(temps st 1)")),
                                    ("operand", f"(List {Operand})", f"(cons (operandOr script fn a ta) (nil {Operand}))")],
                                   match("op", J + "UnaryOp", {
                                       "void": ([], f"(assign s1 (place dest) {rv_value(const(UNDEF))})"),
                                       **{k: ([], "(nativeHere s1 (unaryName op) operand (place dest))") for k in QUIET_UNARY}},
                                       default="(native s1 stack (unaryName op) operand dest)")))
# a is read where it is used when it is quiet and evaluating b can write no
# own binding (writesNoLocal)
# typeof x === "number" (or "boolean", "undefined"), x read where it is used,
# is one test of x's kind (typeofTest), and no typeof is made
EXPR["binary"] = (["op", "a", "b"], match("(if (isStrict op) then (typeofTest script fn a b) else (ctor Option.none [KindTest]))", "Option", {
    "some": (["test"], "(kindIs st op (project test operand) (project test kind) dest)"),
    "none": ([], lets([("ta", "Nat", "(project st nextTemp)"), ("tb", "Nat", "((project st nextTemp) + 1)"),
                                          ("aDirect", "Bool", "((isQuiet script fn a) && (writesNoLocal script (cons b (nil Nat))))"),
                                          ("s1", LState, f"(if aDirect then (temps st 2) else {G(T('expr', 'a', 'ta'), '(temps st 2)')})"),
                                          ("s2", LState, quiet_into("b", "tb", "s1"))],
                                         f"(let ao : {Operand} := (if aDirect then (operandOr script fn a ta) else {local('ta')}); (let bo : {Operand} := (operandOr script fn b tb); "
                                         f"(if (isStrict op) then (strictInto s2 stack op ao bo (isUndefinedNode script a) (isUndefinedNode script b) ((isOtherConstant script a) || (isOtherConstant script b)) (isNumberNode script a) (isNumberNode script b) dest) "
                                         f"else (binaryInto s2 stack op ao bo (isNumberNode script a) (isNumberNode script b) dest))))"))}))
EXPR["logical"] = (["op", "a", "b"], lets([
    ("tt", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("expr", "a", "dest"), "(temps st 1)")),
    ("bRight", "Nat", "(project s1 nextBlock)"), ("bJoin", "Nat", "((project s1 nextBlock) + 1)"),
    ("s3", LState, match("op", J + "LogicalOp", {"conjunction": ([], f"(branchTruthy (blocks s1 2) script a {local('dest')} tt bRight bJoin)"),
                                                  "disjunction": ([], f"(branchTruthy (blocks s1 2) script a {local('dest')} tt bJoin bRight)"),
                                                  "coalesce": ([], f"(branch (nativeHere (blocks s1 2) \"js.isNullish\" {ops(local('dest'))} (place tt)) tt bRight bJoin)")})),
    ("s4", LState, G(T("expr", "b", "dest"), "(open s3 bRight)"))],
    "(jumpOpen s4 bJoin bJoin)"))
EXPR["conditional"] = (["c", "a", "b"], lets([
    ("tc", "Nat", "(project st nextTemp)"),
    ("s1", LState, quiet_into("c", "tc", "(temps st 1)")),
    ("bYes", "Nat", "(project s1 nextBlock)"), ("bNo", "Nat", "((project s1 nextBlock) + 1)"), ("bJoin", "Nat", "((project s1 nextBlock) + 2)"),
    ("s3", LState, G(T("expr", "a", "dest"), "(open (branchTruthy (blocks s1 3) script c (operandOr script fn c tc) tc bYes bNo) bYes)")),
    ("s4", LState, G(T("expr", "b", "dest"), "(jumpOpen s3 bJoin bNo)"))],
    "(jumpOpen s4 bJoin bJoin)"))

# a target is first lowered to a location (its object and key evaluated)
PREPARE = ("(prepareTarget r script fn stack target st)")


def with_target(target, body_fn):
    """Lower `target` to a location `loc` in state `sp`, then body."""
    return lets([("loc", "Loc", f"(targetLoc script {target} st)"),
                 ("sp", LState, G(T("prepare", target), "st"))], body_fn("loc", "sp"))


ONE = const("(numberValue (Js.Constants::oneBits))")
UPDATE_OP = match("op", J + "UpdateOp", {"increment": ([], ctor(C + "BinOp.add")), "decrement": ([], ctor(C + "BinOp.sub"))})


def assign_arm(used):
    """target = v, or target op= v; `used`: whether the value is (dest)"""
    def body(loc, sp):
        general = {
            "none": ([], f"(writeLoc {G(T('expr', 'v', 'dest'), sp)} stack {loc} dest)"),
            "some": (["o"], lets([("told", "Nat", f"(project {sp} nextTemp)"), ("tv", "Nat", f"((project {sp} nextTemp) + 1)"),
                                  ("s1", LState, f"(readLoc (temps {sp} 2) stack {loc} told)"),
                                  ("s2", LState, quiet_into("v", "tv", "s1")),
                                  ("s3", LState, f"(binaryInto s2 stack o {local('told')} (operandOr script fn v tv) false (isNumberNode script v) dest)")],
                                 f"(writeLoc s3 stack {loc} dest)"))}
        # a binding of the function's own frame (targetOwn) is written by the
        # operation itself: v (when it writes its destination last, and the
        # value is not used) evaluated into its local, or op's result put there
        own = {
            "none": ([], general["none"][1] if used else
                     f"(if (writesLast script v) then {G(T('expr', 'v', 'n'), sp)} else {general['none'][1]})"),
            "some": (["o"], lets([("told", "Nat", f"(project {sp} nextTemp)"), ("tv", "Nat", f"((project {sp} nextTemp) + 1)"),
                                  ("nDirect", "Bool", "(writesNoLocal script (cons v (nil Nat)))"),
                                  ("s0", LState, f"(assign (temps {sp} 2) (place told) {rv_value(local('n'))})"),
                                  ("s1", LState, f"(if nDirect then {quiet_into('v', 'tv', f'(temps {sp} 2)')} else {G(T('expr', 'v', 'tv'), 's0')})"),
                                  ("s3", LState, f"(binaryInto s1 stack o (if nDirect then {local('n')} else {local('told')}) (operandOr script fn v tv) false (isNumberNode script v) n)")],
                                 f"(assign s3 (place dest) {rv_value(local('n'))})" if used else "s3"))}
        return match("(targetOwn script target)", "Option", {
            "none": ([], match("op", "Option", general)),
            "some": (["n"], match("op", "Option", own))})
    return (["op", "target", "v"], with_target("target", body))


def update_arm(used):
    """++/-- target; `used`: whether the value is (dest)"""
    def body(loc, sp):
        general = lets([
            ("told", "Nat", f"(project {sp} nextTemp)"), ("tnew", "Nat", f"((project {sp} nextTemp) + 1)"),
            ("s1", LState, f"(readLoc (temps {sp} 2) stack {loc} told)"),
            # told := ToNumeric(told) (a number is kept as it is), then the new value told +/- 1 in core
            ("s2", LState, "(numbersIn s1 stack (cons told (nil Nat)))")],
            match(loc, "Loc", {
                "place": (["p"], lets([("s3", LState, f"(assign s2 p {FLOAT_BINARY} {UPDATE_OP} {local('told')} {ONE}))")],
                                      f"(assign s3 (place dest) {rv_value(read('(if prefix then p else (place told))'))})" if used else "s3"))},
                  default=lets([("s3", LState, f"(assign s2 (place tnew) {FLOAT_BINARY} {UPDATE_OP} {local('told')} {ONE}))"),
                                ("s4", LState, f"(writeLoc s3 stack {loc} tnew)")],
                               f"(assign s4 (place dest) {rv_value(local('(if prefix then tnew else told)'))})" if used else "s4")))
        if used:
            return general
        # unused, on a binding of the function's own frame: ToNumeric of it in
        # place (no user code can see it), then the new value
        return match("(targetOwn script target)", "Option", {
            "none": ([], general),
            "some": (["n"], f"(assign (numbersIn {sp} stack (cons n (nil Nat))) (place n) {FLOAT_BINARY} {UPDATE_OP} {local('n')} {ONE}))")})
    return (["op", "prefix", "target"], with_target("target", body))


EXPR["assign"] = assign_arm(True)
EXPR["update"] = update_arm(True)
EFFECT = {"assign": assign_arm(False), "update": update_arm(False),
          "sequence": (["ids"], G(T("each", "ids", "dest", "false"), "st"))}
EXPR["deleteProp"] = (["target"], with_target("target", lambda loc, sp:
    "(match %s\n    | Loc.place p => (other %s \"delete of a binding\")\n    | Loc.global n => (other %s \"delete of a binding\")\n    | Loc.property o key => %s\n    | Loc.invalid w => (other %s w))"
    % (loc, sp, sp, nat(sp, "js.deleteProp", f"(cons {local('o')} (cons key (nil {Operand})))", "dest"), sp)))
EXPR["member"] = (["o", "key"], lets([("to", "Nat", "(project st nextTemp)"),
                                      ("s1", LState, quiet_into("o", "to", "(temps st 1)"))],
                                     f"(quietNative s1 stack \"js.getProp\" (cons (operandOr script fn o to) (cons {const('(textValue key)')} (nil {Operand}))) dest)"))
EXPR["index"] = (["o", "k"], lets([("to", "Nat", "(project st nextTemp)"), ("tk", "Nat", "((project st nextTemp) + 1)"),
                                   ("oDirect", "Bool", "((isQuiet script fn o) && (writesNoLocal script (cons k (nil Nat))))"),
                                   ("s1", LState, f"(if oDirect then (temps st 2) else {G(T('expr', 'o', 'to'), '(temps st 2)')})"),
                                   ("s2", LState, quiet_into("k", "tk", "s1")),
                                  ("args", f"(List {Operand})", f"(cons (if oDirect then (operandOr script fn o to) else {local('to')}) (cons (operandOr script fn k tk) (nil {Operand})))")],
                                  # a number key asks for no conversion (see quietNative)
                                  "(if (isNumberNode script k) then (quietNative s2 stack \"js.getProp\" args dest) else (native s2 stack \"js.getProp\" args dest))"))


def call_args(this_op, args_tuple, args):
    """A JS call's operands: `this`, the arguments' tuple, then each argument
    in its own local of the callee (see enterParams)."""
    return f"(cons {this_op} (cons {args_tuple} {args}))"


def call_tail(st, fval, this_op, args):
    """call the function value `fval` with `this_op` and the operands `args`:
    a function object's closure is read in place (callField), any other value
    goes through js.callTarget, which raises."""
    return lets([
        ("tc", "Nat", f"(project {st} nextTemp)"), ("ta", "Nat", f"((project {st} nextTemp) + 1)"),
        ("fOp", Operand, fval), ("argOps", f"(List {Operand})", args),
        ("c1", LState, f"(assign (temps {st} 2) (place ta) (ctor {C}Rvalue.aggregate (ctor {C}Agg.tuple) argOps))"),
        ("bObject", "Nat", "(project c1 nextBlock)"), ("bCall", "Nat", "((project c1 nextBlock) + 1)"), ("bOther", "Nat", "((project c1 nextBlock) + 2)"),
        ("c2", LState, f"(sealOpen (blocks c1 3) (ctor {C}Terminator.whenKind {ops('fOp')} ({C}pointerKind) bObject bOther) bObject)"),
        ("c3", LState, f"(sealOpen (assign c2 (place tc) (ctor {C}Rvalue.value (callField fOp))) (ctor {C}Terminator.whenKind {ops(local('tc'))} ({C}closureKind) bCall bOther) bOther)"),
        ("c4", LState, f"(jumpOpen (nativeOrRaise c3 stack \"js.callTarget\" {ops('fOp')} (place tc)) bCall bCall)")],
        f"(callHere c4 stack (ctor {C}Callee.value {local('tc')}) {call_args(this_op, local('ta'), 'argOps')} (place dest))")


def callee_tail(st, tc, this_op, args):
    """call the callee in local `tc` (js.getMethod's or js.globalCallee's: a
    function's closure, or another value) with `this_op` and the operands
    `args`: a closure is called as it stands, any other value goes through
    js.callTarget, which raises or finds a function object's closure."""
    return lets([
        ("ta", "Nat", f"(project {st} nextTemp)"),
        ("argOps", f"(List {Operand})", args),
        ("c1", LState, f"(assign (temps {st} 1) (place ta) (ctor {C}Rvalue.aggregate (ctor {C}Agg.tuple) argOps))"),
        ("bCall", "Nat", "(project c1 nextBlock)"), ("bOther", "Nat", "((project c1 nextBlock) + 1)"),
        ("c2", LState, f"(sealOpen (blocks c1 2) (ctor {C}Terminator.whenKind {ops(local(tc))} ({C}closureKind) bCall bOther) bOther)"),
        ("c3", LState, f"(jumpOpen (nativeOrRaise c2 stack \"js.callTarget\" {ops(local(tc))} (place {tc})) bCall bCall)")],
        f"(callHere c3 stack (ctor {C}Callee.value {local(tc)}) {call_args(this_op, local('ta'), 'argOps')} (place dest))")


# A quiet argument that no later one can write goes into the call's tuple
# where it stands (directOf); the callee (or a method's object) does when no
# argument can write it.
ARG_OPERANDS = "(listOperands script fn args start direct)"
ARGS_INTO = G(T("exprs", "args", "start", "direct"), "{st}")
# A global callee is read with js.globalCallee: no user code runs between
# that read and the call but the arguments', so whether it is callable is
# asked (as the language asks it) after them. A stable global function
# (stableFunctions) is called without reading it (stable_call).
GLOBAL_CALL = lets([
    ("s1", LState, f"(quietNative (temps st (k + 1)) stack \"js.globalCallee\" {ops(const(ctor(C + 'Value.text', 'name')))} tf)"),
    ("s2", LState, ARGS_INTO.format(st="s1"))],
    callee_tail("s2", "tf", const(UNDEF), ARG_OPERANDS))


def direct_call(path, params, uses_arguments, closure):
    """a call that enters the body at `path` (Callee.body) of a function whose
    parameters' slots are `params` and that reads `arguments` if
    `uses_arguments`, with the closure `closure` and `this` undefined; the
    arguments' tuple is made only when the callee reads it (an `arguments`,
    fewer arguments than parameters, or parameters not in place: see
    enterParams)"""
    return lets([
        ("s1", LState, ARGS_INTO.format(st="(temps st (k + 1))")),
        ("ta", "Nat", "(project s1 nextTemp)"),
        ("argOps", f"(List {Operand})", ARG_OPERANDS),
        ("params", "(List Nat)", params),
        ("tupled", "Bool", f"({uses_arguments} || ((not (inPlace params 0)) || (k <? (countNats params))))"),
        ("s2", LState, f"(if tupled then (assign (temps s1 1) (place ta) (ctor {C}Rvalue.aggregate (ctor {C}Agg.tuple) argOps)) else s1)"),
        ("tuple", Operand, f"(if tupled then {local('ta')} else {const(UNDEF)})")],
        f"(callHere s2 stack (ctor {C}Callee.body {path}) (cons {closure} {call_args(const(UNDEF), 'tuple', 'argOps')}) (place dest))")


def stable_call(callee):
    """the call of the stable global function `callee` (stableFunctions),
    which takes no captures"""
    uses_arguments = match(f"(project {callee} argumentsSlot)", "Option", {"none": ([], "false"), "some": (["slot"], "true")})
    return direct_call(f"(pathOf ns index {callee})", f"(project {callee} params)", uses_arguments, const(UNDEF))


# the call of a realm internal (internalFunction), which takes no captures
INTERNAL_CALL = direct_call("(project internal path)", "(project internal params)", "(project internal usesArguments)", const(UNDEF))


EXPR["call"] = (["callee", "args"], lets([
    ("tf", "Nat", "(project st nextTemp)"), ("k", "Nat", "(countNats args)"), ("start", "Nat", "((project st nextTemp) + 1)"),
    ("direct", "(List Bool)", "(directOf script fn args)")],
    match("(globalName script callee)", "Option", {
        "some": (["name"], match("(stableFunction (project script stable) name)", "Option", {
            "none": ([], match("(internalFunction name)", "Option", {"none": ([], GLOBAL_CALL), "some": (["internal"], INTERNAL_CALL)})),
            "some": (["index"], match("(treeFunction (project script functions) index)", "Option", {
                "none": ([], GLOBAL_CALL), "some": (["target"], stable_call("target"))}))})),
        "none": ([], lets([
            ("fDirect", "Bool", "((isQuiet script fn callee) && (writesNoLocal script args))"),
            ("s1", LState, f"(if fDirect then (temps st (k + 1)) else {G(T('expr', 'callee', 'tf'), '(temps st (k + 1))')})"),
            ("s2", LState, ARGS_INTO.format(st="s1"))],
            call_tail("s2", f"(if fDirect then (operandOr script fn callee tf) else {local('tf')})", const(UNDEF), ARG_OPERANDS)))})))
EXPR["callMember"] = (["o", "key", "args"], lets([
    ("to", "Nat", "(project st nextTemp)"), ("tk", "Nat", "((project st nextTemp) + 1)"), ("tf", "Nat", "((project st nextTemp) + 2)"),
    ("k", "Nat", "(countNats args)"), ("start", "Nat", "((project st nextTemp) + 3)"),
    ("direct", "(List Bool)", "(directOf script fn args)"),
    ("keyClean", "Bool", match("key", J + "Key", {"static": (["units"], "true"), "computed": (["kn"], "(writesNoLocal script (cons kn (nil Nat)))")})),
    ("oDirect", "Bool", "((isQuiet script fn o) && (keyClean && (writesNoLocal script args)))"),
    ("s1", LState, f"(if oDirect then (temps st (k + 3)) else {G(T('expr', 'o', 'to'), '(temps st (k + 3))')})"),
    ("oOp", Operand, f"(if oDirect then (operandOr script fn o to) else {local('to')})"),
    ("s2", LState, match("key", J + "Key", {
        "static": (["units"], "s1"),
        "computed": (["kn"], nat(G(T("expr", "kn", "tk"), "s1"), "js.toPropertyKey", ops(local("tk")), "tk"))})),
    ("keyOp", Operand, match("key", J + "Key", {"static": (["units"], const("(textValue units)")), "computed": (["kn"], local("tk"))})),
    ("s3", LState, f"(quietNative s2 stack \"js.getMethod\" {ops('oOp', 'keyOp')} tf)"),
    ("s4", LState, ARGS_INTO.format(st="s3"))],
    callee_tail("s4", "tf", "oOp", ARG_OPERANDS)))
EXPR["construct"] = (["callee", "args"], lets([
    ("tf", "Nat", "(project st nextTemp)"), ("tobj", "Nat", "((project st nextTemp) + 1)"), ("tr", "Nat", "((project st nextTemp) + 2)"),
    ("k", "Nat", "(countNats args)"), ("start", "Nat", "((project st nextTemp) + 3)"),
    ("s1", LState, G(T("expr", "callee", "tf"), "(temps st (k + 3))")),
    ("direct", "(List Bool)", "(directOf script fn args)"),
    ("s2", LState, G(T("exprs", "args", "start", "direct"), "s1")),
    ("s3", LState, f"(nativeOrRaise s2 stack \"js.constructThis\" {ops(local('tf'))} (place tobj))"),
    ("ta", "Nat", "(project s3 nextTemp)"),
    ("argOps", f"(List {Operand})", ARG_OPERANDS),
    ("s5", LState, f"(assign (temps s3 1) (place ta) (ctor {C}Rvalue.aggregate (ctor {C}Agg.tuple) argOps))"),
    # js.constructThis found the callee callable: its closure is read in place
    ("s6", LState, f"(callHere s5 stack (ctor {C}Callee.value (callField {local('tf')})) {call_args(local('tobj'), local('ta'), 'argOps')} (place tr))")],
    f"(nativeHere s6 \"js.constructResult\" {ops(local('tr'), local('tobj'))} (place dest))"))
EXPR["sequence"] = (["ids"], G(T("each", "ids", "dest", "true"), "st"))

STMT = {}
STMT["exprStmt"] = (["e"], G(T("effect", "e", "(project st nextTemp)"), "(temps st 1)"))
STMT["blockStmt"] = (["ids"], G(T("stmts", "ids"), "st"))
STMT["emptyStmt"] = ([], "st")
STMT["ifStmt"] = (["c", "a", "b"], lets([
    ("tc", "Nat", "(project st nextTemp)"),
    ("s1", LState, quiet_into("c", "tc", "(temps st 1)")),
    ("bYes", "Nat", "(project s1 nextBlock)"), ("bNo", "Nat", "((project s1 nextBlock) + 1)"), ("bJoin", "Nat", "((project s1 nextBlock) + 2)"),
    ("s3", LState, G(T("stmt", "a", "(nil String)"), "(open (branchTruthy (blocks s1 3) script c (operandOr script fn c tc) tc bYes bNo) bYes)")),
    ("s4", LState, "(jumpOpen s3 bJoin bNo)"),
    ("s5", LState, match("b", "Option", {"none": ([], "s4"), "some": (["e"], G(T("stmt", "e", "(nil String)"), "s4"))}))],
    "(jumpOpen s5 bJoin bJoin)"))


def loop_frame(exit_, cont):
    return f"(cons (ctor Frame.target labels {exit_} (ctor Option.some [Nat] {cont}) true) stack)"


STMT["whileStmt"] = (["c", "body"], lets([
    ("bHead", "Nat", "(project st nextBlock)"), ("bBody", "Nat", "((project st nextBlock) + 1)"), ("bExit", "Nat", "((project st nextBlock) + 2)"),
    ("tc", "Nat", "(project st nextTemp)"),
    ("s1", LState, quiet_into("c", "tc", "(jumpOpen (temps (blocks st 3) 1) bHead bHead)")),
    ("s3", LState, G(T("stmt", "body", "(nil String)"), "(open (branchTruthy s1 script c (operandOr script fn c tc) tc bBody bExit) bBody)", stack=loop_frame("bExit", "bHead")))],
    "(jumpOpen s3 bHead bExit)"))
STMT["doWhileStmt"] = (["body", "c"], lets([
    ("bBody", "Nat", "(project st nextBlock)"), ("bTest", "Nat", "((project st nextBlock) + 1)"), ("bExit", "Nat", "((project st nextBlock) + 2)"),
    ("tc", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("stmt", "body", "(nil String)"), "(jumpOpen (temps (blocks st 3) 1) bBody bBody)", stack=loop_frame("bExit", "bTest"))),
    ("s2", LState, quiet_into("c", "tc", "(jumpOpen s1 bTest bTest)"))],
    "(open (branchTruthy s2 script c (operandOr script fn c tc) tc bBody bExit) bExit)"))
STMT["forStmt"] = (["init", "test", "update", "body"], lets([
    ("s0", LState, match("init", "Option", {"none": ([], "st"), "some": (["i"], G(T("stmt", "i", "(nil String)"), "st"))})),
    ("bHead", "Nat", "(project s0 nextBlock)"), ("bBody", "Nat", "((project s0 nextBlock) + 1)"),
    ("bCont", "Nat", "((project s0 nextBlock) + 2)"), ("bExit", "Nat", "((project s0 nextBlock) + 3)"),
    ("tc", "Nat", "(project s0 nextTemp)"),
    ("s1", LState, "(jumpOpen (temps (blocks s0 4) 1) bHead bHead)"),
    ("s2", LState, match("test", "Option", {
        "none": ([], "(jump s1 bBody)"),
        "some": (["t"], f"(branchTruthy {quiet_into('t', 'tc', 's1')} script t (operandOr script fn t tc) tc bBody bExit)")})),
    ("s3", LState, G(T("stmt", "body", "(nil String)"), "(open s2 bBody)", stack=loop_frame("bExit", "bCont"))),
    ("s4", LState, "(jumpOpen s3 bCont bCont)"),
    ("s5", LState, match("update", "Option", {"none": ([], "s4"),
                                              "some": (["u"], G(T("effect", "u", "(project s4 nextTemp)"), "(temps s4 1)"))}))],
    "(jumpOpen s5 bHead bExit)"))
STMT["forInStmt"] = (["target", "o", "body"], lets([
    ("tobj", "Nat", "(project st nextTemp)"), ("tkeys", "Nat", "((project st nextTemp) + 1)"),
    ("tc", "Nat", "((project st nextTemp) + 2)"), ("tkey", "Nat", "((project st nextTemp) + 3)"),
    ("s1", LState, G(T("expr", "o", "tobj"), "(temps st 4)")),
    ("s2", LState, nat("s1", "js.forInKeys", ops(local("tobj")), "tkeys")),
    ("bHead", "Nat", "(project s2 nextBlock)"), ("bBody", "Nat", "((project s2 nextBlock) + 1)"), ("bExit", "Nat", "((project s2 nextBlock) + 2)"),
    ("s3", LState, nat("(jumpOpen (blocks s2 3) bHead bHead)", "js.keysHas", ops(local("tkeys")), "tc")),
    ("s4", LState, nat("(open (branch s3 tc bBody bExit) bBody)", "js.keyAt", ops(local("tkeys")), "tkey")),
    ("s5", LState, f"(writeLoc {G(T('prepare', 'target'), 's4')} stack (targetLoc script target s4) tkey)"),
    ("s6", LState, G(T("stmt", "body", "(nil String)"), "s5", stack=loop_frame("bExit", "bHead")))],
    "(jumpOpen s6 bHead bExit)"))
# the value goes straight into the return place: nothing reads it before the
# exit, and a finalizer that returns writes it again
STMT["returnStmt"] = (["v"], lets([
    ("s1", LState, match("v", "Option", {"none": ([], f"(assign st (place 0) {rv_value(const(UNDEF))})"),
                                         "some": (["e"], G(T("expr", "e", "0"), "st"))})),
    ("s2", LState, G(T("finallyRun", "(countFrames stack)"), "s1"))],
    f"(unreachableAfter s2 (ctor {C}Terminator.exit))"))


def jump_stmt(is_continue):
    return (["label"], match(f"(findJump stack label {is_continue} 0)", "Option", {
        "none": ([], f"(other st \"{'continue' if is_continue == 'true' else 'break'} target\")"),
        "some": (["j"], f"(unreachableAfter {G(T('finallyRun', '(project j depth)'), 'st')} (ctor {C}Terminator.jump (project j block)))")}))


STMT["breakStmt"] = jump_stmt("false")
STMT["continueStmt"] = jump_stmt("true")
STMT["throwStmt"] = (["v"], lets([("tv", "Nat", "(project st nextTemp)"),
                                  ("s1", LState, G(T("expr", "v", "tv"), "(temps st 1)"))],
                                 f"(throwValue s1 stack {local('tv')})"))
# try: see the module comment
STMT["tryStmt"] = (["body", "param", "handler", "fin"], lets([
    ("bAfter", "Nat", "(project st nextBlock)"), ("bAll", "Nat", "((project st nextBlock) + 1)"), ("bCatch", "Nat", "((project st nextBlock) + 2)"),
    ("eAll", "Nat", "(project st nextTemp)"), ("eCatch", "Nat", "((project st nextTemp) + 1)"),
    ("s0", LState, "(temps (blocks st 3) 2)"),
    ("finNodes", "(List Nat)", match("fin", "Option", {"none": ([], "(nil Nat)"), "some": (["f"], "f")})),
    ("hasFin", "Bool", match("fin", "Option", {"none": ([], "false"), "some": (["f"], "true")})),
    ("stackF", "(List Frame)", "(if hasFin then (cons (ctor Frame.handler bAll eAll) (cons (ctor Frame.finalizer finNodes) stack)) else stack)"),
    ("stackB", "(List Frame)", match("handler", "Option", {"none": ([], "stackF"),
                                                          "some": (["h"], "(cons (ctor Frame.handler bCatch eCatch) stackF)")})),
    # the protected block, then the finalizer inline on normal completion
    ("s1", LState, G(T("stmts", "body"), "s0", stack="stackB")),
    ("s2", LState, f"(jump {G(T('stmts', 'finNodes'), 's1')} bAfter)"),
    # the catch clause
    ("s3", LState, match("handler", "Option", {
        "none": ([], "s2"),
        "some": (["h"], lets([
            ("c0", LState, f"(openAt s2 bCatch (ctor Option.some [{Place}] (place eCatch)))"),
            ("c1", LState, match("param", "Option", {"none": ([], "c0"),
                                                     "some": (["slot"], f"(bindValue c0 script slot {local('eCatch')})")})),
            ("c2", LState, G(T("stmts", "h"), "c1", stack="stackF"))],
            f"(jump {G(T('stmts', 'finNodes'), 'c2')} bAfter)"))})),
    # the finalizer on a raise: run it, then raise again
    ("s4", LState, f"(if hasFin then (throwValue {G(T('stmts', 'finNodes'), f'(openAt s3 bAll (ctor Option.some [{Place}] (place eAll)))')} stack {local('eAll')}) else s3)")],
    # without a finalizer the catch clause has already jumped to bAfter
    "(open (if hasFin then (seal s4 (ctor %sTerminator.jump bAfter)) else s4) bAfter)" % C))
STMT["switchStmt"] = (["d", "cases"], lets([
    ("td", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("expr", "d", "td"), "(temps st 1)")),
    ("k", "Nat", "(countCases cases)"),
    ("bExit", "Nat", "(project s1 nextBlock)"), ("bFirst", "Nat", "((project s1 nextBlock) + 1)"),
    ("s2", LState, G(T("switchTests", "cases", "0", "td", "bFirst"), "(blocks s1 (k + 1))")),
    ("s3", LState, match("(defaultIndex cases 0)", "Option", {"none": ([], "(jump s2 bExit)"),
                                                              "some": (["i"], "(jump s2 (bFirst + i))")})),
    ("s4", LState, G(T("switchBodies", "cases", "bFirst", "k", "bExit", "labels"), "s3"))],
    "(open s4 bExit)"))
STMT["labeledStmt"] = (["label", "body"], match("(treeNode (project script nodes) body)", "Option", {
    "none": ([], "(other st \"node index\")"),
    "some": (["n"], f"(if (isLoop n) then {G(T('stmt', 'body', '(cons label labels)'), 'st')} else " + lets([
        ("bExit", "Nat", "(project st nextBlock)"),
        ("s1", LState, G(T("stmt", "body", "(nil String)"), "(blocks st 1)",
                         stack="(cons (ctor Frame.target (cons label labels) bExit (ctor Option.none [Nat]) false) stack)"))],
        "(jumpOpen s1 bExit bExit)") + ")")}))
STMT["unsupported"] = (["what"], "(other st what)")
EXPR["unsupported"] = (["what"], "(other st what)")

NODE_TABLE = TABLES[J + "Node"]
expr_arms = {}
stmt_arms = {}
for name, n in NODE_TABLE:
    if name in EXPR:
        expr_arms[name] = EXPR[name]
    if name in STMT:
        stmt_arms[name] = STMT[name]

GO_PARAMS = [("fuel", "Nat"), ("script", "Arena"), ("ns", "String"), ("fn", J + "Function"), ("stack", "(List Frame)"),
             ("task", "Task"), ("st", LState)]

task_arms = {
    "prepare": (["target"], lets([("to", "Nat", "(project st nextTemp)"), ("tk", "Nat", "((project st nextTemp) + 1)"),
                                  ("s0", LState, "(temps st 2)")],
                                 match("target", J + "Target", {
                                     "binding": (["rf"], "s0"),
                                     "member": (["o", "key"], G(T("expr", "o", "to"), "s0")),
                                     "index": (["o", "k"], f"(propertyKeyIn {G(T('expr', 'k', 'tk'), G(T('expr', 'o', 'to'), 's0'))} stack tk)"),
                                     "unsupported": (["w"], "s0")}))),
    "props": (["props", "start"], match("props", "List", {"nil": ([], "st"),
                                                          "cons": (["h", "t"], G(T("props", "t", "(start + 1)"), G(T("expr", "(project h value)", "start"), "st")))})),
    "expr": (["nid", "dest"], match("(treeNode (project script nodes) nid)", "Option", {
        "none": ([], '(other st "node index")'),
        "some": (["node"], match("node", J + "Node", expr_arms, default='(other st "a statement in expression position")'))})),
    "each": (["ids", "dest", "used"], match("ids", "List", {"nil": ([], "st"),
                                                            "cons": (["h", "t"], match("t", "List", {
                                                                "nil": ([], f"(if used then {G(T('expr', 'h', 'dest'), 'st')} else {G(T('effect', 'h', 'dest'), 'st')})"),
                                                                "cons": (["h2", "t2"], G(T("each", "t", "dest", "used"), G(T("effect", "h", "dest"), "st")))}))})),
    "effect": (["nid", "dest"], match("(treeNode (project script nodes) nid)", "Option", {
        "none": ([], '(other st "node index")'),
        "some": (["node"], match("node", J + "Node", EFFECT, default=G(T("expr", "nid", "dest"), "st")))})),
    "exprs": (["ids", "start", "direct"], match("ids", "List", {"nil": ([], "st"),
                                                                "cons": (["h", "t"], G(T('exprs', 't', '(start + 1)', '(tailOf direct)'), f"(if (headOr direct) then st else {G(T('expr', 'h', 'start'), 'st')})"))})),
    "stmt": (["nid", "labels"], match("(treeNode (project script nodes) nid)", "Option", {
        "none": ([], '(other st "node index")'),
        "some": (["node"], match("node", J + "Node", stmt_arms,
                                 default=G(T("expr", "nid", "(project st nextTemp)"), "(temps st 1)")))})),
    "stmts": (["ids"], match("ids", "List", {"nil": ([], "st"),
                                             "cons": (["h", "t"], G(T("stmts", "t"), f'(withTemp {G(T("stmt", "h", "(nil String)"), "st")} (project st nextTemp))'))})),
    "finallyRun": (["count"], match("stack", "List", {
        "nil": ([], "st"),
        "cons": (["f", "rest"], f"(if (count =? 0) then st else {G(T('finallyRun', '(prim subtract count 1 : Nat)'), '(match f\n      | Frame.target a b c d => st\n      | Frame.finalizer nodes => ' + G(T('stmts', 'nodes'), 'st', stack='rest') + '\n      | Frame.handler b e => st)', stack='rest')})")})),
    "switchTests": (["cases", "i", "td", "bFirst"], match("cases", "List", {
        "nil": ([], "st"),
        "cons": (["c", "t"], match("(project c test)", "Option", {
            "none": ([], G(T("switchTests", "t", "(i + 1)", "td", "bFirst"), "st")),
            "some": (["e"], lets([
                ("tt", "Nat", "(project st nextTemp)"),
                ("s1", LState, G(T("expr", "e", "tt"), "(temps st 1)")),
                ("s2", LState, f"(nativeHere s1 \"js.strictEq\" {ops(local('td'), local('tt'))} (place tt))"),
                ("bNext", "Nat", "(project s2 nextBlock)")],
                G(T("switchTests", "t", "(i + 1)", "td", "bFirst"), "(open (branch (blocks s2 1) tt (bFirst + i) bNext) bNext)")))}))})),
    "switchBodies": (["cases", "b", "left", "bExit", "labels"], match("cases", "List", {
        "nil": ([], "st"),
        "cons": (["c", "t"], lets([
            ("s1", LState, G(T("stmts", "(project c body)"), "(open st b)",
                             stack="(cons (ctor Frame.target labels bExit (ctor Option.none [Nat]) true) stack)"))],
            G(T("switchBodies", "t", "(b + 1)", "(prim subtract left 1 : Nat)", "bExit", "labels"),
              "(jump s1 (if (left <=? 1) then bExit else (b + 1)))")))})),
}

# Task is local: register its table for `match`
GO_BODY = ("(match fuel\n    | Nat.zero => (other st \"lowering fuel\")\n    | Nat.succ r => "
           + match("task", "Task", task_arms) + ")")
D(definition("unaryName", [("op", J + "UnaryOp")], "String",
             match("op", J + "UnaryOp", {k: ([], string(v)) for k, v in UN.items()})))
D(definition("binaryName", [("op", J + "BinaryOp")], "String",
             match("op", J + "BinaryOp", {k: ([], string("js." + k)) for k in BIN})))

# Number operators in core. A JS number is the one JS value that is a core
# Value.int (Js.Runtime's kindOf), and an operator on two numbers is core's
# floatBinary, the same binary64 operation (Float's) its native applies to
# them. An operand the lowering knows to be a number (a literal, or an
# operator whose every result is one) needs no test; the others take one
# Terminator.whenKind together (binaryInto), a step where a native call costs
# about three. Any operand that is not a number takes the operator's native
# (or, for an arithmetic-only operator, js.toNumeric of each operand): a
# string's +, a comparison's conversions, a symbol's TypeError.
NUMBER_OPS = {"add": "add", "sub": "sub", "mul": "mul", "div": "div", "rem": "rem",
              "lt": "lt", "le": "le", "gt": "gt", "ge": "ge",
              "strictEq": "eq", "strictNe": "ne", "looseEq": "eq", "looseNe": "ne"}
ARITHMETIC_OPS = ["sub", "mul", "div", "rem"]
# the operators whose every result is a number, and those whose every result is a boolean
NUMBER_RESULTS = ARITHMETIC_OPS + "exp bitAnd bitOr bitXor shl shr ushr".split()
BOOLEAN_RESULTS = "lt le gt ge looseEq looseNe strictEq strictNe hasIn".split()
assert set(NUMBER_OPS) | set(NUMBER_RESULTS) | set(BOOLEAN_RESULTS) <= set(BIN) and set(ARITHMETIC_OPS) <= set(NUMBER_OPS)


def ops_test(name, members):
    D(definition(name, [("op", J + "BinaryOp")], "Bool", match("op", J + "BinaryOp", {k: ([], "true") for k in members}, default="false")))


ops_test("isArithmetic", ARITHMETIC_OPS)
ops_test("givesNumber", NUMBER_RESULTS)
ops_test("givesBoolean", BOOLEAN_RESULTS)
ops_test("isStrict", ["strictEq", "strictNe"])
D(definition("numberOp", [("op", J + "BinaryOp")], f"(Option {C}BinOp)",
             match("op", J + "BinaryOp", {k: ([], some(C + "BinOp", ctor(C + "BinOp." + v))) for k, v in NUMBER_OPS.items()},
                   default=none(C + "BinOp"))))
# whether node `index` of the script always evaluates to a number, or to a boolean
D(definition("isNumberNode", [("script", "Arena"), ("index", "Nat")], "Bool",
             match("(treeNode (project script nodes) index)", "Option", {"none": ([], "false"), "some": (["node"], match("node", J + "Node", {
                 "numberLit": (["bits"], "true"),
                 "binary": (["op", "a", "b"], "(givesNumber op)"),
                 "unary": (["op", "a"], match("op", J + "UnaryOp", {"neg": ([], "true"), "plus": ([], "true"), "bitNot": ([], "true")}, default="false")),
                 "update": (["op", "prefix", "target"], "true"),
                 "assign": (["op", "target", "v"], match("op", "Option", {"none": ([], "false"), "some": (["o"], "(givesNumber o)")}))},
                 default="false"))})))
D(definition("isBooleanNode", [("script", "Arena"), ("index", "Nat")], "Bool",
             match("(treeNode (project script nodes) index)", "Option", {"none": ([], "false"), "some": (["node"], match("node", J + "Node", {
                 "boolLit": (["b"], "true"),
                 "binary": (["op", "a", "b"], "(givesBoolean op)"),
                 "unary": (["op", "a"], match("op", J + "UnaryOp", {"logicalNot": ([], "true")}, default="false"))},
                 default="false"))})))
# the operands of temporaries ts, in order
D(definition("copies", [("ts", "(List Nat)")], f"(List {Operand})",
             match("ts", "List", {"nil": ([], f"(nil {Operand})"), "cons": (["t", "rest"], f"(cons {local('t')} (copies rest))")}),
             recursive="ts"))
# each local t of ts := ToNumeric(t), in order, then on to block `target`
D(definition("toNumericsTo", [("st", LState), ("stack", "(List Frame)"), ("ts", "(List Nat)"), ("target", "Nat")], LState,
             match("ts", "List", {"nil": ([], "(jump st target)"),
                                   "cons": (["t", "rest"], lets([("next", "Nat", "(project st nextBlock)")],
                                       "(toNumericsTo (open (nativeTo (blocks st 1) stack \"js.toNumeric\" %s t next) next) stack rest target)" % ops(local("t"))))}),
             recursive="ts"))
# every local t of ts := ToNumeric(t), a number kept as it is: one whenKind on
# them all, and js.toNumeric of each in order when any is another value
D(definition("numbersIn", [("st", LState), ("stack", "(List Frame)"), ("ts", "(List Nat)")], LState,
             lets([("bNumber", "Nat", "(project st nextBlock)"), ("bConvert", "Nat", "((project st nextBlock) + 1)"),
                   ("s1", LState, f"(seal (blocks st 2) (ctor {C}Terminator.whenKind (copies ts) ({C}intKind) bNumber bConvert))"),
                   ("s2", LState, "(toNumericsTo (open s1 bConvert) stack ts bNumber)")],
                  "(open s2 bNumber)")))
# local t := ToPropertyKey(t) for a target's key, a number kept as it is:
# js.getProp and js.setProp make a number's key themselves, running no user
# code (see quietNative)
D(definition("propertyKeyIn", [("st", LState), ("stack", "(List Frame)"), ("t", "Nat")], LState,
             lets([("bReady", "Nat", "(project st nextBlock)"), ("bConvert", "Nat", "((project st nextBlock) + 1)")],
                  f"(open (nativeTo (sealOpen (blocks st 2) (ctor {C}Terminator.whenKind {ops(local('t'))} ({C}intKind) bReady bConvert) bConvert) stack \"js.toPropertyKey\" {ops(local('t'))} t bReady) bReady)")))
# t := ToNumeric(value), a call that ends the open block
D(definition("toNumericInto", [("st", LState), ("stack", "(List Frame)"), ("value", Operand), ("t", "Nat")], LState,
             lets([("next", "Nat", "(project st nextBlock)")],
                  "(open (nativeTo (blocks st 1) stack \"js.toNumeric\" %s t next) next)" % ops("value"))))
D(definition("floatInto", [("st", LState), ("fop", C + "BinOp"), ("a", Operand), ("b", Operand), ("dest", "Nat")], LState,
             f"(assign st (place dest) {FLOAT_BINARY} fop a b))"))
D(definition("unknownOf", [("value", Operand), ("known", "Bool"), ("rest", f"(List {Operand})")], f"(List {Operand})",
             "(if known then rest else (cons value rest))"))


# dest := a op b, where aNumber and bNumber tell an operand the lowering knows
# to be a number; the others (`unknown`) take one whenKind. Two numbers go to
# the operator's float statement. Another value goes, for an arithmetic-only
# operator (whose native is ToNumeric of each operand, then the float
# operation), through js.toNumeric of each (into two fresh temporaries) to
# that statement, and for any other (a string's +, a comparison's
# conversions) to the operator's native, both branches then joining. An
# operand is read where it is used: a temporary, or a value no user code can
# change (nodeOperand), so a native run again after a conversion reads the
# same operands.
D(definition("binaryInto", [("st", LState), ("stack", "(List Frame)"), ("op", J + "BinaryOp"), ("a", Operand), ("b", Operand),
                            ("aNumber", "Bool"), ("bNumber", "Bool"), ("dest", "Nat")], LState,
             match("(numberOp op)", "Option", {
                 "none": ([], "(native st stack (binaryName op) %s dest)" % ops("a", "b")),
                 "some": (["fop"], lets([
                     ("unknown", f"(List {Operand})", f"(unknownOf a aNumber (unknownOf b bNumber (nil {Operand})))"),
                     ("bFloat", "Nat", "(project st nextBlock)"), ("bOther", "Nat", "((project st nextBlock) + 1)"), ("bJoin", "Nat", "((project st nextBlock) + 2)"),
                     ("ta", "Nat", "(project st nextTemp)"), ("tb", "Nat", "((project st nextTemp) + 1)")],
                     match("unknown", "List", {
                         "nil": ([], "(floatInto st fop a b dest)"),
                         "cons": (["first", "more"], lets([
                             ("s1", LState, f"(jumpOpen (floatInto (sealOpen (blocks (temps st 2) 3) (ctor {C}Terminator.whenKind unknown ({C}intKind) bFloat bOther) bFloat) fop a b dest) bJoin bOther)"),
                             ("c1", LState, "(if aNumber then s1 else (toNumericInto s1 stack a ta))"),
                             ("c2", LState, "(if bNumber then c1 else (toNumericInto c1 stack b tb))")],
                             "(open (if (isArithmetic op) then (jump (floatInto c2 fop (if aNumber then a else %s) (if bNumber then b else %s) dest) bJoin) else (if (isStrict op) then (jump (nativeHere s1 (binaryName op) %s (place dest)) bJoin) else (nativeTo s1 stack (binaryName op) %s dest bJoin))) bJoin)"
                             % (local("ta"), local("tb"), ops("a", "b"), ops("a", "b"))))})))})))
# Strict equality. Its native never calls back into JS nor raises: a
# statement (nativeHere). Undefined is the one JS value whose core kind is
# the unit's (Js.Runtime's kindOf), so a comparison with undefined is one of
# the other operand's kind; a comparison with another constant that is no
# number (a string, null, a boolean) is its native alone, no number test.
D(definition("unitKind", [], "Nat", f"({C}valueKind {UNDEF})"))
D(definition("strictBinOp", [("op", J + "BinaryOp")], C + "BinOp",
             match("op", J + "BinaryOp", {"strictEq": ([], ctor(C + "BinOp.eq"))}, default=ctor(C + "BinOp.ne"))))
KIND_TY = f"(ctor {C}Ty.int (Js.Constants::numberBits) false)"
D(definition("kindIs", [("st", LState), ("op", J + "BinaryOp"), ("x", Operand), ("kind", "Nat"), ("dest", "Nat")], LState,
             lets([("t", "Nat", "(project st nextTemp)")],
                  f"(assign (assign (temps st 1) (place t) (ctor {C}Rvalue.kind x {KIND_TY})) (place dest) (ctor {C}Rvalue.binary (strictBinOp op) {local('t')} {const(f'(ctor {C}Value.int (Js.Constants::numberBits) false kind)')}))")))
D(definition("strictInto", [("st", LState), ("stack", "(List Frame)"), ("op", J + "BinaryOp"), ("a", Operand), ("b", Operand), ("aUndefined", "Bool"), ("bUndefined", "Bool"),
                            ("otherConstant", "Bool"), ("aNumber", "Bool"), ("bNumber", "Bool"), ("dest", "Nat")], LState,
             "(if aUndefined then (kindIs st op b (unitKind) dest) else (if bUndefined then (kindIs st op a (unitKind) dest) else "
             "(if otherConstant then (nativeHere st (binaryName op) %s (place dest)) else (binaryInto st stack op a b aNumber bNumber dest))))" % ops("a", "b")))
D(definition("switchOn", [("st", LState), ("test", Operand), ("yes", "Nat"), ("no", "Nat")], LState,
             f"(seal st (ctor {C}Terminator.switch test (cons (record {C}Arm {{value := 1, target := yes}}) (nil {C}Arm)) no))"))
# end the open block with a branch on ToBoolean(value), node `index`'s value:
# a switch on it for a node that always evaluates to a boolean, else one
# whenKind for a boolean and js.truthy (into local t) for any other value
D(definition("branchTruthy", [("st", LState), ("script", "Arena"), ("index", "Nat"), ("value", Operand), ("t", "Nat"),
                              ("yes", "Nat"), ("no", "Nat")], LState,
             lets([("bBoolean", "Nat", "(project st nextBlock)"), ("bConvert", "Nat", "((project st nextBlock) + 1)")],
                  "(if (isBooleanNode script index) then (switchOn st value yes no) else "
                  f"(switchOn (nativeHere (open (switchOn (sealOpen (blocks st 2) (ctor {C}Terminator.whenKind (cons value (nil {Operand})) ({C}booleanKind) bBoolean bConvert) bBoolean) value yes no) bConvert) \"js.truthy\" %s (place t)) {local('t')} yes no))"
                  % ops("value"))))
# The operand of node `index` when reading it evaluates nothing and no user
# code can change it: a literal, `this`, or a binding in the function's own
# frame that no inner function captures (js.makeArguments copies the
# arguments, so none aliases a parameter). Such a node is read where its value
# is used, not copied into a temporary first; a binding only where nothing
# evaluated between the node and that use can write it.
D(definition("ownLocal", [("script", "Arena"), ("rf", J + "Ref")], "(Option Nat)",
             match("rf", J + "Ref", {"local": (["slot"], f"(if (isCaptured script slot) then {none('Nat')} else {some('Nat', f'({BASE} + slot)')})")},
                   default=none("Nat"))))
D(definition("targetOwn", [("script", "Arena"), ("target", J + "Target")], "(Option Nat)",
             match("target", J + "Target", {"binding": (["rf"], "(ownLocal script rf)")}, default=none("Nat"))))
D(definition("constantOperand", [("node", J + "Node")], f"(Option {Operand})",
             match("node", J + "Node", {
                 "numberLit": (["bits"], some(Operand, const("(numberValue bits)"))),
                 "textLit": (["units"], some(Operand, const("(textValue units)"))),
                 "stringLit": (["text"], some(Operand, const("(textValue (Js.Values::textUnits text))"))),
                 "boolLit": (["b"], some(Operand, const(ctor(C + "Value.boolean", "b")))),
                 "nullLit": ([], some(Operand, const("(nullValue)"))),
                 "thisLit": ([], some(Operand, local(2)))},
                 default=none(Operand))))
# void of a constant (TypeScript's emit of undefined is void 0): undefined
D(definition("voidOperand", [("script", "Arena"), ("index", "Nat")], f"(Option {Operand})",
             match("(treeNode (project script nodes) index)", "Option", {"none": ([], none(Operand)), "some": (["node"], match("(constantOperand node)", "Option", {
                 "none": ([], none(Operand)), "some": (["o"], some(Operand, const(UNDEF)))}))})))
# whether node `index` is undefined, a constant (a constant global, or void of a constant)
D(definition("isUndefinedNode", [("script", "Arena"), ("index", "Nat")], "Bool",
             match("(treeNode (project script nodes) index)", "Option", {"none": ([], "false"), "some": (["node"], match("node", J + "Node", {
                 "read": (["rf"], match("(readConstant rf)", "Option", {"none": ([], "false"), "some": (["v"], f"(({C}valueKind v) =? (unitKind))")})),
                 "unary": (["op", "a"], match("(voidOperand script a)", "Option", {"none": ([], "false"), "some": (["o"], match("op", J + "UnaryOp", {"void": ([], "true")}, default="false"))}))},
                 default="false"))})))
# whether node `index` is a constant that is no number: a string, null or a boolean
D(definition("isOtherConstant", [("script", "Arena"), ("index", "Nat")], "Bool",
             match("(treeNode (project script nodes) index)", "Option", {"none": ([], "false"), "some": (["node"], match("node", J + "Node", {
                 "textLit": (["units"], "true"), "stringLit": (["text"], "true"), "nullLit": ([], "true"), "boolLit": (["b"], "true")},
                 default="false"))})))
D(definition("nodeOperand", [("script", "Arena"), ("fn", J + "Function"), ("index", "Nat")], f"(Option {Operand})",
             match("(treeNode (project script nodes) index)", "Option", {"none": ([], none(Operand)), "some": (["node"], match("node", J + "Node", {
                 "read": (["rf"], match("(ownLocal script rf)", "Option", {
                     "none": ([], match("(readConstant rf)", "Option", {"none": ([], none(Operand)), "some": (["v"], some(Operand, const("v")))})),
                     "some": (["n"], some(Operand, local("n")))})),
                 "unary": (["op", "a"], match("op", J + "UnaryOp", {"void": ([], "(voidOperand script a)")}, default=none(Operand)))},
                 default="(constantOperand node)"))})))
# the core kind of the values whose typeof is the text of node `index`, for
# the types that are one kind (Js.Runtime's kindOf)
D(definition("typeKind", [("script", "Arena"), ("index", "Nat")], "(Option Nat)",
             match("(treeNode (project script nodes) index)", "Option", {"none": ([], none("Nat")), "some": (["node"], match("node", J + "Node", {
                 "stringLit": (["text"], f'(if (prim equal text "number" : Bool) then {some("Nat", f"({C}intKind)")} else (if (prim equal text "boolean" : Bool) then {some("Nat", f"({C}valueKind (ctor {C}Value.boolean true))")} else '
                                         f'(if (prim equal text "undefined" : Bool) then {some("Nat", "(unitKind)")} else {none("Nat")})))')},
                 default=none("Nat")))})))
D(structure("KindTest", [("operand", Operand), ("kind", "Nat")]))
# typeof of a value read where it is used (nodeOperand), compared with a type that is one kind
D(definition("typeofSide", [("script", "Arena"), ("fn", J + "Function"), ("t", "Nat"), ("lit", "Nat")], "(Option KindTest)",
             match("(treeNode (project script nodes) t)", "Option", {"none": ([], none("KindTest")), "some": (["node"], match("node", J + "Node", {
                 "unary": (["op", "x"], match("op", J + "UnaryOp", {"typeOf": ([], match("(nodeOperand script fn x)", "Option", {"none": ([], none("KindTest")), "some": (["o"],
                     match("(typeKind script lit)", "Option", {"none": ([], none("KindTest")), "some": (["k"], some("KindTest", "(record KindTest {operand := o, kind := k})"))}))}))},
                     default=none("KindTest")))}, default=none("KindTest")))})))
D(definition("typeofTest", [("script", "Arena"), ("fn", J + "Function"), ("a", "Nat"), ("b", "Nat")], "(Option KindTest)",
             match("(typeofSide script fn a b)", "Option", {"none": ([], "(typeofSide script fn b a)"), "some": (["t"], some("KindTest", "t"))})))
# the name node `index` reads when it reads a global
D(definition("globalName", [("script", "Arena"), ("index", "Nat")], "(Option String)",
             match("(treeNode (project script nodes) index)", "Option", {"none": ([], none("String")), "some": (["node"], match("node", J + "Node", {
                 "read": (["rf"], match("rf", J + "Ref", {"global": (["name"], some("String", "name"))}, default=none("String")))},
                 default=none("String")))})))
D(definition("isQuiet", [("script", "Arena"), ("fn", J + "Function"), ("index", "Nat")], "Bool",
             match("(nodeOperand script fn index)", "Option", {"none": ([], "false"), "some": (["o"], "true")})))
D(definition("appendNats", [("front", "(List Nat)"), ("back", "(List Nat)")], "(List Nat)",
             match("front", "List", {"nil": ([], "back"), "cons": (["h", "t"], "(cons h (appendNats t back))")}),
             recursive="front"))
D(definition("propValues", [("props", f"(List {J}Property)"), ("back", "(List Nat)")], "(List Nat)",
             match("props", "List", {"nil": ([], "back"), "cons": (["h", "t"], "(cons (project h value) (propValues t back))")}),
             recursive="props"))
# Whether evaluating the expressions `pending` (and their subexpressions) can
# write no binding of the function's own frame: only an assignment or an
# update in the function's own code can (an own binding is one no inner
# function captures, and no other function sees it). A node that is no
# expression counts as one that may. Each node of the arena is visited at most
# once along the way (the subexpressions of distinct nodes are distinct), so
# the arena's size bounds the visits.
CHILDREN = {
    "unary": (["op", "a"], "(cons a rest)"),
    "binary": (["op", "a", "b"], "(cons a (cons b rest))"),
    "logical": (["op", "a", "b"], "(cons a (cons b rest))"),
    "conditional": (["c", "a", "b"], "(cons c (cons a (cons b rest)))"),
    "member": (["o", "key"], "(cons o rest)"),
    "index": (["o", "k"], "(cons o (cons k rest))"),
    "call": (["callee", "args"], "(cons callee (appendNats args rest))"),
    "callMember": (["o", "key", "args"], "(cons o (appendNats args %s))" % match("key", J + "Key", {"static": (["units"], "rest"), "computed": (["kn"], "(cons kn rest)")})),
    "construct": (["callee", "args"], "(cons callee (appendNats args rest))"),
    "sequence": (["ids"], "(appendNats ids rest)"),
    "arrayLit": (["ids"], "(appendNats ids rest)"),
    "objectLit": (["props"], "(propValues props rest)"),
}
LEAVES = "numberLit textLit stringLit boolLit nullLit thisLit read typeofGlobal functionLit".split()
D(definition("writesNoLocalFrom", [("fuel", "Nat"), ("script", "Arena"), ("pending", "(List Nat)")], "Bool",
             "(match fuel\n    | Nat.zero => false\n    | Nat.succ r => "
             + match("pending", "List", {"nil": ([], "true"), "cons": (["h", "rest"], match("(treeNode (project script nodes) h)", "Option", {
                 "none": ([], "false"),
                 "some": (["node"], match("node", J + "Node",
                     dict({k: ([f"x{i}" for i in range(n)], "(writesNoLocalFrom r script rest)") for k, n in TABLES[J + "Node"] if k in LEAVES},
                          **{k: (b, f"(writesNoLocalFrom r script {children})") for k, (b, children) in CHILDREN.items()}),
                     default="false"))}))}) + ")",
             recursive="fuel"))
D(definition("writesNoLocal", [("script", "Arena"), ("ids", "(List Nat)")], "Bool",
             "(writesNoLocalFrom ((project script size) + 1) script ids)"))
# Of nodes evaluated in order (a call's arguments, an array's elements), which
# are read where they are used rather than evaluated into their temporaries:
# a quiet one when no later one can write an own binding. `later`: the nodes
# after these, reversed; `clean`: whether none of them can write one.
D(definition("directFlags", [("script", "Arena"), ("fn", J + "Function"), ("later", "(List Nat)"), ("clean", "Bool"), ("acc", "(List Bool)")], "(List Bool)",
             match("later", "List", {"nil": ([], "acc"),
                                      "cons": (["h", "t"], "(directFlags script fn t (clean && (writesNoLocal script (cons h (nil Nat)))) (cons (clean && (isQuiet script fn h)) acc))")}),
             recursive="later"))
D(definition("reverseNats", [("ns", "(List Nat)"), ("acc", "(List Nat)")], "(List Nat)",
             match("ns", "List", {"nil": ([], "acc"), "cons": (["h", "t"], "(reverseNats t (cons h acc))")}),
             recursive="ns"))
D(definition("directOf", [("script", "Arena"), ("fn", J + "Function"), ("ids", "(List Nat)")], "(List Bool)",
             "(directFlags script fn (reverseNats ids (nil Nat)) true (nil Bool))"))
# node `index`'s operand, or local t's (where the node was evaluated)
D(definition("operandOr", [("script", "Arena"), ("fn", J + "Function"), ("index", "Nat"), ("t", "Nat")], Operand,
             match("(nodeOperand script fn index)", "Option", {"none": ([], local("t")), "some": (["o"], "o")})))
D(definition("headOr", [("bs", "(List Bool)")], "Bool", match("bs", "List", {"nil": ([], "false"), "cons": (["h", "t"], "h")})))
D(definition("tailOf", [("bs", "(List Bool)")], "(List Bool)", match("bs", "List", {"nil": ([], "(nil Bool)"), "cons": (["h", "t"], "t")})))
# the operands of nodes ids, from consecutive temporaries from start where not direct
D(definition("listOperands", [("script", "Arena"), ("fn", J + "Function"), ("ids", "(List Nat)"), ("start", "Nat"), ("direct", "(List Bool)")], f"(List {Operand})",
             match("ids", "List", {"nil": ([], f"(nil {Operand})"),
                                    "cons": (["h", "t"], f"(cons (if (headOr direct) then (operandOr script fn h start) else {local('start')}) (listOperands script fn t (start + 1) (tailOf direct)))")}),
             recursive="ids"))
# whether node `index` writes its destination once, as its last act, having
# read nothing from it: such a node can be evaluated straight into the local
# of a binding it is assigned to
D(definition("writesLast", [("script", "Arena"), ("index", "Nat")], "Bool",
             match("(treeNode (project script nodes) index)", "Option", {"none": ([], "false"), "some": (["node"], match("node", J + "Node",
                 {k: ([f"x{i}" for i in range(n)], "true") for k, n in TABLES[J + "Node"] if k in
                  "numberLit textLit stringLit boolLit nullLit thisLit read typeofGlobal arrayLit objectLit unary binary member index call callMember construct".split()},
                 default="false"))})))

# prepareTarget and objectProps call go, so they are written as tasks of a
# second function that takes go's fuel: they recurse only through `go`.
# LexLean has no mutual recursion between definitions, so both are folded
# into `go` as helpers taking the already-decremented fuel `r` and calling
# `go r` (which is defined first).
D(definition("targetLoc", [("script", "Arena"), ("target", J + "Target"), ("st", LState)], "Loc",
             match("target", J + "Target", {
                 "binding": (["rf"], "(refLoc script rf)"),
                 "member": (["o", "key"], f"(ctor Loc.property (project st nextTemp) {const('(textValue key)')})"),
                 "index": (["o", "k"], f"(ctor Loc.property (project st nextTemp) {local('((project st nextTemp) + 1)')})"),
                 "unsupported": (["w"], "(ctor Loc.invalid w)")})))
D(definition("countProps", [("items", f"(List {J}Property)")], "Nat",
             match("items", "List", {"nil": ([], "0"), "cons": (["h", "t"], "((countProps t) + 1)")}), recursive="items"))


# ------------------------------------------------------- realm internals --
# The prelude's internal functions (frontend/prelude.mjs preludeGlobals'
# `internal`): the realm binds each by its name non-writable and
# non-configurable (Js.Runtime's __declareInternal) before any code but the
# prelude's prologue runs, so that the name holds that function in every
# script, and a call of it by the name enters its body by path: the path of
# its body, its parameters' slots and whether it reads `arguments`.
PRELUDE_GLOBALS = json.loads(subprocess.run(["node", str(ROOT / "frontend/prelude.mjs"), "--globals"],
                                            check=True, capture_output=True, text=True).stdout)
D(structure("Internal", [("path", "String"), ("params", "(List Nat)"), ("usesArguments", "Bool")]))
D(definition("internalFunction", [("name", "String")], "(Option Internal)",
             let("key", "Bytes", "(UorXCore.Bits::bytes name)", name_switch("key", {
                 f["name"]: some("Internal", f"(record Internal {{path := {string(f['path'])}, params := {nat_list([str(p) for p in f['params']])}, usesArguments := {'true' if f['arguments'] else 'false'}}})")
                 for f in PRELUDE_GLOBALS["internal"]}, none("Internal")))))


# ---------------------------------------------------- stable global calls --
# The prologue the front end puts first in a program (frontend/front.mjs):
# __declareGlobal("x") for each var, then __declareFunction("f", function)
# for each function declaration, which binds the global f before any
# statement runs.
DECLARE_GLOBAL = "__declareGlobal"
DECLARE_FUNCTION = "__declareFunction"
# the name the realm gives the global object (Js.Runtime's realm)
GLOBAL_OBJECT = "globalThis"
D(definition("nodeOr", [("script", "Arena"), ("index", "Nat")], J + "Node",
             match("(treeNode (project script nodes) index)", "Option", {"none": ([], ctor(J + "Node.emptyStmt")), "some": (["node"], "node")})))
D(definition("isName", [("name", "String"), ("wanted", "String")], "Bool", "(prim equal name wanted : Bool)"))
D(definition("containsName", [("names", "(List String)"), ("name", "String")], "Bool",
             match("names", "List", {"nil": ([], "false"), "cons": (["h", "t"], "(if (isName h name) then true else (containsName t name))")}),
             recursive="names"))
D(definition("countName", [("names", "(List String)"), ("name", "String")], "Nat",
             match("names", "List", {"nil": ([], "0"), "cons": (["h", "t"], "(if (isName h name) then ((countName t name) + 1) else (countName t name))")}),
             recursive="names"))
# What a script's nodes can do to the global object by a name: the globals
# they name (read or write) and those they write (an assignment, an update, a
# for-in), whether they read the global object itself, and how many of them
# read __declareFunction.
D(structure("GlobalScan", [("named", "(List String)"), ("written", "(List String)"), ("reached", "Bool"), ("declares", "Nat")]))
D(definition("scanWrite", [("acc", "GlobalScan"), ("target", J + "Target")], "GlobalScan",
             match("target", J + "Target", {"binding": (["rf"], match("rf", J + "Ref", {"global": (["name"],
                 "(record GlobalScan {named := (cons name (project acc named)), written := (cons name (project acc written)), reached := (project acc reached), declares := (project acc declares)})")}, default="acc"))},
                   default="acc")))
# (the prologue's callees, built-ins of the realm, are counted, not named)
D(definition("scanRead", [("acc", "GlobalScan"), ("name", "String")], "GlobalScan",
             f"(if (isName name {string(DECLARE_FUNCTION)}) then (record GlobalScan {{named := (project acc named), written := (project acc written), reached := (project acc reached), declares := ((project acc declares) + 1)}}) else "
             f"(if (isName name {string(DECLARE_GLOBAL)}) then acc else "
             f"(record GlobalScan {{named := (cons name (project acc named)), written := (project acc written), reached := ((project acc reached) || (isName name {string(GLOBAL_OBJECT)})), declares := (project acc declares)}})))"))
SCAN_NODE = match("h", J + "Node", {
    "read": (["rf"], match("rf", J + "Ref", {"global": (["name"], "(scanRead acc name)")}, default="acc")),
    "assign": (["o", "target", "v"], "(scanWrite acc target)"),
    "update": (["o", "p", "target"], "(scanWrite acc target)"),
    "forInStmt": (["target", "o", "b"], "(scanWrite acc target)")}, default="acc")
# a program's nodes as arenaOf fills them (setNode), counted and scanned on the way
D(structure("Filled", [("tree", "NodeTree"), ("count", "Nat"), ("scan", "GlobalScan")]))
D(definition("fillScan", [("tree", "NodeTree"), ("items", f"(List {J}Node)"), ("index", "Nat"), ("acc", "GlobalScan")], "Filled",
             match("items", "List", {"nil": ([], "(record Filled {tree := tree, count := index, scan := acc})"),
                                      "cons": (["h", "t"], f"(fillScan (setNode tree index h) t (index + 1) {SCAN_NODE})")}),
             recursive="items"))
# The prologue's declarations, from the program's first statement while each
# is one: every name __declareFunction binds, and those it binds to a
# function that takes no captures (a function declaration of the top level).
# A declaration's arguments are literals, so no user code runs before the
# last of them.
D(structure("Prologue", [("stable", "(List Stable)"), ("names", "(List String)"), ("vars", "(List String)"), ("declares", "Nat")]))
D(definition("closureFree", [("script", "Arena"), ("index", "Nat")], "Bool",
             match("(treeFunction (project script functions) index)", "Option", {"none": ([], "false"), "some": (["f"],
                 "(" + match("(project f captures)", "List", {"nil": ([], "true"), "cons": (["h", "t"], "false")}) + " && "
                 + match("(project f selfSlot)", "Option", {"none": ([], "true"), "some": (["x"], "false")}) + ")")})))
DECLARED = "(record Prologue {stable := (if (closureFree script k) then (cons (record Stable {name := name, function := k}) (project acc stable)) else (project acc stable)), names := (cons name (project acc names)), vars := (project acc vars), declares := ((project acc declares) + 1)})"
DECLARED_VAR = "(record Prologue {stable := (project acc stable), names := (project acc names), vars := (cons name (project acc vars)), declares := (project acc declares)})"
D(definition("prologueStep", [("script", "Arena"), ("statement", "Nat"), ("acc", "Prologue")], "(Option Prologue)",
             match("(nodeOr script statement)", J + "Node", {"exprStmt": (["e"], match("(nodeOr script e)", J + "Node", {"call": (["c", "args"],
                 match("(globalName script c)", "Option", {"none": ([], none("Prologue")), "some": (["callee"],
                     match("args", "List", {"nil": ([], none("Prologue")), "cons": (["a0", "rest"], match("(nodeOr script a0)", J + "Node", {"stringLit": (["name"],
                         f"(if (isName callee {string(DECLARE_GLOBAL)}) then "
                         + match("rest", "List", {"nil": ([], some("Prologue", DECLARED_VAR))}, default=none("Prologue"))
                         + f" else (if (isName callee {string(DECLARE_FUNCTION)}) then "
                         + match("rest", "List", {"cons": (["a1", "more"], match("more", "List", {"nil": ([], match("(nodeOr script a1)", J + "Node", {"functionLit": (["k"], some("Prologue", DECLARED))}, default=none("Prologue")))}, default=none("Prologue")))}, default=none("Prologue"))
                         + f" else {none('Prologue')}))")}, default=none("Prologue")))}))}))}, default=none("Prologue")))}, default=none("Prologue"))))
D(definition("prologueOf", [("script", "Arena"), ("ids", "(List Nat)"), ("acc", "Prologue")], "Prologue",
             match("ids", "List", {"nil": ([], "acc"), "cons": (["h", "t"], match("(prologueStep script h acc)", "Option", {
                 "none": ([], "acc"), "some": (["next"], "(prologueOf script t next)")}))}),
             recursive="ids"))


def optional(x, rest):
    """the node an Option Nat `x` holds, if any, before the nodes `rest`"""
    return match(x, "Option", {"none": ([], rest), "some": ([x + "v"], f"(cons {x}v {rest})")})


def optional_list(x, rest):
    """the nodes an Option (List Nat) `x` holds, if any, before the nodes `rest`"""
    return match(x, "Option", {"none": ([], rest), "some": ([x + "v"], f"(appendNats {x}v {rest})")})


D(definition("caseNodes", [("cases", f"(List {J}Case)"), ("rest", "(List Nat)")], "(List Nat)",
             match("cases", "List", {"nil": ([], "rest"), "cons": (["c", "t"], "(caseNodes t " + match("(project c test)", "Option", {"none": ([], "(appendNats (project c body) rest)"), "some": (["x"], "(cons x (appendNats (project c body) rest))")}) + ")")}),
             recursive="cases"))
D(definition("targetNodes", [("target", J + "Target"), ("rest", "(List Nat)")], "(List Nat)",
             match("target", J + "Target", {"member": (["o", "key"], "(cons o rest)"), "index": (["o", "k"], "(cons o (cons k rest))")}, default="rest")))
# the children of a node that is no expression (CHILDREN), before the nodes `rest`
STATEMENT_CHILDREN = {
    "assign": (["o", "target", "v"], "(targetNodes target (cons v rest))"),
    "update": (["op", "p", "target"], "(targetNodes target rest)"),
    "deleteProp": (["target"], "(targetNodes target rest)"),
    "exprStmt": (["e"], "(cons e rest)"),
    "blockStmt": (["ids"], "(appendNats ids rest)"),
    "ifStmt": (["c", "a", "b"], "(cons c (cons a %s))" % optional("b", "rest")),
    "whileStmt": (["c", "b"], "(cons c (cons b rest))"),
    "doWhileStmt": (["b", "c"], "(cons b (cons c rest))"),
    "forStmt": (["i", "c", "u", "b"], "(cons b %s)" % optional("i", optional("c", optional("u", "rest")))),
    "forInStmt": (["target", "o", "b"], "(targetNodes target (cons o (cons b rest)))"),
    "returnStmt": (["v"], optional("v", "rest")),
    "throwStmt": (["e"], "(cons e rest)"),
    "tryStmt": (["body", "param", "handler", "fin"], "(appendNats body %s)" % optional_list("handler", optional_list("fin", "rest"))),
    "switchStmt": (["d", "cases"], "(cons d (caseNodes cases rest))"),
    "labeledStmt": (["l", "b"], "(cons b rest)"),
}
# Whether the nodes `pending` of one function (not those of the functions it
# makes) read `this`. Each node is visited at most once, so the arena's size
# bounds the visits; running out of fuel answers that they may.
D(definition("readsThisFrom", [("fuel", "Nat"), ("script", "Arena"), ("pending", "(List Nat)")], "Bool",
             "(match fuel\n    | Nat.zero => true\n    | Nat.succ r => "
             + match("pending", "List", {"nil": ([], "false"), "cons": (["h", "rest"], match("(nodeOr script h)", J + "Node",
                 dict({"thisLit": ([], "true")},
                      **{k: (b, f"(readsThisFrom r script {children})") for k, (b, children) in {**CHILDREN, **STATEMENT_CHILDREN}.items()}),
                 default="(readsThisFrom r script rest)"))}) + ")",
             recursive="fuel"))
# whether a script reading or writing the global `name` reaches an own data
# property of the global object: one of the realm's (Js.Runtime's
# realmGlobal) or one the script's prologue declares
D(definition("ownGlobal", [("pro", "Prologue"), ("name", "String")], "Bool",
             "((Js.Runtime::realmGlobal name) || ((containsName (project pro names) name) || (containsName (project pro vars) name)))"))
D(definition("allOwn", [("pro", "Prologue"), ("names", "(List String)")], "Bool",
             match("names", "List", {"nil": ([], "true"), "cons": (["h", "t"], "((ownGlobal pro h) && (allOwn pro t))")}),
             recursive="names"))
# the prologue's functions that a script may call by a stable name: declared
# once, never written by name (by the script or the prelude), and read by the
# script somewhere
D(definition("candidates", [("items", "(List Stable)"), ("pro", "Prologue"), ("scan", "GlobalScan")], "(List Stable)",
             match("items", "List", {"nil": ([], "(nil Stable)"), "cons": (["h", "t"], lets([("rest", "(List Stable)", "(candidates t pro scan)"), ("name", "String", "(project h name)")],
                 "(if ((containsName (project scan named) name) && (((countName (project pro names) name) =? 1) && ((not (containsName (project scan written) name)) && (not (Js.Runtime::realmWritten name))))) then (cons h rest) else rest)"))}),
             recursive="items"))
# Whether every function of a script is its own: none a stub that names
# another's body (Js.Syntax::Function path), such as another module's wrapper
# (frontend/modules.mjs), whose code the scan never saw
D(definition("ownFunctions", [("fns", f"(List {J}Function)")], "Bool",
             match("fns", "List", {"nil": ([], "true"), "cons": (["h", "t"], match("(project h path)", "Option", {
                 "none": ([], "(ownFunctions t)"), "some": (["named"], "false")}))}),
             recursive="fns"))
# A script's stable global functions: those its prologue binds, once, to a
# function that takes no captures and that nothing binds again, so that the
# global holds that function whenever a call reads it (the prologue having
# run first). A global is bound again by a write by its name (the script's or
# the prelude's: frontend/prelude.mjs preludeGlobals), by __declareFunction,
# or by a write through the global object. The script is sealed, the global
# object out of its reach, when it never reads globalThis, nor `this` at its
# top level, nor __declareFunction but in its prologue's calls (which run no
# user code), and every global that it or the prelude names is an own data
# property of the global object (ownGlobal): then no read or write by a name
# reaches the global object's prototypes, where an accessor would receive the
# global object as `this`. All this holds only of code the scan saw: the
# script must run no code but its own and the prelude's, so a script that
# names another's body (ownFunctions: a program of modules' entry script,
# which requires other modules) is not sealed. Whether it is sealed is asked
# only when it has functions to call so.
D(definition("sealed", [("script", "Arena"), ("main", J + "Function"), ("pro", "Prologue"), ("scan", "GlobalScan"), ("fns", f"(List {J}Function)")], "Bool",
             f"((ownFunctions fns) && ((not (project scan reached)) && (((project scan declares) =? (project pro declares)) && ((not (containsName (project pro names) {string(DECLARE_GLOBAL)})) && ((not (containsName (project pro names) {string(DECLARE_FUNCTION)})) && "
             "((allOwn pro (Js.Runtime::realmNeeds)) && ((not (readsThisFrom ((project script size) + 1) script (project main body))) && (allOwn pro (project scan named)))))))))"))
D(definition("stableFunctions", [("script", "Arena"), ("scan", "GlobalScan"), ("fns", f"(List {J}Function)")], "(List Stable)",
             match("(treeFunction (project script functions) (project script entry))", "Option", {"none": ([], "(nil Stable)"), "some": (["main"], lets([
                 ("pro", "Prologue", "(prologueOf script (project main body) (record Prologue {stable := (nil Stable), names := (nil String), vars := (nil String), declares := 0}))"),
                 ("found", "(List Stable)", "(candidates (project pro stable) pro scan)")],
                 match("found", "List", {"nil": ([], "found"), "cons": (["h", "t"], "(if (sealed script main pro scan fns) then found else (nil Stable))")})))})))
D(definition("stableFunction", [("items", "(List Stable)"), ("name", "String")], "(Option Nat)",
             match("items", "List", {"nil": ([], none("Nat")), "cons": (["h", "t"], f"(if (isName (project h name) name) then {some('Nat', '(project h function)')} else (stableFunction t name))")}),
             recursive="items"))


# ------------------------------------------------------- functions, program --

def body_of(path, arity, locals_, blocks):
    return f"(UorXCore.Eval::bodyOf {path} {arity} {locals_} {blocks} 0 (ctor Option.none [Bool]))"


D(definition("propOperands", [("props", f"(List {J}Property)"), ("start", "Nat")], f"(List {Operand})",
             match("props", "List", {"nil": ([], f"(nil {Operand})"),
                                      "cons": (["h", "t"], f"(cons {const('(textValue (project h key))')} (cons {local('start')} (propOperands t (start + 1))))")}),
             recursive="props"))
D(definition("go", GO_PARAMS, LState, GO_BODY, recursive="fuel"))
# a function's blocks by index: a Braun tree of the right size, every item an
# empty block, then each emitted block set into it (a block emitted twice: the
# later one stands). The empty trees of sizes n and n+1 are built together
# from those of about n/2 (core's blankTwin), sharing their subtrees.
D(definition("emptyBlock", [], Block,
             f"(record {Block} {{statements := (nil {Statement}), terminator := (ctor {C}Terminator.unreachable), catch := (ctor Option.none [{Place}])}})"))
EMPTY_BLOCK = "(emptyBlock)"
braun_tree("BlockTree", Block, "blockAt", "setBlock")
D(structure("BlockTwin", [("smaller", "BlockTree"), ("larger", "BlockTree")]))


def blank_node(left, right):
    return f"(ctor BlockTree.branch {EMPTY_BLOCK} (project below {left}) (project below {right}))"


def blank_twin(smaller, larger):
    return f"(record BlockTwin {{smaller := {blank_node(*smaller)}, larger := {blank_node(*larger)}}})"


BLANK_BASE = f"(record BlockTwin {{smaller := (ctor BlockTree.leaf), larger := (ctor BlockTree.branch {EMPTY_BLOCK} (ctor BlockTree.leaf) (ctor BlockTree.leaf))}})"
D(definition("blankTwin", [("fuel", "Nat"), ("count", "Nat")], "BlockTwin",
             f"(match fuel\n    | Nat.zero => {BLANK_BASE}\n    | Nat.succ rest => (if (count =? 0) then {BLANK_BASE} else "
             + lets([("half", "Nat", f"(prim quotient count {BRAUN} 0 : Nat)")],
                    f"(if ((prim remainder count {BRAUN} 0 : Nat) =? 1) then "
                    + lets([("below", "BlockTwin", "(blankTwin rest half)")], blank_twin(("smaller", "smaller"), ("larger", "smaller")))
                    + " else "
                    + lets([("below", "BlockTwin", "(blankTwin rest (prim subtract half 1 : Nat))")], blank_twin(("larger", "smaller"), ("larger", "larger")))
                    + ")") + "))",
             recursive="fuel"))
D(definition("getBlock", [("tree", "BlockTree"), ("index", "Nat")], Block,
             match("(blockAt tree index)", "Option", {"none": ([], EMPTY_BLOCK), "some": (["x"], "x")})))
D(definition("fillBlocks", [("tree", "BlockTree"), ("done", "(List Emitted)")], "BlockTree",
             match("done", "List", {"nil": ([], "tree"),
                                     "cons": (["h", "t"], "(setBlock (fillBlocks tree t) (project h index) (project h block))")}),
             recursive="done"))
# Where a jump to block j goes: on through blocks that hold no statement and
# only jump (an if's arm with nothing after it, a loop body's end), to the
# first that does something. `fuel` (the block count) bounds the walk, so a
# loop of such blocks (an empty `while (true)`) ends it. A block's catch is
# read only when a raise lands there (its unwind), never on a jump.
D(definition("finalTarget", [("fuel", "Nat"), ("tree", "BlockTree"), ("j", "Nat")], "Nat",
             "(match fuel\n    | Nat.zero => j\n    | Nat.succ r => "
             + lets([("blk", Block, "(getBlock tree j)")],
                    match("(project blk statements)", "List", {"nil": ([], match("(project blk terminator)", Term, {"jump": (["k"], "(finalTarget r tree k)")}, default="j")),
                                                               "cons": (["h", "t"], "j")}))
             + ")", recursive="fuel"))
D(definition("retargetArms", [("fuel", "Nat"), ("tree", "BlockTree"), ("arms", f"(List {C}Arm)")], f"(List {C}Arm)",
             match("arms", "List", {"nil": ([], f"(nil {C}Arm)"),
                                     "cons": (["a", "t"], f"(cons (record {C}Arm {{value := (project a value), target := (finalTarget fuel tree (project a target))}}) (retargetArms fuel tree t))")}),
             recursive="arms"))
# a branch whose every way on goes where its jump would (finalTarget); a
# call's return is left where it is, a block of its own as a rule, as
# lowering is paid on every load
D(definition("retarget", [("fuel", "Nat"), ("tree", "BlockTree"), ("term", Term)], Term,
             match("term", Term, {
                 "jump": (["j"], f"(ctor {C}Terminator.jump (finalTarget fuel tree j))"),
                 "switch": (["op", "arms", "otherwise"], f"(ctor {C}Terminator.switch op (retargetArms fuel tree arms) (finalTarget fuel tree otherwise))"),
                 "whenKind": (["ops", "kind", "yes", "no"], f"(ctor {C}Terminator.whenKind ops kind (finalTarget fuel tree yes) (finalTarget fuel tree no))"),
},
                   default="term")))
# A block that ends in a jump to a block whose terminator is not a native call
# takes that block's statements and terminator in place of the jump (a native
# call keeps a block of its own, see callWith): a join, a loop's test, runs one
# step sooner.
# Each block is threaded from the blocks as emitted, so a block is copied at
# most once into each jump to it.
D(definition("appendStatements", [("front", f"(List {Statement})"), ("back", f"(List {Statement})")], f"(List {Statement})",
             match("front", "List", {"nil": ([], "back"), "cons": (["h", "t"], "(cons h (appendStatements t back))")}),
             recursive="front"))
THREADED = f"(record {Block} {{statements := (appendStatements (project b statements) (project next statements)), terminator := (retarget fuel tree (project next terminator)), catch := (project b catch)}})"
RETARGETED = f"(record {Block} {{statements := (project b statements), terminator := (retarget fuel tree (project b terminator)), catch := (project b catch)}})"
D(definition("threadBlock", [("fuel", "Nat"), ("tree", "BlockTree"), ("b", Block)], Block,
             match("(project b terminator)", Term, {
                 "jump": (["j"], lets([("next", Block, "(getBlock tree (finalTarget fuel tree j))")],
                                      match("(project next terminator)", Term, {"call": (["c"], match("(project c callee)", C + "Callee", {"native": (["name"], RETARGETED)}, default=THREADED))}, default=THREADED)))},
                   default=RETARGETED)))
D(definition("threadedBlocks", [("count", "Nat"), ("i", "Nat"), ("tree", "BlockTree"), ("fuel", "Nat")], f"(List {Block})",
             f"(match count\n    | Nat.zero => (nil {Block})\n    | Nat.succ r => (cons (threadBlock fuel tree (getBlock tree i)) (threadedBlocks r (i + 1) tree fuel)))",
             recursive="count"))
D(definition("assembleBlocks", [("count", "Nat"), ("done", "(List Emitted)")], f"(List {Block})",
             "(threadedBlocks count 0 (fillBlocks (project (blankTwin count count) smaller) done) count)"))
D(definition("localTypes", [("count", "Nat")], f"(List {C}Ty)",
             f"(match count\n    | Nat.zero => (nil {C}Ty)\n    | Nat.succ r => (cons (ctor {C}Ty.other \"js\") (localTypes r)))",
             recursive="count"))
# go's fuel bounds its depth. Along any path each node is entered once and
# passes through at most one frame of each task kind before reaching a child,
# and a list task spends one level per element (each element is a child of
# one node, so all lists together hold at most `size` elements).
D(definition("loweringFuel", [("script", "Arena")], "Nat",
             f"(prim multiply {len(task_arms) + 2} ((project script size) + 1) : Nat)"))


def block(stmts, term, catch=None):
    return (f"(record {Block} {{statements := {lst(Statement, stmts)}, terminator := {term}, "
            f"catch := (ctor Option.none [{Place}])}})")


def call_term(dest, callee, args, target):
    return (f"(ctor {C}Terminator.call (record {C}Call {{destination := {dest}, callee := {callee}, args := {lst(Operand, args)}, "
            f"context := (nil {Operand}), target := (ctor Option.some [Nat] {target}), unwind := (ctor Option.none [Nat]), "
            f"onReturn := (ctor Option.none [String]), site := (ctor Option.none [{C}Span])}}))")


EXIT = f"(ctor {C}Terminator.exit)"
D(definition("lowerFunction", [("arena", "Arena"), ("ns", "String"), ("path", "String"), ("index", "Nat"), ("fn", J + "Function")], C + "Body", lets([
    ("script", "Arena", "(record Arena {nodes := (project arena nodes), functions := (project arena functions), entry := (project arena entry), resultSlot := (project arena resultSlot), size := (project arena size), captured := (capturedSlots (project fn bindings) 0), stable := (project arena stable)})"),
    ("st0", LState, f"(record LState {{done := (nil Emitted), cur := 0, stmts := (nil {Statement}), catchAt := (ctor Option.none [{Place}]), nextBlock := 1, nextTemp := ({BASE} + (countBindings (project fn bindings))), maxTemp := ({BASE} + (countBindings (project fn bindings)))}})"),
    ("s1", LState, "(initBindings st0 fn (project fn bindings) 0)"),
    ("s2", LState, "(enterParams s1 script fn)"),
    ("s3", LState, match("(project fn argumentsSlot)", "Option", {"none": ([], "s2"), "some": (["slot"], lets([
        ("ta", "Nat", "(project s2 nextTemp)"),
        ("a1", LState, f"(nativeHere (temps s2 1) \"js.makeArguments\" (cons {local(3)} (nil {Operand})) (place ta))")],
        f"(assign a1 (slotPlace script slot) {rv_value(local('ta'))})"))})),
    ("s4", LState, match("(project fn selfSlot)", "Option", {"none": ([], "s3"), "some": (["slot"],
        f"(assign s3 (slotPlace script slot) {rv_value(copy('(capturePlace (countCaptures (project fn captures)))'))})")})),
    ("s5", LState, "(hoistFunctions s4 script ns fn (project fn hoisted))"),
    ("s6", LState, match("(project fn refused)", "Option", {
        "none": ([], "(go (loweringFuel script) script ns fn (nil Frame) (ctor Task.stmts (project fn body)) s5)"),
        "some": (["what"], "(other s5 what)")})),
    ("isEntry", "Bool", "(index =? (project script entry))"),
    ("result", Operand, match("(project script resultSlot)", "Option", {
        "none": ([], const(UNDEF)),
        "some": (["slot"], f"(if isEntry then {read('(slotPlace script slot)')} else {const(UNDEF)})")})),
    ("s7", LState, f"(seal (assign s6 (place 0) (ctor {C}Rvalue.value result)) (ctor {C}Terminator.exit))")],
    body_of("path", 3, "(localTypes (tempsUsed s7))",
                "(assembleBlocks (project s7 nextBlock) (project s7 done))"))))
# a script's own functions; one that names another's body (a stub) is not lowered
D(definition("lowerFunctions", [("script", "Arena"), ("ns", "String"), ("fns", f"(List {J}Function)"), ("index", "Nat")], f"(List {C}Body)",
             match("fns", "List", {"nil": ([], f"(nil {C}Body)"),
                                    "cons": (["h", "t"], match("(project h path)", "Option", {
                                        "none": ([], "(cons (lowerFunction script ns (functionPath ns index) index h) (lowerFunctions script ns t (index + 1)))"),
                                        "some": (["named"], "(lowerFunctions script ns t (index + 1))")}))}),
             recursive="fns"))
# js/native: the body every built-in function object's closure names; the
# closure's one capture names the built-in
D(definition("nativeBody", [], C + "Body", body_of(
    '"js/native"', 3, "(localTypes 4)", lst(Block, [
        block([], call_term(place(0), f'(ctor {C}Callee.native "js.invokeBuiltin")',
                            [local(1), local(2), local(3)], 1)),
        block([], EXIT)]))))
D(definition("arenaOf", [("script", J + "Script")], "Arena",
             "(record Arena {nodes := (fillNodes (ctor NodeTree.leaf) (project script nodes) 0), functions := (fillFunctions (ctor FunctionTree.leaf) (project script functions) 0), entry := (project script entry), resultSlot := (project script resultSlot), size := (countNodes (project script nodes)), captured := 0, stable := (nil Stable)})"))
# a program's arena, with its stable global functions
D(definition("programArena", [("script", J + "Script")], "Arena",
             lets([("filled", "Filled", "(fillScan (ctor NodeTree.leaf) (project script nodes) 0 (record GlobalScan {named := (nil String), written := (nil String), reached := false, declares := 0}))"),
                   ("a", "Arena", "(record Arena {nodes := (project filled tree), functions := (fillFunctions (ctor FunctionTree.leaf) (project script functions) 0), entry := (project script entry), resultSlot := (project script resultSlot), size := (project filled count), captured := 0, stable := (nil Stable)})")],
                  "(record Arena {nodes := (project a nodes), functions := (project a functions), entry := (project a entry), resultSlot := (project a resultSlot), size := (project a size), captured := 0, stable := (stableFunctions a (project filled scan) (project script functions))})")))
# js/host: the body of the global __host(name, ...args). Its one host call
# stops the run with Outcome.effect "js" [the arguments] and the store;
# Verdant performs the capability the first argument names and resumes the
# run with its answer (UorXCore.Eval::resumeEffect), which __host returns.
D(definition("hostBody", [], C + "Body", body_of(
    '"js/host"', 3, "(localTypes 4)", lst(Block, [
        block([], call_term(place(0), f'(ctor {C}Callee.host "js")', [local(3)], 1)),
        block([], EXIT)]))))
# js/main: set up the realm (js.realm) and run the prelude's top level, then
# the program's, both with the global object as `this` and no arguments; the
# run's result is the program's (the observer's `__result`). Between the two,
# the host call "js.prelude" stops the run with the store the prelude leaves,
# the same for every program: the host keeps it as a κ checkpoint and starts
# later units there (Js.Driver::fromCheckpoint).
D(definition("preludeCheckpoint", [], "String", '"js.prelude"'))
D(definition("linkedMain", [("prelude", "String"), ("program", "String")], C + "Body", body_of(
    '"js/main"', 0, "(localTypes 4)", lst(Block, [
        block([], call_term(place(1), f'(ctor {C}Callee.native "js.realm")', [], 1)),
        block([f"(ctor {C}Statement.assign {place(2)} (ctor {C}Rvalue.aggregate (ctor {C}Agg.tuple) (nil {Operand})))"],
              call_term(place(3), f"(ctor {C}Callee.body prelude)", [local(2), local(1), local(2)], 2)),
        block([], call_term(place(3), f'(ctor {C}Callee.host (preludeCheckpoint))', [], 3)),
        block([], call_term(place(0), f"(ctor {C}Callee.body program)", [local(2), local(1), local(2)], 4)),
        block([], EXIT)]))))
# JS has no pointer values: no pointer width (core reads none for a JS program)
D(definition("programOf", [("main", C + "Body"), ("bodies", f"(List {C}Body)")], C + "Program",
             f"(record {C}Program {{bodies := (cons main (cons (nativeBody) (cons (hostBody) bodies))), "
             f"dictionary := (nil {C}Binding), pointerWidth := 0, bigEndian := false, globals := 0}})"))
# A unit: the program's own functions (namespace "") and js/main. It carries
# no prelude body: a call of one stops with Outcome.effect "uor.load" [path]
# and the host answers with the library object of that path (Js.Library).
D(definition("programMain", [("script", J + "Script")], C + "Body",
             "(linkedMain (functionPath \"p\" (Js.Constants::topLevelFunction)) (functionPath \"\" (project script entry)))"))
# The realm a unit's js/main stops in at "js.prelude": js/main of a program
# that names no function of its own (it never runs past the checkpoint).
D(definition("realmMain", [], C + "Body",
             "(linkedMain (functionPath \"p\" (Js.Constants::topLevelFunction)) (functionPath \"\" 0))"))
D(definition("lowerScript", [("script", J + "Script")], C + "Program",
             "(programOf (programMain script) (lowerFunctions (programArena script) \"\" (project script functions) 0))"))
# A library object (Js.Syntax::Body, frontend/library.mjs and modules.mjs):
# one function alone as the script's function 0, lowered under the body's
# path; each function it creates is a stub that names its own body's path
D(definition("lowerLibrary", [("body", J + "Body")], C + "Body",
             lets([("unit", J + "Script", "(project body script)")],
                  match("(project unit functions)", "List", {
                      "nil": ([], body_of("(project body path)", 3, f"(nil {C}Ty)", f"(nil {Block})")),
                      "cons": (["f", "rest"], "(lowerFunction (arenaOf unit) \"p\" (project body path) 0 f)")}))))

out = ROOT / "src/Js/Lower.lex.tex"
out.write_text(module("Js.Lower", ["Js.Constants", "UorXCore.Syntax", "UorXCore.Bits", "UorXCore.Eval", "Js.Syntax", "Js.Values", "Js.Runtime"], decls))
print("wrote", out, sum(len(d) for d in decls), "bytes")
