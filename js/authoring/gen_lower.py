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
import pathlib
from lex import *  # noqa
from gen_constants import VALUE

generating("Js.Lower")

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent

C = CORE
J = JS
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
D(inductive("Loc", [("place", [Place]), ("global", ["String"]), ("property", ["Nat", Operand]),
                    ("invalid", ["String"])]))

# ---------------------------------------------------------- small helpers --

TOP = "Syntax::"
SIGNED0 = f"(record {C}Signed {{negative := false, magnitude := 0}})"


def place(n):
    return f"(place {n})"


def copy(p):
    return ctor(C + "Operand.copy", p)


def const(v):
    return ctor(C + "Operand.constant", ctor(C + "Const.value", v))


def rv_value(op):
    return ctor(C + "Rvalue.value", op)


UNDEF = ctor(C + "Value.unit")
# a binary64 operation of core (Float's), its operator and operands to follow
FLOAT_BINARY = f"(ctor {C}Rvalue.floatBinary (Js.Constants::exponentBits) (Js.Constants::fractionBits)"
D(inductive("Task", [
    ("expr", ["Nat", "Nat"]),               # node, destination local
    ("each", ["(List Nat)", "Nat"]),         # nodes evaluated in order into one destination
    ("exprs", ["(List Nat)", "Nat"]),        # nodes into consecutive locals from the second field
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
# a script's functions are named js/<ns>f<i>: ns is "" for a program and "p"
# for the prelude (see lowerScript and lowerLibrary)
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
D(definition("seal", [("st", LState), ("term", Term)], LState,
             f"(record LState {{done := (cons (record Emitted {{index := (project st cur), block := (record {Block} {{statements := (reverseOnto (project st stmts) (nil {Statement})), terminator := term, catch := (project st catchAt)}})}}) (project st done)), cur := (project st cur), stmts := (nil {Statement}), catchAt := (ctor Option.none [{Place}]), nextBlock := (project st nextBlock), nextTemp := (project st nextTemp), maxTemp := (project st maxTemp)}})"))
D(definition("branch", [("st", LState), ("test", "Nat"), ("yes", "Nat"), ("no", "Nat")], LState,
             f"(seal st (ctor {C}Terminator.switch {copy(place('test'))} (cons (record {C}Arm {{value := 1, target := yes}}) (nil {C}Arm)) no))"))
# The arena as Braun trees (node i: the root for 0, else the left subtree's
# (i-1)/2 for odd i, the right subtree's i/2-1 for even i), so a node is
# found in O(log n) and lowering a script is O(n log n), not O(n^2).
for nm, T in (("Node", J + "Node"), ("Function", J + "Function")):
    D(inductive(f"{nm}Tree", [("leaf", []), ("branch", [T, f"{nm}Tree", f"{nm}Tree"])]))
    D(definition(f"alternate{nm}s", [("items", f"(List {T})"), ("keep", "Bool")], f"(List {T})",
                 match("items", "List", {"nil": ([], f"(nil {T})"),
                                          "cons": (["h", "t"], f"(if keep then (cons h (alternate{nm}s t false)) else (alternate{nm}s t true))")}),
                 recursive="items"))
    D(definition(f"{nm[0].lower() + nm[1:]}Tree", [("fuel", "Nat"), ("items", f"(List {T})")], f"{nm}Tree",
                 f"(match fuel\n    | Nat.zero => (ctor {nm}Tree.leaf)\n    | Nat.succ r => "
                 + match("items", "List", {"nil": ([], f"(ctor {nm}Tree.leaf)"),
                                            "cons": (["h", "t"], f"(ctor {nm}Tree.branch h ({nm[0].lower() + nm[1:]}Tree r (alternate{nm}s t true)) ({nm[0].lower() + nm[1:]}Tree r (alternate{nm}s t false)))")}) + ")",
                 recursive="fuel"))
    D(definition(f"tree{nm}", [("tree", f"{nm}Tree"), ("index", "Nat")], f"(Option {T})",
                 match("tree", f"{nm}Tree", {"leaf": ([], none(T)),
                     "branch": (["x", "l", "r"], f"(if (index =? 0) then {some(T, 'x')} else (if ((prim remainder index 2 0 : Nat) =? 1) then (tree{nm} l (prim quotient (prim subtract index 1 : Nat) 2 0 : Nat)) else (tree{nm} r (prim subtract (prim quotient index 2 0 : Nat) 1 : Nat))))")}),
                 recursive="tree"))
# paths: for a library object (Js.Library), the prelude index of each of its
# functions; empty for a script, whose functions are numbered as they stand
D(structure("Arena", [("nodes", "NodeTree"), ("functions", "FunctionTree"), ("entry", "Nat"), ("resultSlot", "(Option Nat)"), ("size", "Nat"), ("paths", "(List Nat)")]))
D(definition("nthBinding", [("bs", f"(List {J}Binding)"), ("index", "Nat")], f"(Option {J}Binding)",
             match("bs", "List", {"nil": ([], none(J + "Binding")),
                                   "cons": (["h", "t"], f"(if (index =? 0) then {some(J + 'Binding', 'h')} else (nthBinding t (prim subtract index 1 : Nat)))")}),
             recursive="bs"))
for nm, T in (("countNats", "Nat"), ("countNodes", J + "Node"), ("countBindings", J + "Binding"),
              ("countCaptures", J + "Capture"), ("countFrames", "Frame"), ("countFunctions", J + "Function"),
              ("countCases", J + "Case")):
    D(definition(nm, [("items", f"(List {T})")], "Nat",
                 match("items", "List", {"nil": ([], "0"), "cons": (["h", "t"], f"(({nm} t) + 1)")}), recursive="items"))
D(definition("tempOperands", [("count", "Nat"), ("start", "Nat")], f"(List {Operand})",
             f"(match count\n    | Nat.zero => (nil {Operand})\n    | Nat.succ r => (cons {copy(place('start'))} (tempOperands r (start + 1))))",
             recursive="count"))
D(definition("containsLabel", [("labels", "(List String)"), ("label", "String")], "Bool",
             match("labels", "List", {"nil": ([], "false"),
                                       "cons": (["h", "t"], "(if (prim equal h label : Bool) then true else (containsLabel t label))")}),
             recursive="labels"))

# bindings
D(definition("isCaptured", [("fn", J + "Function"), ("slot", "Nat")], "Bool",
             match(f"(nthBinding (project fn bindings) slot)", "Option",
                   {"none": ([], "false"), "some": (["b"], "(project b captured)")})))
D(definition("slotPlace", [("fn", J + "Function"), ("slot", "Nat")], Place,
             f"(if (isCaptured fn slot) then (derefPlace ({BASE} + slot)) else (place ({BASE} + slot)))"))
D(definition("refLoc", [("fn", J + "Function"), ("rf", J + "Ref")], "Loc",
             match("rf", J + "Ref", {
                 "local": (["slot"], "(ctor Loc.place (slotPlace fn slot))"),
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
             "(record LState {done := (project st done), cur := (project st cur), stmts := (project st stmts), catchAt := (project st catchAt), nextBlock := (project st nextBlock), nextTemp := ((project st nextTemp) + k), maxTemp := (if ((project st maxTemp) <? ((project st nextTemp) + k)) then ((project st nextTemp) + k) else (project st maxTemp))})"))
# a statement's temporaries are dead once it has run: the next statement
# reuses them (maxTemp sizes the frame)
D(definition("withTemp", [("st", LState), ("n", "Nat")], LState,
             "(record LState {done := (project st done), cur := (project st cur), stmts := (project st stmts), catchAt := (project st catchAt), nextBlock := (project st nextBlock), nextTemp := n, maxTemp := (project st maxTemp)})"))
D(definition("jump", [("st", LState), ("b", "Nat")], LState, f"(seal st (ctor {C}Terminator.jump b))"))
D(definition("unreachableAfter", [("st", LState), ("term", Term)], LState,
             "(open (blocks (seal st term) 1) (project st nextBlock))"))

# calls
D(definition("handlerOf", [("stack", "(List Frame)")], "(Option Nat)",
             "(match stack\n    | List.nil => (ctor Option.none [Nat])\n    | List.cons f rest => (match f\n      | Frame.target a b c d => (handlerOf rest)\n      | Frame.finalizer a => (handlerOf rest)\n      | Frame.handler b e => (ctor Option.some [Nat] b)))",
             recursive="stack"))
D(definition("handlerLocal", [("stack", "(List Frame)")], "(Option Nat)",
             "(match stack\n    | List.nil => (ctor Option.none [Nat])\n    | List.cons f rest => (match f\n      | Frame.target a b c d => (handlerLocal rest)\n      | Frame.finalizer a => (handlerLocal rest)\n      | Frame.handler b e => (ctor Option.some [Nat] e)))",
             recursive="stack"))
D(definition("callTo", [("st", LState), ("stack", "(List Frame)"), ("callee", C + "Callee"), ("args", f"(List {Operand})"), ("dest", Place), ("target", "Nat")], LState,
             f"(seal st (ctor {C}Terminator.call (record {C}Call {{destination := dest, callee := callee, args := args, context := (nil {Operand}), target := (ctor Option.some [Nat] target), unwind := (handlerOf stack), onReturn := (ctor Option.none [String]), site := (ctor Option.none [{C}Span])}})))"))
D(definition("callWith", [("st", LState), ("stack", "(List Frame)"), ("callee", C + "Callee"), ("args", f"(List {Operand})"), ("dest", Place)], LState,
             # every call starts a block of its own, so that a native can have the call run
# again (after it has called back into JS to convert a value): re-entering the
# block re-runs only the call
             f"(let st0 : LState := (match (project st stmts)\n      | List.nil => st\n      | List.cons sh srest => (open (jump (blocks st 1) (project st nextBlock)) (project st nextBlock))); "
             "(let nb : Nat := (project st0 nextBlock); (open (callTo (blocks st0 1) stack callee args dest nb) nb)))"))
D(definition("native", [("st", LState), ("stack", "(List Frame)"), ("name", "String"), ("args", f"(List {Operand})"), ("dest", "Nat")], LState,
             f"(callWith st stack (ctor {C}Callee.native name) args (place dest))"))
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
             "(match loc\n    | Loc.place p => (assign st (place dest) %s)\n    | Loc.global name => (native st stack \"js.getGlobal\" (cons %s (nil %s)) dest)\n    | Loc.property o key => (native st stack \"js.getProp\" (cons %s (cons key (nil %s))) dest)\n    | Loc.invalid what => (other st what))"
             % (rv_value(copy("p")), const(ctor(C + "Value.text", "name")), Operand, copy(place("o")), Operand)))
D(definition("writeLoc", [("st", LState), ("stack", "(List Frame)"), ("loc", "Loc"), ("value", "Nat")], LState,
             "(match loc\n    | Loc.place p => (assign st p %s)\n    | Loc.global name => (native (temps st 1) stack \"js.setGlobal\" (cons %s (cons %s (nil %s))) (project st nextTemp))\n    | Loc.property o key => (native (temps st 1) stack \"js.setProp\" (cons %s (cons key (cons %s (nil %s)))) (project st nextTemp))\n    | Loc.invalid what => (other st what))"
             % (rv_value(copy(place("value"))), const(ctor(C + "Value.text", "name")), copy(place("value")), Operand,
                copy(place("o")), copy(place("value")), Operand)))

# binding initialisation: a captured binding lives in a heap cell
D(definition("bindValue", [("st", LState), ("fn", J + "Function"), ("slot", "Nat"), ("value", Operand)], LState,
             f"(if (isCaptured fn slot) then (assign st (place ({BASE} + slot)) (ctor {C}Rvalue.allocate value)) else (assign st (place ({BASE} + slot)) (ctor {C}Rvalue.value value)))"))
D(definition("initBindings", [("st", LState), ("fn", J + "Function"), ("bs", f"(List {J}Binding)"), ("slot", "Nat")], LState,
             match("bs", "List", {"nil": ([], "st"),
                                   "cons": (["h", "t"], f"(initBindings (bindValue st fn slot {const(UNDEF)}) fn t (slot + 1))")}),
             recursive="bs"))
D(definition("bindParams", [("st", LState), ("fn", J + "Function"), ("params", "(List Nat)"), ("i", "Nat")], LState,
             match("params", "List", {"nil": ([], "st"),
                                       "cons": (["slot", "t"], lets([
                                           ("tmp", "Nat", "(project st nextTemp)"),
                                           ("s1", LState, f"(native (temps st 1) (nil Frame) \"js.argument\" (cons {copy(place(3))} (cons {nat_const('i')} (nil {Operand}))) tmp)")],
                                           f"(bindParams (assign s1 (slotPlace fn slot) {rv_value(copy(place('tmp')))}) fn t (i + 1))"))}),
             recursive="params"))

# closures
D(definition("captureOperands", [("caps", f"(List {J}Capture)")], f"(List {Operand})",
             match("caps", "List", {"nil": ([], f"(nil {Operand})"),
                                     "cons": (["c", "t"], match("c", J + "Capture", {
                                         "fromSlot": (["s"], f"(cons {copy(place(f'({BASE} + s)'))} (captureOperands t))"),
                                         "fromCapture": (["i"], f"(cons {copy('(captureCell i)')} (captureOperands t))")}))}),
             recursive="caps"))
D(definition("appendOperands", [("front", f"(List {Operand})"), ("back", f"(List {Operand})")], f"(List {Operand})",
             match("front", "List", {"nil": ([], "back"), "cons": (["h", "t"], "(cons h (appendOperands t back))")}),
             recursive="front"))
D(definition("functionName", [("fn", J + "Function")], Value,
             f"(ctor {C}Value.text (project fn name))"))
# the path of a script's function `index`
D(definition("nthIndex", [("ns", "(List Nat)"), ("i", "Nat")], "Nat",
             match("ns", "List", {"nil": ([], "i"), "cons": (["h", "t"], "(if (i =? 0) then h else (nthIndex t (prim subtract i 1 : Nat)))")}), recursive="ns"))
D(definition("pathOf", [("script", "Arena"), ("ns", "String"), ("index", "Nat")], "String",
             "(functionPath ns (nthIndex (project script paths) index))"))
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
                     ("caps", f"(List {Operand})", f"(appendOperands (captureOperands (project inner captures)) (if self then (cons {copy(place('cell'))} (nil {Operand})) else (nil {Operand})))"),
                     ("s2", LState, f"(assign s1 (place clo) (ctor {C}Rvalue.aggregate (ctor {C}Agg.closure (pathOf script ns index)) caps))"),
                     ("s3", LState, f"(native s2 (nil Frame) \"js.makeFunction\" (cons {copy(place('clo'))} (cons {const('(functionName inner)')} (cons {nat_const('(countNats (project inner params))')} (nil {Operand})))) dest)")],
                     f"(if self then (assign s3 (derefPlace cell) {rv_value(copy(place('dest')))}) else s3)"))})))
D(definition("hoistFunctions", [("st", LState), ("script", "Arena"), ("ns", "String"), ("fn", J + "Function"), ("hs", f"(List {J}Hoisted)")], LState,
             match("hs", "List", {"nil": ([], "st"),
                                   "cons": (["h", "t"], lets([
                                       ("tmp", "Nat", "(project st nextTemp)"),
                                       ("s1", LState, "(makeClosure (temps st 1) script ns (project h function) tmp)")],
                                       f"(hoistFunctions (assign s1 (slotPlace fn (project h slot)) {rv_value(copy(place('tmp')))}) script ns fn t)"))}),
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
EXPR["thisLit"] = ([], f"(assign st (place dest) {rv_value(copy(place(2)))})")
EXPR["read"] = (["rf"], "(readLoc st stack (refLoc fn rf) dest)")
EXPR["typeofGlobal"] = (["name"], nat("st", "js.typeofGlobal", ops(const(ctor(C + "Value.text", "name"))), "dest"))
EXPR["arrayLit"] = (["ids"], lets([
    ("k", "Nat", "(countNats ids)"), ("start", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("exprs", "ids", "start"), "(temps st k)"))],
    nat("s1", "js.makeArray", "(tempOperands k start)", "dest")))
EXPR["objectLit"] = (["props"], lets([
    ("k", "Nat", "(countProps props)"), ("start", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("props", "props", "start"), "(temps st k)"))],
    nat("s1", "js.makeObject", "(propOperands props start)", "dest")))
EXPR["functionLit"] = (["index"], "(makeClosure st script ns index dest)")
EXPR["unary"] = (["op", "a"], lets([("ta", "Nat", "(project st nextTemp)"),
                                    ("s1", LState, G(T("expr", "a", "ta"), "(temps st 1)"))],
                                   "(native s1 stack (unaryName op) %s dest)" % ops(copy(place("ta")))))
EXPR["binary"] = (["op", "a", "b"], lets([("ta", "Nat", "(project st nextTemp)"), ("tb", "Nat", "((project st nextTemp) + 1)"),
                                          ("s1", LState, G(T("expr", "a", "ta"), "(temps st 2)")),
                                          ("s2", LState, G(T("expr", "b", "tb"), "s1"))],
                                         "(binaryInto s2 stack op ta tb (isNumberNode script a) (isNumberNode script b) dest)"))
# tt := ToBoolean(dest), a copy for a node that always evaluates to a boolean
LOGICAL_TEST = f"(if (isBooleanNode script a) then (assign s1 (place tt) {rv_value(copy(place('dest')))}) else {nat('s1', 'js.truthy', ops(copy(place('dest'))), 'tt')})"
EXPR["logical"] = (["op", "a", "b"], lets([
    ("tt", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("expr", "a", "dest"), "(temps st 1)")),
    ("s2", LState, match("op", J + "LogicalOp", {"conjunction": ([], LOGICAL_TEST), "disjunction": ([], LOGICAL_TEST),
                                                  "coalesce": ([], nat("s1", "js.isNullish", ops(copy(place("dest"))), "tt"))})),
    ("bRight", "Nat", "(project s2 nextBlock)"), ("bJoin", "Nat", "((project s2 nextBlock) + 1)"),
    ("s3", LState, match("op", J + "LogicalOp", {"conjunction": ([], "(branch (blocks s2 2) tt bRight bJoin)"),
                                                  "disjunction": ([], "(branch (blocks s2 2) tt bJoin bRight)"),
                                                  "coalesce": ([], "(branch (blocks s2 2) tt bRight bJoin)")})),
    ("s4", LState, G(T("expr", "b", "dest"), "(open s3 bRight)"))],
    "(open (jump s4 bJoin) bJoin)"))
EXPR["conditional"] = (["c", "a", "b"], lets([
    ("tc", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("expr", "c", "tc"), "(temps st 1)")),
    ("s2", LState, "(truthyIn s1 stack script c tc)"),
    ("bYes", "Nat", "(project s2 nextBlock)"), ("bNo", "Nat", "((project s2 nextBlock) + 1)"), ("bJoin", "Nat", "((project s2 nextBlock) + 2)"),
    ("s3", LState, G(T("expr", "a", "dest"), "(open (branch (blocks s2 3) tc bYes bNo) bYes)")),
    ("s4", LState, G(T("expr", "b", "dest"), "(open (jump s3 bJoin) bNo)"))],
    "(open (jump s4 bJoin) bJoin)"))

# a target is first lowered to a location (its object and key evaluated)
PREPARE = ("(prepareTarget r script fn stack target st)")


def with_target(target, body_fn):
    """Lower `target` to a location `loc` in state `sp`, then body."""
    return lets([("loc", "Loc", f"(targetLoc fn {target} st)"),
                 ("sp", LState, G(T("prepare", target), "st"))], body_fn("loc", "sp"))


EXPR["assign"] = (["op", "target", "v"], with_target("target", lambda loc, sp: match("op", "Option", {
    "none": ([], f"(writeLoc {G(T('expr', 'v', 'dest'), sp)} stack {loc} dest)"),
    "some": (["o"], lets([("told", "Nat", f"(project {sp} nextTemp)"), ("tv", "Nat", f"((project {sp} nextTemp) + 1)"),
                          ("s1", LState, f"(readLoc (temps {sp} 2) stack {loc} told)"),
                          ("s2", LState, G(T("expr", "v", "tv"), "s1")),
                          ("s3", LState, "(binaryInto s2 stack o told tv false (isNumberNode script v) dest)")],
                         f"(writeLoc s3 stack {loc} dest)"))})))
EXPR["update"] = (["op", "prefix", "target"], with_target("target", lambda loc, sp: lets([
    ("told", "Nat", f"(project {sp} nextTemp)"), ("tnew", "Nat", f"((project {sp} nextTemp) + 1)"),
    ("s1", LState, f"(readLoc (temps {sp} 2) stack {loc} told)"),
    # told := ToNumeric(told) (a number is kept as it is), then tnew := told +/- 1 in core
    ("s3", LState, f"(assign (numbersIn s1 stack (cons told (nil Nat))) (place tnew) {FLOAT_BINARY} %s {copy(place('told'))} {const('(numberValue (Js.Constants::oneBits))')}))"
     % match("op", J + "UpdateOp", {"increment": ([], ctor(C + "BinOp.add")), "decrement": ([], ctor(C + "BinOp.sub"))})),
    ("s4", LState, f"(writeLoc s3 stack {loc} tnew)")],
    f"(assign s4 (place dest) {rv_value(copy(place('(if prefix then tnew else told)')))})")))
EXPR["deleteProp"] = (["target"], with_target("target", lambda loc, sp:
    "(match %s\n    | Loc.place p => (other %s \"delete of a binding\")\n    | Loc.global n => (other %s \"delete of a binding\")\n    | Loc.property o key => %s\n    | Loc.invalid w => (other %s w))"
    % (loc, sp, sp, nat(sp, "js.deleteProp", f"(cons {copy(place('o'))} (cons key (nil {Operand})))", "dest"), sp)))
EXPR["member"] = (["o", "key"], lets([("to", "Nat", "(project st nextTemp)"),
                                      ("s1", LState, G(T("expr", "o", "to"), "(temps st 1)"))],
                                     nat("s1", "js.getProp", ops(copy(place("to")), const("(textValue key)")), "dest")))
EXPR["index"] = (["o", "k"], lets([("to", "Nat", "(project st nextTemp)"), ("tk", "Nat", "((project st nextTemp) + 1)"),
                                   ("s1", LState, G(T("expr", "o", "to"), "(temps st 2)")),
                                   ("s2", LState, G(T("expr", "k", "tk"), "s1"))],
                                  nat("s2", "js.getProp", ops(copy(place("to")), copy(place("tk"))), "dest")))


def call_tail(st, fval, this_op, args_count, args_start):
    """call the function value in local `fval` with `this_op` and the args temps."""
    return lets([
        ("tc", "Nat", f"(project {st} nextTemp)"), ("ta", "Nat", f"((project {st} nextTemp) + 1)"),
        ("c1", LState, nat(f"(temps {st} 2)", "js.callTarget", ops(copy(place(fval))), "tc")),
        ("c2", LState, f"(assign c1 (place ta) (ctor {C}Rvalue.aggregate (ctor {C}Agg.tuple) (tempOperands {args_count} {args_start})))")],
        f"(callWith c2 stack (ctor {C}Callee.value {copy(place('tc'))}) {ops(this_op, copy(place('ta')))} (place dest))")


EXPR["call"] = (["callee", "args"], lets([
    ("tf", "Nat", "(project st nextTemp)"), ("k", "Nat", "(countNats args)"), ("start", "Nat", "((project st nextTemp) + 1)"),
    ("s1", LState, G(T("expr", "callee", "tf"), "(temps st (k + 1))")),
    ("s2", LState, G(T("exprs", "args", "start"), "s1"))],
    call_tail("s2", "tf", const(UNDEF), "k", "start")))
EXPR["callMember"] = (["o", "key", "args"], lets([
    ("to", "Nat", "(project st nextTemp)"), ("tk", "Nat", "((project st nextTemp) + 1)"), ("tf", "Nat", "((project st nextTemp) + 2)"),
    ("k", "Nat", "(countNats args)"), ("start", "Nat", "((project st nextTemp) + 3)"),
    ("s1", LState, G(T("expr", "o", "to"), "(temps st (k + 3))")),
    ("s2", LState, match("key", J + "Key", {
        "static": (["units"], f"(assign s1 (place tk) {rv_value(const('(textValue units)'))})"),
        "computed": (["kn"], nat(G(T("expr", "kn", "tk"), "s1"), "js.toPropertyKey", ops(copy(place("tk"))), "tk"))})),
    ("s3", LState, nat("s2", "js.getProp", ops(copy(place("to")), copy(place("tk"))), "tf")),
    ("s4", LState, G(T("exprs", "args", "start"), "s3"))],
    call_tail("s4", "tf", copy(place("to")), "k", "start")))
EXPR["construct"] = (["callee", "args"], lets([
    ("tf", "Nat", "(project st nextTemp)"), ("tobj", "Nat", "((project st nextTemp) + 1)"), ("tr", "Nat", "((project st nextTemp) + 2)"),
    ("k", "Nat", "(countNats args)"), ("start", "Nat", "((project st nextTemp) + 3)"),
    ("s1", LState, G(T("expr", "callee", "tf"), "(temps st (k + 3))")),
    ("s2", LState, G(T("exprs", "args", "start"), "s1")),
    ("s3", LState, nat("s2", "js.constructThis", ops(copy(place("tf"))), "tobj")),
    ("tc", "Nat", "(project s3 nextTemp)"), ("ta", "Nat", "((project s3 nextTemp) + 1)"),
    ("s4", LState, nat("(temps s3 2)", "js.callTarget", ops(copy(place("tf"))), "tc")),
    ("s5", LState, f"(assign s4 (place ta) (ctor {C}Rvalue.aggregate (ctor {C}Agg.tuple) (tempOperands k start)))"),
    ("s6", LState, f"(callWith s5 stack (ctor {C}Callee.value {copy(place('tc'))}) {ops(copy(place('tobj')), copy(place('ta')))} (place tr))")],
    nat("s6", "js.constructResult", ops(copy(place("tr")), copy(place("tobj"))), "dest")))
EXPR["sequence"] = (["ids"], G(T("each", "ids", "dest"), "st"))

STMT = {}
STMT["exprStmt"] = (["e"], G(T("expr", "e", "(project st nextTemp)"), "(temps st 1)"))
STMT["blockStmt"] = (["ids"], G(T("stmts", "ids"), "st"))
STMT["emptyStmt"] = ([], "st")
STMT["ifStmt"] = (["c", "a", "b"], lets([
    ("tc", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("expr", "c", "tc"), "(temps st 1)")),
    ("s2", LState, "(truthyIn s1 stack script c tc)"),
    ("bYes", "Nat", "(project s2 nextBlock)"), ("bNo", "Nat", "((project s2 nextBlock) + 1)"), ("bJoin", "Nat", "((project s2 nextBlock) + 2)"),
    ("s3", LState, G(T("stmt", "a", "(nil String)"), "(open (branch (blocks s2 3) tc bYes bNo) bYes)")),
    ("s4", LState, "(open (jump s3 bJoin) bNo)"),
    ("s5", LState, match("b", "Option", {"none": ([], "s4"), "some": (["e"], G(T("stmt", "e", "(nil String)"), "s4"))}))],
    "(open (jump s5 bJoin) bJoin)"))


def loop_frame(exit_, cont):
    return f"(cons (ctor Frame.target labels {exit_} (ctor Option.some [Nat] {cont}) true) stack)"


STMT["whileStmt"] = (["c", "body"], lets([
    ("bHead", "Nat", "(project st nextBlock)"), ("bBody", "Nat", "((project st nextBlock) + 1)"), ("bExit", "Nat", "((project st nextBlock) + 2)"),
    ("tc", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("expr", "c", "tc"), "(open (jump (temps (blocks st 3) 1) bHead) bHead)")),
    ("s2", LState, "(truthyIn s1 stack script c tc)"),
    ("s3", LState, G(T("stmt", "body", "(nil String)"), "(open (branch s2 tc bBody bExit) bBody)", stack=loop_frame("bExit", "bHead")))],
    "(open (jump s3 bHead) bExit)"))
STMT["doWhileStmt"] = (["body", "c"], lets([
    ("bBody", "Nat", "(project st nextBlock)"), ("bTest", "Nat", "((project st nextBlock) + 1)"), ("bExit", "Nat", "((project st nextBlock) + 2)"),
    ("tc", "Nat", "(project st nextTemp)"),
    ("s1", LState, G(T("stmt", "body", "(nil String)"), "(open (jump (temps (blocks st 3) 1) bBody) bBody)", stack=loop_frame("bExit", "bTest"))),
    ("s2", LState, G(T("expr", "c", "tc"), "(open (jump s1 bTest) bTest)")),
    ("s3", LState, "(truthyIn s2 stack script c tc)")],
    "(open (branch s3 tc bBody bExit) bExit)"))
STMT["forStmt"] = (["init", "test", "update", "body"], lets([
    ("s0", LState, match("init", "Option", {"none": ([], "st"), "some": (["i"], G(T("stmt", "i", "(nil String)"), "st"))})),
    ("bHead", "Nat", "(project s0 nextBlock)"), ("bBody", "Nat", "((project s0 nextBlock) + 1)"),
    ("bCont", "Nat", "((project s0 nextBlock) + 2)"), ("bExit", "Nat", "((project s0 nextBlock) + 3)"),
    ("tc", "Nat", "(project s0 nextTemp)"),
    ("s1", LState, "(open (jump (temps (blocks s0 4) 1) bHead) bHead)"),
    ("s2", LState, match("test", "Option", {
        "none": ([], "(jump s1 bBody)"),
        "some": (["t"], f"(branch (truthyIn {G(T('expr', 't', 'tc'), 's1')} stack script t tc) tc bBody bExit)")})),
    ("s3", LState, G(T("stmt", "body", "(nil String)"), "(open s2 bBody)", stack=loop_frame("bExit", "bCont"))),
    ("s4", LState, "(open (jump s3 bCont) bCont)"),
    ("s5", LState, match("update", "Option", {"none": ([], "s4"),
                                              "some": (["u"], G(T("expr", "u", "(project s4 nextTemp)"), "(temps s4 1)"))}))],
    "(open (jump s5 bHead) bExit)"))
STMT["forInStmt"] = (["target", "o", "body"], lets([
    ("tobj", "Nat", "(project st nextTemp)"), ("tkeys", "Nat", "((project st nextTemp) + 1)"),
    ("tc", "Nat", "((project st nextTemp) + 2)"), ("tkey", "Nat", "((project st nextTemp) + 3)"),
    ("s1", LState, G(T("expr", "o", "tobj"), "(temps st 4)")),
    ("s2", LState, nat("s1", "js.forInKeys", ops(copy(place("tobj"))), "tkeys")),
    ("bHead", "Nat", "(project s2 nextBlock)"), ("bBody", "Nat", "((project s2 nextBlock) + 1)"), ("bExit", "Nat", "((project s2 nextBlock) + 2)"),
    ("s3", LState, nat("(open (jump (blocks s2 3) bHead) bHead)", "js.keysHas", ops(copy(place("tkeys"))), "tc")),
    ("s4", LState, nat("(open (branch s3 tc bBody bExit) bBody)", "js.keyAt", ops(copy(place("tkeys"))), "tkey")),
    ("s5", LState, f"(writeLoc {G(T('prepare', 'target'), 's4')} stack (targetLoc fn target s4) tkey)"),
    ("s6", LState, G(T("stmt", "body", "(nil String)"), "s5", stack=loop_frame("bExit", "bHead")))],
    "(open (jump s6 bHead) bExit)"))
STMT["returnStmt"] = (["v"], lets([
    ("tv", "Nat", "(project st nextTemp)"),
    ("s1", LState, match("v", "Option", {"none": ([], f"(assign (temps st 1) (place tv) {rv_value(const(UNDEF))})"),
                                         "some": (["e"], G(T("expr", "e", "tv"), "(temps st 1)"))})),
    ("s2", LState, G(T("finallyRun", "(countFrames stack)"), "s1"))],
    f"(unreachableAfter (assign s2 (place 0) {rv_value(copy(place('tv')))}) (ctor {C}Terminator.exit))"))


def jump_stmt(is_continue):
    return (["label"], match(f"(findJump stack label {is_continue} 0)", "Option", {
        "none": ([], f"(other st \"{'continue' if is_continue == 'true' else 'break'} target\")"),
        "some": (["j"], f"(unreachableAfter {G(T('finallyRun', '(project j depth)'), 'st')} (ctor {C}Terminator.jump (project j block)))")}))


STMT["breakStmt"] = jump_stmt("false")
STMT["continueStmt"] = jump_stmt("true")
STMT["throwStmt"] = (["v"], lets([("tv", "Nat", "(project st nextTemp)"),
                                  ("s1", LState, G(T("expr", "v", "tv"), "(temps st 1)"))],
                                 f"(throwValue s1 stack {copy(place('tv'))})"))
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
                                                     "some": (["slot"], f"(bindValue c0 fn slot {copy(place('eCatch'))})")})),
            ("c2", LState, G(T("stmts", "h"), "c1", stack="stackF"))],
            f"(jump {G(T('stmts', 'finNodes'), 'c2')} bAfter)"))})),
    # the finalizer on a raise: run it, then raise again
    ("s4", LState, f"(if hasFin then (throwValue {G(T('stmts', 'finNodes'), f'(openAt s3 bAll (ctor Option.some [{Place}] (place eAll)))')} stack {copy(place('eAll'))}) else s3)")],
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
        "(open (jump s1 bExit) bExit)") + ")")}))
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
                                     "index": (["o", "k"], nat(G(T("expr", "k", "tk"), G(T("expr", "o", "to"), "s0")), "js.toPropertyKey", ops(copy(place("tk"))), "tk")),
                                     "unsupported": (["w"], "s0")}))),
    "props": (["props", "start"], match("props", "List", {"nil": ([], "st"),
                                                          "cons": (["h", "t"], G(T("props", "t", "(start + 1)"), G(T("expr", "(project h value)", "start"), "st")))})),
    "expr": (["nid", "dest"], match("(treeNode (project script nodes) nid)", "Option", {
        "none": ([], '(other st "node index")'),
        "some": (["node"], match("node", J + "Node", expr_arms, default='(other st "a statement in expression position")'))})),
    "each": (["ids", "dest"], match("ids", "List", {"nil": ([], "st"),
                                                    "cons": (["h", "t"], G(T("each", "t", "dest"), G(T("expr", "h", "dest"), "st")))})),
    "exprs": (["ids", "start"], match("ids", "List", {"nil": ([], "st"),
                                                      "cons": (["h", "t"], G(T("exprs", "t", "(start + 1)"), G(T("expr", "h", "start"), "st")))})),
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
                ("s2", LState, nat("s1", "js.strictEq", ops(copy(place("td")), copy(place("tt"))), "tt")),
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
             match("ts", "List", {"nil": ([], f"(nil {Operand})"), "cons": (["t", "rest"], f"(cons {copy(place('t'))} (copies rest))")}),
             recursive="ts"))
# each local t of ts := ToNumeric(t), in order, then on to block `target`
D(definition("toNumericsTo", [("st", LState), ("stack", "(List Frame)"), ("ts", "(List Nat)"), ("target", "Nat")], LState,
             match("ts", "List", {"nil": ([], "(jump st target)"),
                                   "cons": (["t", "rest"], lets([("next", "Nat", "(project st nextBlock)")],
                                       "(toNumericsTo (open (nativeTo (blocks st 1) stack \"js.toNumeric\" %s t next) next) stack rest target)" % ops(copy(place("t")))))}),
             recursive="ts"))
# every local t of ts := ToNumeric(t), a number kept as it is: one whenKind on
# them all, and js.toNumeric of each in order when any is another value
D(definition("numbersIn", [("st", LState), ("stack", "(List Frame)"), ("ts", "(List Nat)")], LState,
             lets([("bNumber", "Nat", "(project st nextBlock)"), ("bConvert", "Nat", "((project st nextBlock) + 1)"),
                   ("s1", LState, f"(seal (blocks st 2) (ctor {C}Terminator.whenKind (copies ts) ({C}intKind) bNumber bConvert))"),
                   ("s2", LState, "(toNumericsTo (open s1 bConvert) stack ts bNumber)")],
                  "(open s2 bNumber)")))
BINARY_NATIVE = "(native st stack (binaryName op) %s dest)" % ops(copy(place("a")), copy(place("b")))


def float_into(st):
    """st, then dest := a fop b, core's float statement"""
    return f"(assign {st} (place dest) {FLOAT_BINARY} fop {copy(place('a'))} {copy(place('b'))}))"


# dest := a op b, where aNumber and bNumber tell an operand the lowering knows
# to be a number; the others (`unknown`) take one whenKind. Two numbers go to
# the operator's float statement. Another value goes, for an arithmetic-only
# operator (whose native is ToNumeric of each operand, then the float
# operation), through js.toNumeric of each into that statement, and for any
# other (a string's +, a comparison's conversions) to the operator's native,
# both branches then joining.
D(definition("binaryInto", [("st", LState), ("stack", "(List Frame)"), ("op", J + "BinaryOp"), ("a", "Nat"), ("b", "Nat"),
                            ("aNumber", "Bool"), ("bNumber", "Bool"), ("dest", "Nat")], LState,
             match("(numberOp op)", "Option", {
                 "none": ([], BINARY_NATIVE),
                 "some": (["fop"], lets([
                     ("unknown", "(List Nat)", "(if aNumber then (if bNumber then (nil Nat) else (cons b (nil Nat))) else (cons a (if bNumber then (nil Nat) else (cons b (nil Nat)))))"),
                     ("bFloat", "Nat", "(project st nextBlock)"), ("bNative", "Nat", "((project st nextBlock) + 1)"), ("bJoin", "Nat", "((project st nextBlock) + 2)")],
                     match("unknown", "List", {
                         "nil": ([], float_into("st")),
                         "cons": (["first", "more"], f"(if (isArithmetic op) then {float_into('(numbersIn st stack unknown)')} else "
                                  f"(open (nativeTo (open (jump {float_into(f'(open (seal (blocks st 3) (ctor {C}Terminator.whenKind (copies unknown) ({C}intKind) bFloat bNative)) bFloat)')} bJoin) bNative) stack (binaryName op) {ops(copy(place('a')), copy(place('b')))} dest bJoin) bJoin))")})))})))
# local t := ToBoolean(t), where node `index` evaluated into t: nothing to do
# for a node that always evaluates to a boolean
D(definition("truthyIn", [("st", LState), ("stack", "(List Frame)"), ("script", "Arena"), ("index", "Nat"), ("t", "Nat")], LState,
             "(if (isBooleanNode script index) then st else %s)" % nat("st", "js.truthy", ops(copy(place("t"))), "t")))

# prepareTarget and objectProps call go, so they are written as tasks of a
# second function that takes go's fuel: they recurse only through `go`.
# LexLean has no mutual recursion between definitions, so both are folded
# into `go` as helpers taking the already-decremented fuel `r` and calling
# `go r` (which is defined first).
D(definition("targetLoc", [("fn", J + "Function"), ("target", J + "Target"), ("st", LState)], "Loc",
             match("target", J + "Target", {
                 "binding": (["rf"], "(refLoc fn rf)"),
                 "member": (["o", "key"], f"(ctor Loc.property (project st nextTemp) {const('(textValue key)')})"),
                 "index": (["o", "k"], f"(ctor Loc.property (project st nextTemp) {copy(place('((project st nextTemp) + 1)'))})"),
                 "unsupported": (["w"], "(ctor Loc.invalid w)")})))
D(definition("countProps", [("items", f"(List {J}Property)")], "Nat",
             match("items", "List", {"nil": ([], "0"), "cons": (["h", "t"], "((countProps t) + 1)")}), recursive="items"))


# ------------------------------------------------------- functions, program --

def body_record(path, arity, locals_, blocks):
    return (f"(record {C}Body {{path := {path}, arity := {arity}, locals := {locals_}, blocks := {blocks}, "
            f"entry := 0, tracked := (ctor Option.none [Bool])}})")


# a function's blocks by index: a Braun tree of the right size, each emitted
# block set into it (a block emitted twice: the later one stands)
EMPTY_BLOCK = f"(record {Block} {{statements := (nil {Statement}), terminator := (ctor {C}Terminator.unreachable), catch := (ctor Option.none [{Place}])}})"
D(definition("propOperands", [("props", f"(List {J}Property)"), ("start", "Nat")], f"(List {Operand})",
             match("props", "List", {"nil": ([], f"(nil {Operand})"),
                                      "cons": (["h", "t"], f"(cons {const('(textValue (project h key))')} (cons {copy(place('start'))} (propOperands t (start + 1))))")}),
             recursive="props"))
D(definition("go", GO_PARAMS, LState, GO_BODY, recursive="fuel"))
D(inductive("BlockTree", [("leaf", []), ("branch", [Block, "BlockTree", "BlockTree"])]))
D(definition("emptyBlocks", [("fuel", "Nat"), ("size", "Nat")], "BlockTree",
             f"(match fuel\n    | Nat.zero => (ctor BlockTree.leaf)\n    | Nat.succ f => (if (size =? 0) then (ctor BlockTree.leaf) else (ctor BlockTree.branch {EMPTY_BLOCK} (emptyBlocks f (prim quotient size 2 0 : Nat)) (emptyBlocks f (prim quotient (prim subtract size 1 : Nat) 2 0 : Nat)))))",
             recursive="fuel"))
D(definition("setBlock", [("tree", "BlockTree"), ("index", "Nat"), ("b", Block)], "BlockTree",
             match("tree", "BlockTree", {"leaf": ([], "(ctor BlockTree.leaf)"),
                 "branch": (["x", "l", "r"], "(if (index =? 0) then (ctor BlockTree.branch b l r) else (if ((prim remainder index 2 0 : Nat) =? 1) then (ctor BlockTree.branch x (setBlock l (prim quotient (prim subtract index 1 : Nat) 2 0 : Nat) b) r) else (ctor BlockTree.branch x l (setBlock r (prim subtract (prim quotient index 2 0 : Nat) 1 : Nat) b))))")}),
             recursive="tree"))
D(definition("getBlock", [("tree", "BlockTree"), ("index", "Nat")], Block,
             match("tree", "BlockTree", {"leaf": ([], EMPTY_BLOCK),
                 "branch": (["x", "l", "r"], "(if (index =? 0) then x else (if ((prim remainder index 2 0 : Nat) =? 1) then (getBlock l (prim quotient (prim subtract index 1 : Nat) 2 0 : Nat)) else (getBlock r (prim subtract (prim quotient index 2 0 : Nat) 1 : Nat))))")}),
             recursive="tree"))
D(definition("fillBlocks", [("tree", "BlockTree"), ("done", "(List Emitted)")], "BlockTree",
             match("done", "List", {"nil": ([], "tree"),
                                     "cons": (["h", "t"], "(setBlock (fillBlocks tree t) (project h index) (project h block))")}),
             recursive="done"))
D(definition("listBlocks", [("count", "Nat"), ("i", "Nat"), ("tree", "BlockTree")], f"(List {Block})",
             f"(match count\n    | Nat.zero => (nil {Block})\n    | Nat.succ r => (cons (getBlock tree i) (listBlocks r (i + 1) tree)))",
             recursive="count"))
# A block that ends in a jump to a block whose terminator is not a call takes
# that block's statements and terminator in place of the jump (a call keeps a
# block of its own, see callWith): a join, a loop's test, runs one step sooner.
# Each block is threaded from the blocks as emitted, so a block is copied at
# most once into each jump to it.
D(definition("appendStatements", [("front", f"(List {Statement})"), ("back", f"(List {Statement})")], f"(List {Statement})",
             match("front", "List", {"nil": ([], "back"), "cons": (["h", "t"], "(cons h (appendStatements t back))")}),
             recursive="front"))
THREADED = f"(record {Block} {{statements := (appendStatements (project b statements) (project next statements)), terminator := (project next terminator), catch := (project b catch)}})"
D(definition("threadBlock", [("tree", "BlockTree"), ("b", Block)], Block,
             match("(project b terminator)", Term, {
                 "jump": (["j"], lets([("next", Block, "(getBlock tree j)")],
                                      match("(project next terminator)", Term, {"call": (["c"], "b")}, default=THREADED)))},
                   default="b")))
D(definition("threadBlocks", [("tree", "BlockTree"), ("bs", f"(List {Block})")], f"(List {Block})",
             match("bs", "List", {"nil": ([], f"(nil {Block})"), "cons": (["h", "t"], "(cons (threadBlock tree h) (threadBlocks tree t))")}),
             recursive="bs"))
D(definition("assembleBlocks", [("count", "Nat"), ("i", "Nat"), ("done", "(List Emitted)")], f"(List {Block})",
             lets([("tree", "BlockTree", "(fillBlocks (emptyBlocks count count) done)")], "(threadBlocks tree (listBlocks count i tree))")))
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
D(definition("lowerFunction", [("script", "Arena"), ("ns", "String"), ("index", "Nat"), ("fn", J + "Function")], C + "Body", lets([
    ("st0", LState, f"(record LState {{done := (nil Emitted), cur := 0, stmts := (nil {Statement}), catchAt := (ctor Option.none [{Place}]), nextBlock := 1, nextTemp := ({BASE} + (countBindings (project fn bindings))), maxTemp := ({BASE} + (countBindings (project fn bindings)))}})"),
    ("s1", LState, "(initBindings st0 fn (project fn bindings) 0)"),
    ("s2", LState, "(bindParams s1 fn (project fn params) 0)"),
    ("s3", LState, match("(project fn argumentsSlot)", "Option", {"none": ([], "s2"), "some": (["slot"], lets([
        ("ta", "Nat", "(project s2 nextTemp)"),
        ("a1", LState, f"(native (temps s2 1) (nil Frame) \"js.makeArguments\" (cons {copy(place(3))} (nil {Operand})) ta)")],
        f"(assign a1 (slotPlace fn slot) {rv_value(copy(place('ta')))})"))})),
    ("s4", LState, match("(project fn selfSlot)", "Option", {"none": ([], "s3"), "some": (["slot"],
        f"(assign s3 (slotPlace fn slot) {rv_value(copy('(capturePlace (countCaptures (project fn captures)))'))})")})),
    ("s5", LState, "(hoistFunctions s4 script ns fn (project fn hoisted))"),
    ("s6", LState, match("(project fn refused)", "Option", {
        "none": ([], "(go (loweringFuel script) script ns fn (nil Frame) (ctor Task.stmts (project fn body)) s5)"),
        "some": (["what"], "(other s5 what)")})),
    ("isEntry", "Bool", "(index =? (project script entry))"),
    ("result", Operand, match("(project script resultSlot)", "Option", {
        "none": ([], const(UNDEF)),
        "some": (["slot"], f"(if isEntry then {copy('(slotPlace fn slot)')} else {const(UNDEF)})")})),
    ("s7", LState, f"(seal (assign s6 (place 0) (ctor {C}Rvalue.value result)) (ctor {C}Terminator.exit))")],
    body_record("(pathOf script ns index)", 3, "(localTypes (project s7 maxTemp))",
                "(assembleBlocks (project s7 nextBlock) 0 (project s7 done))"))))
D(definition("lowerFunctions", [("script", "Arena"), ("ns", "String"), ("fns", f"(List {J}Function)"), ("index", "Nat")], f"(List {C}Body)",
             match("fns", "List", {"nil": ([], f"(nil {C}Body)"),
                                    "cons": (["h", "t"], "(cons (lowerFunction script ns index h) (lowerFunctions script ns t (index + 1)))")}),
             recursive="fns"))
# js/native: the body every built-in function object's closure names; the
# closure's one capture names the built-in
D(definition("nativeBody", [], C + "Body", body_record(
    '"js/native"', 3, "(localTypes 4)", lst(Block, [
        block([], call_term(place(0), f'(ctor {C}Callee.native "js.invokeBuiltin")',
                            [copy(place(1)), copy(place(2)), copy(place(3))], 1)),
        block([], EXIT)]))))
D(definition("arenaOf", [("script", J + "Script")], "Arena",
             lets([("n", "Nat", "(countNodes (project script nodes))"), ("f", "Nat", "(countFunctions (project script functions))")],
                  "(record Arena {nodes := (nodeTree (n + 1) (project script nodes)), functions := (functionTree (f + 1) (project script functions)), entry := (project script entry), resultSlot := (project script resultSlot), size := n, paths := (nil Nat)})")))
# js/host: the body of the global __host(name, ...args). Its one host call
# stops the run with Outcome.effect "js" [the arguments] and the store;
# Verdant performs the capability the first argument names and resumes the
# run with its answer (UorXCore.Eval::resumeEffect), which __host returns.
D(definition("hostBody", [], C + "Body", body_record(
    '"js/host"', 3, "(localTypes 4)", lst(Block, [
        block([], call_term(place(0), f'(ctor {C}Callee.host "js")', [copy(place(3))], 1)),
        block([], EXIT)]))))
# js/main: set up the realm (js.realm) and run the prelude's top level, then
# the program's, both with the global object as `this` and no arguments; the
# run's result is the program's (the observer's `__result`). Between the two,
# the host call "js.prelude" stops the run with the store the prelude leaves,
# the same for every program: the host keeps it as a κ checkpoint and starts
# later units there (Js.Driver::fromCheckpoint).
D(definition("preludeCheckpoint", [], "String", '"js.prelude"'))
D(definition("linkedMain", [("prelude", "String"), ("program", "String")], C + "Body", body_record(
    '"js/main"', 0, "(localTypes 4)", lst(Block, [
        block([], call_term(place(1), f'(ctor {C}Callee.native "js.realm")', [], 1)),
        block([f"(ctor {C}Statement.assign {place(2)} (ctor {C}Rvalue.aggregate (ctor {C}Agg.tuple) (nil {Operand})))"],
              call_term(place(3), f"(ctor {C}Callee.body prelude)", [copy(place(2)), copy(place(1)), copy(place(2))], 2)),
        block([], call_term(place(3), f'(ctor {C}Callee.host (preludeCheckpoint))', [], 3)),
        block([], call_term(place(0), f"(ctor {C}Callee.body program)", [copy(place(2)), copy(place(1)), copy(place(2))], 4)),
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
             "(programOf (programMain script) (lowerFunctions (arenaOf script) \"\" (project script functions) 0))"))
# A library object (Js.Syntax::Body, frontend/library.mjs): one prelude
# function alone as the script's function 0, whose functions have the prelude
# indices `paths`; its path is that of function 0
D(definition("lowerLibrary", [("body", J + "Body")], C + "Body",
             lets([("unit", J + "Script", "(project body script)"), ("a", "Arena", "(arenaOf unit)")],
                  match("(project unit functions)", "List", {
                      "nil": ([], f"(record {C}Body {{path := (project body path), arity := 3, locals := (nil {C}Ty), blocks := (nil {Block}), entry := 0, tracked := (ctor Option.none [Bool])}})"),
                      "cons": (["f", "rest"], f"(lowerFunction (record Arena {{nodes := (project a nodes), functions := (project a functions), entry := (project a entry), resultSlot := (project a resultSlot), size := (project a size), paths := (project body paths)}}) \"p\" 0 f)")}))))

out = ROOT / "src/Js/Lower.lex.tex"
out.write_text(module("Js.Lower", ["Js.Constants", "UorXCore.Syntax", "Js.Syntax", "Js.Values"], decls))
print("wrote", out, sum(len(d) for d in decls), "bytes")
