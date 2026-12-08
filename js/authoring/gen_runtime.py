"""Generate src/Js/Runtime.lex.tex: JavaScript's natives for core (Js.Runtime::step).

    python3 authoring/gen_runtime.py

JS values are core values:
  undefined  Value.unit
  null       Value.adt "null" 0 []
  boolean    Value.boolean b
  number     Value.int numberBits false bits        (binary64 bit pattern)
  string     Value.adt "string" length [Braun tree of Value.int unitBits units]  (Js.Values)
  object     Value.pointer (Root.heap a) []
An object is one heap cell, Value.adt "object" cls [props, proto, call, elements]:
  cls       Js.Constants' class codes (ordinary, array, function, error, arguments)
  props     a property store [next, live, entries, index]: entries is a Braun
            tree from insertion number to entry [key, value, enumerable, getter,
            setter, writable, configurable] (uninit once deleted), index a
            crit-bit trie on the key's own bits giving its insertion number
            (a path branches only where keys differ; the key is compared once,
            at its leaf), listing is in insertion order
            (an accessor has a getter or setter other than undefined)
  proto     the prototype, an object or null
  call      a closure (a callable object) or undefined
  elements  the elements of an array or arguments object: a tuple [count, tree]
            whose tree is a Braun tree (unit, or a tuple [element, odd, even])
            indexed in O(log n); a hole is Value.uninit
A natural the runtime keeps (a count, an insertion number, an address, a
hint) is Value.adt "nat" with the natural as its discriminant (nat, lex.nat_value):
no width.
The realm's intrinsic objects are reached through Store.state (see SLOTS).
A native that must run JS code (a getter, a setter, Function.prototype.call)
pushes that function's frame and answers `resume`.
"""
import json
import pathlib
import subprocess
from lex import *  # noqa
from gen_constants import HINTS as HINT_NAMES, OBJECT_FIELDS

generating("Js.Runtime")

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent

C = CORE
E = "UorXCore.Eval::"
F = "UorXCore.Float::"
B = "UorXCore.Bits::"
N = "Js.Number::"
V = C + "Value"
Store = C + "Store"
Native = C + "Native"
Call = C + "NativeCall"
LN = "(List Nat)"
LV = f"(List {V})"

decls = []
D = decls.append


def units(s):
    """the UTF-16 code units of a fixed text, written as the text"""
    return f"(Js.Values::textUnits {string(s)})"


S0 = f"(record {C}Signed {{negative := false, magnitude := 0}})"


def nat(n):
    """the natural n kept in a core value (lex.nat_value), named by Js.Values natName"""
    return nat_value(n, "(Js.Values::natName)")


UNDEF = f"(ctor {V}.unit)"
NAN = "(Js.Constants::nanBits)"

# the conversion slot is first: Js.Runtime::step reads it on every native call
SLOTS = ["conversion", "global", "objectProto", "functionProto", "arrayProto", "errorProto", "typeErrorProto",
         "rangeErrorProto", "referenceErrorProto", "stringProto", "numberProto", "booleanProto", "syntaxErrorProto", "mathObject",
         "symbols", "symbolProto"]
SLOT = {n: i for i, n in enumerate(SLOTS)}

# ------------------------------------------------------------- data types --

D(structure("JsProp", [("key", LN), ("value", V), ("enumerable", "Bool"), ("getter", V), ("setter", V), ("writable", "Bool"), ("configurable", "Bool")]))
D(structure("Obj", [("cls", "Nat"), ("props", V), ("proto", V), ("call", V), ("elements", V)]))
D(structure("Alloc", [("addr", "Nat"), ("store", Store)]))
D(inductive("Got", [("value", [V]), ("getter", [V, V]), ("missing", [])]))      # getter: function, receiver
D(inductive("Prim", [("value", [V]), ("failed", [Native])]))                    # a conversion that may not finish
D(inductive("Codes", [("found", [LN]), ("failed", [Native])]))

# ------------------------------------------------------------ primitives --

D(definition("jsString", [("codes", LN)], V, "(Js.Values::stringOf codes)"))


def js_number(bits):
    """jsNumber bits, made in place"""
    return f"(ctor {V}.int (Js.Constants::numberBits) false {bits})"


D(definition("jsNumber", [("bits", "Nat")], V, js_number("bits")))


def js_bool(b):
    """jsBool b, made in place"""
    return f"(ctor {V}.boolean {b})"


D(definition("jsBool", [("b", "Bool")], V, js_bool("b")))
D(definition("jsNull", [], V, f"(ctor {V}.adt \"null\" {S0} (nil {V}))"))
D(definition("jsObject", [("addr", "Nat")], V, f"(ctor {V}.pointer (ctor {C}Root.heap addr) (nil Nat))"))


def is_string(name):
    """whether a Value.adt named name is a string: kindOf's test, made in place"""
    return f"(prim equal {name} (Js.Values::stringName) : Bool)"


D(definition("kindOf", [("v", V)], "Nat", match("v", V, {
    "unit": ([], "(Js.Constants::kindUndefined)"), "boolean": (["b"], "(Js.Constants::kindBoolean)"), "int": (["w", "s", "bits"], "(Js.Constants::kindNumber)"),
    "adt": (["name", "d", "fs"], f'(if {is_string("name")} then (Js.Constants::kindString) else (if (prim equal name "null" : Bool) then (Js.Constants::kindNull) else (if (prim equal name "symbol" : Bool) then (Js.Constants::kindSymbol) else (Js.Constants::kindOther))))'),
    "pointer": (["root", "steps"], match("root", C + "Root", {"heap": (["a"], "(Js.Constants::kindObject)"), "local": (["x", "y"], "(Js.Constants::kindOther)")}))}, default="(Js.Constants::kindOther)")))
# (a string is the Value.adt named stringName: kindOf's test, made in place)
D(definition("codesOf", [("v", V)], LN,
             match("v", V, {"adt": (["name", "d", "fs"], "(if (prim equal name (Js.Values::stringName) : Bool) then (Js.Values::stringUnits v) else (nil Nat))")}, default="(nil Nat)")))
D(definition("stringOrEmpty", [("v", V)], V, "(if ((kindOf v) =? (Js.Constants::kindString)) then v else (jsString (nil Nat)))"))
D(definition("bitsOf", [("v", V)], "Nat", match("v", V, {"int": (["w", "s", "bits"], "bits"), "boolean": (["b"], "(if b then 1 else 0)")}, default=NAN)))


def addr_of(v):
    """addrOf v, read in place"""
    root, address = fresh(), fresh()
    return match(v, V, {"pointer": ([root, fresh()], match(root, C + "Root", {"heap": ([address], address), "local": ([fresh(), fresh()], "0")}))}, default="0")


D(definition("addrOf", [("v", V)], "Nat", addr_of("v")))
D(definition("boolOf", [("v", V)], "Bool", match("v", V, {"boolean": (["b"], "b")}, default="false")))
D(definition("natOf", [("v", V)], "Nat", match("v", V, {"adt": (["tag", "d", "fs"], "(project d magnitude)")}, default="0")))
D(definition("tupleOf", [("v", V)], LV, match("v", V, {"tuple": (["vs"], "vs")}, default=f"(nil {V})")))
D(definition("textOf", [("v", V)], "String", match("v", V, {"text": (["t"], "t")}, default='""')))

D(definition("join2", [("a", LN), ("b", LN)], LN, f"(prim append a b : {LN})"))
D(definition("dropCodes", [("a", LN), ("n", "Nat")], LN,
             match("a", "List", {"nil": ([], "(nil Nat)"), "cons": (["h", "t"], "(if (n =? 0) then (cons h t) else (dropCodes t (prim subtract n 1 : Nat)))")}), recursive="a"))
D(definition("takeCodes", [("a", LN), ("n", "Nat")], LN,
             match("a", "List", {"nil": ([], "(nil Nat)"), "cons": (["h", "t"], "(if (n =? 0) then (nil Nat) else (cons h (takeCodes t (prim subtract n 1 : Nat))))")}), recursive="a"))
D(definition("startsWith", [("a", LN), ("p", LN)], "Bool",
             match("p", "List", {"nil": ([], "true"),
                                  "cons": (["h", "t"], match("a", "List", {"nil": ([], "false"), "cons": (["g", "u"], "(if (h =? g) then (startsWith u t) else false)")}))}),
             recursive="p"))
D(definition("indexFrom", [("a", LN), ("p", LN), ("i", "Nat")], "(Option Nat)",
             match("a", "List", {"nil": ([], f"(if (startsWith (nil Nat) p) then {some('Nat', 'i')} else {none('Nat')})"),
                                  "cons": (["h", "t"], f"(if (startsWith (cons h t) p) then {some('Nat', 'i')} else (indexFrom t p (i + 1)))")}),
             recursive="a"))

# --------------------------------------------------------------- objects --

# (its flags made in place: every property defined is encoded)
D(definition("encodeProp", [("p", "JsProp")], V,
             f"(ctor {V}.tuple (cons (Js.Values::stringOf (project p key)) (cons (project p value) (cons {js_bool('(project p enumerable)')} (cons (project p getter) (cons (project p setter) (cons {js_bool('(project p writable)')} (cons {js_bool('(project p configurable)')} (nil {V})))))))))"))


def at(vs, i):
    """the field at position i of a tuple's fields vs (undefined past its end), read in place: a hot read
    pays for no call (its binders are fixed names, so it leaves fresh's count, and every digest after, as it was)"""
    return match(f"(prim index {vs} {i} : (Option {V}))", "Option", {"none": ([], UNDEF), "some": (["field"], "field")})


D(definition("nthOr", [("vs", LV), ("i", "Nat")], V, at("vs", "i")))
# an entry found under key (its stored key is key's string, so not read back)
ENTRY = ["k", "value", "enumerable", "getter", "setter", "writable", "configurable"]  # encodeProp's order
ENTRY_FLAGS = ["enumerable", "writable", "configurable"]


def entry_record(read):
    """the property an entry's fields (each read by read) decode to, its flags read in place (boolOf)"""
    flag = lambda v: match(v, V, {"boolean": (["b"], "b")}, default="false")
    return "(record JsProp {key := key, %s})" % ", ".join(f"{f} := " + (flag(read(f)) if f in ENTRY_FLAGS else read(f)) for f in ENTRY[1:])


D(definition("decodeEntry", [("v", V), ("key", LN)], "JsProp",
             f"(let fs : {LV} := (tupleOf v); "
             + fields("fs", ENTRY, entry_record(lambda f: f), entry_record(lambda f: f"(nthOr fs {ENTRY.index(f)})")) + ")"))
D(definition("entryKey", [("e", V)], LN, "(codesOf (nthOr (tupleOf e) 0))"))
D(definition("decodeProp", [("v", V)], "JsProp", "(decodeEntry v (entryKey v))"))
# ------------------------------------------------------------- elements --
# An array's elements: [count, tree], the tree a Braun tree (Js.Values).
D(definition("mkElems", [("n", "Nat"), ("t", V)], V, f"(ctor {V}.tuple (cons {nat('n')} (cons t (nil {V}))))"))
D(definition("emptyElems", [], V, f"(mkElems 0 (ctor {V}.unit))"))


def nat_in(v):
    """natOf v, read in place"""
    return match(v, V, {"adt": (["nn", "nd", "nf"], "(project nd magnitude)")}, default="0")


def nat_at(vs, i):
    """natOf (nthOr vs i), read in place"""
    return match(f"(prim index {vs} {i} : (Option {V}))", "Option", {"none": ([], "0"), "some": (["field"], nat_in("field"))})


def tuple_in(v, body, default):
    """body with vs bound to the fields of v, a tuple (tupleOf, read in place); default for any other value"""
    return match(v, V, {"tuple": (["vs"], body)}, default=default)


# (each read in place, with no call: elements are read at every index)
D(definition("elemsCount", [("es", V)], "Nat", tuple_in("es", nat_at("vs", 0), "0")))
D(definition("elemsTree", [("es", V)], V, tuple_in("es", at("vs", 1), UNDEF)))
# (both fields read in one walk: with fewer, the tree is undefined and holds no index)
D(definition("elemsGet", [("es", V), ("i", "Nat")], f"(Option {V})",
             tuple_in("es", fields("vs", ["count", "tree"], f"(if (i <? {nat_in('count')}) then (Js.Values::btGet (i + 1) tree i) else {none(V)})", none(V)), none(V))))
D(definition("elemsList", [("es", V)], LV, "(Js.Values::btList ((elemsCount es) + 1) (elemsTree es))"))
D(definition("elemsOf", [("vs", LV)], V, f"(let n : Nat := ({E}countValues vs); (mkElems n (Js.Values::btOf (n + 1) vs)))"))
D(definition("elemsPush", [("es", V), ("v", V)], V,
             "(let n : Nat := (elemsCount es); (mkElems (n + 1) (Js.Values::btSet (n + 1) (elemsTree es) n v)))"))
D(definition("elemsPushAll", [("es", V), ("vs", LV)], V,
             match("vs", "List", {"nil": ([], "es"), "cons": (["h", "t"], "(elemsPushAll (elemsPush es h) t)")}), recursive="vs"))
D(definition("elemsPop", [("es", V)], V,
             "(let n : Nat := (elemsCount es); (if (n =? 0) then es else (mkElems (prim subtract n 1 : Nat) (Js.Values::btDropLast n (elemsTree es) (prim subtract n 1 : Nat)))))"))
# write index i: within the array, at its end, or past it (holes between)
D(definition("elemsPad", [("fuel", "Nat"), ("es", V), ("n", "Nat")], V,
             "(match fuel\n    | Nat.zero => es\n    | Nat.succ r => (if ((elemsCount es) <? n) then (elemsPad r (elemsPush es (ctor %s.uninit)) n) else es))" % V, recursive="fuel"))
D(definition("elemAt", [("es", V), ("i", "Nat")], V,
             match("(elemsGet es i)", "Option", {"none": ([], f"(ctor {V}.unit)"), "some": (["v"], "v")})))
D(definition("takeList", [("vs", LV), ("n", "Nat")], LV,
             match("vs", "List", {"nil": ([], f"(nil {V})"), "cons": (["h", "t"], f"(if (n =? 0) then (nil {V}) else (cons h (takeList t (prim subtract n 1 : Nat))))")}), recursive="vs"))
# a new length: drop the elements past it, or add holes up to it
D(definition("elemsResize", [("es", V), ("n", "Nat")], V,
             "(let m : Nat := (elemsCount es); (if (n <? m) then (elemsOf (takeList (elemsList es) n)) else (elemsPad (prim subtract n m : Nat) es n)))"))
D(definition("elemsSet", [("es", V), ("i", "Nat"), ("v", V)], V,
             "(let n : Nat := (elemsCount es); (if (i <? n) then (mkElems n (Js.Values::btSet (i + 1) (elemsTree es) i v)) else (elemsPush (elemsPad (prim subtract i n : Nat) es i) v)))"))
# ------------------------------------------------------- property store --
# [next, live, entries, index]: next numbers the next new property, live
# counts those not deleted. The index is a crit-bit (PATRICIA) trie over the
# key's own bits, no hash. Unit i of a key reads as its code plus one, and as
# zero past the key's end (so a key and its extensions differ); bits are
# ordered by unit, then from the high bit down. A leaf is Value.adt "leaf"
# with the insertion number as discriminant and the key's units as fields; an
# inner node is a tuple [int place false threshold, zero child, one child,
# mask] that branches on bit mask of unit place, the first bit at
# which the keys below it differ. They all agree above that bit, so the bit is
# set exactly when the unit is at least threshold (their common high bits
# with the mask): a step is one comparison. A path reads only the units it
# branches on, and the key is compared once, at the leaf. The empty index is
# unit.
D(definition("keyMatches", [("vs", LV), ("key", LN)], "Bool",
             match("vs", "List", {"nil": ([], match("key", "List", {"nil": ([], "true"), "cons": (["k", "ks"], "false")})),
                                   "cons": (["h", "t"], match("key", "List", {"nil": ([], "false"),
                                       "cons": (["k", "ks"], match("h", V, {"int": (["w", "sg", "u"], "(if (u =? k) then (keyMatches t ks) else false)")}, default="false"))}))}),
             recursive="vs"))


def crit_fields(head, z, o, rest):
    """an inner node of head (its place and threshold), children z and o, then the fields rest (its mask)"""
    return f"(ctor {V}.tuple (cons {head} (cons {z} (cons {o} {rest}))))"


def crit_node(j, th, z, o, m):
    """the inner node branching on bit mask m of unit j, at threshold th"""
    return crit_fields(f"(ctor {V}.int {j} false {th})", z, o, f"(cons {nat(m)} (nil {V}))")


def crit_inner(t, body, default):
    """body with j, th, z, o bound to the fields of inner node t (p its head, fs3 the fields after o); default otherwise"""
    return match(t, V, {"tuple": (["fs"], match("fs", "List", {"cons": (["p", "fs1"], match("p", V, {"int": (["j", "sg", "th"],
                 match("fs1", "List", {"cons": (["z", "fs2"], match("fs2", "List", {"cons": (["o", "fs3"], body)}, default=default))}, default=default))}, default=default))}, default=default))}, default=default)


def crit_side(key, j, th):
    """whether key's unit j is at least th: the one side"""
    return "(" + th + " <=? " + match(f"(prim index {key} {j} : (Option Nat))", "Option", {"none": ([], "0"), "some": (["cu"], "(cu + 1)")}) + ")"


D(definition("critUnit", [("key", LN), ("i", "Nat")], "Nat", match("(prim index key i : (Option Nat))", "Option", {"none": ([], "0"), "some": (["cu"], "(cu + 1)")})))
# the name of a leaf's Value.adt
D(definition("leafName", [], "String", string("leaf")))
D(definition("critLeafOf", [("key", LN), ("n", "Nat")], V,
             f"(ctor {V}.adt (leafName) (record {C}Signed {{negative := false, magnitude := n}}) (Js.Values::unitValues key))"))
# the leaf a key's bits lead to
D(definition("critLeaf", [("fuel", "Nat"), ("t", V), ("key", LN)], V,
             "(match fuel\n    | Nat.zero => t\n    | Nat.succ r => "
             + crit_inner("t", f"(critLeaf r (if {crit_side('key', 'j', 'th')} then o else z) key)", "t")
             + ")", recursive="fuel"))
# the first (highest) bit at which naturals a and b differ: halving both
# until they agree, m doubles to twice that bit
D(definition("critSpan", [("fuel", "Nat"), ("a", "Nat"), ("b", "Nat"), ("m", "Nat")], "Nat",
             "(match fuel\n    | Nat.zero => m\n    | Nat.succ r => (if (a =? b) then m else (critSpan r (prim quotient a 2 0 : Nat) (prim quotient b 2 0 : Nat) (prim multiply m 2 : Nat))))",
             recursive="fuel"))
D(structure("Crit", [("place", "Nat"), ("mask", "Nat"), ("threshold", "Nat")]))
D(definition("critAt", [("i", "Nat"), ("a", "Nat"), ("span", "Nat")], "Crit",
             "(let m : Nat := (prim quotient span 2 0 : Nat); (record Crit {place := i, mask := m, threshold := ((prim multiply (prim quotient a span 0 : Nat) span : Nat) + m)}))"))
# the first bit at which a stored key (vs, from unit i on) and another key differ
D(definition("critOf", [("vs", LV), ("key", LN), ("i", "Nat")], "Crit",
             match("vs", "List", {"nil": ([], "(let b : Nat := (critUnit key i); (critAt i b (critSpan b 0 b 1)))"),
                                   "cons": (["h", "t"], "(let a : Nat := ((bitsOf h) + 1); (let b : Nat := (critUnit key i); (if (a =? b) then (critOf t key (i + 1)) else (critAt i a (critSpan (a + b) a b 1)))))")}),
             recursive="vs"))
# the new key's leaf hangs off at bit (place, threshold) of the node maskValue
# marks, on the side of the key's own bit there, t on the other
D(definition("critSplit", [("t", V), ("key", LN), ("place", "Nat"), ("threshold", "Nat"), ("maskValue", V), ("leaf", V)], V,
             f"(let head : {V} := (ctor {V}.int place false threshold); (if {crit_side('key', 'place', 'threshold')} then {crit_fields('head', 't', 'leaf', '(cons maskValue (nil %s))' % V)} else {crit_fields('head', 'leaf', 't', '(cons maskValue (nil %s))' % V)}))"))
# insert below the nodes whose bit comes before (place, mask) (they are
# ordered along a path); a node on the way keeps its other fields as they are
D(definition("critInsert", [("fuel", "Nat"), ("t", V), ("key", LN), ("place", "Nat"), ("mask", "Nat"), ("threshold", "Nat"), ("maskValue", V), ("leaf", V)], V,
             "(match fuel\n    | Nat.zero => t\n    | Nat.succ r => "
             + crit_inner("t", "(let m : Nat := (natOf (nthOr fs 3)); (if ((place <? j) || ((place =? j) && (m <? mask))) then (critSplit t key place threshold maskValue leaf) else "
                          f"(if {crit_side('key', 'j', 'th')} then {crit_fields('p', 'z', '(critInsert r o key place mask threshold maskValue leaf)', 'fs3')} else {crit_fields('p', '(critInsert r z key place mask threshold maskValue leaf)', 'o', 'fs3')})))",
                          "(critSplit t key place threshold maskValue leaf)")
             + ")", recursive="fuel"))
# the new key's leaf in t at bit c
D(definition("critAdd", [("fuel", "Nat"), ("t", V), ("key", LN), ("c", "Crit"), ("leaf", V)], V,
             f"(critInsert fuel t key (project c place) (project c mask) (project c threshold) {nat('(project c mask)')} leaf)"))
# drop a key that is in t: its leaf's parent gives way to the sibling
D(definition("trieDrop", [("fuel", "Nat"), ("t", V), ("key", LN)], V,
             "(match fuel\n    | Nat.zero => t\n    | Nat.succ r => "
             + crit_inner("t", f"(let m : Nat := (natOf (nthOr fs 3)); (if {crit_side('key', 'j', 'th')} then (let o2 : {V} := (trieDrop r o key); "
                          + match("o2", V, {"unit": ([], "z")}, default=crit_node("j", "th", "z", "o2", "m"))
                          + f") else (let z2 : {V} := (trieDrop r z key); " + match("z2", V, {"unit": ([], "o")}, default=crit_node("j", "th", "z2", "o", "m")) + ")))",
                          f"(ctor {V}.unit)")
             + ")", recursive="fuel"))
D(definition("mkProps", [("next", "Nat"), ("live", "Nat"), ("entries", V), ("index", V)], V,
             f"(ctor {V}.tuple (cons {nat('next')} (cons {nat('live')} (cons entries (cons index (nil {V}))))))"))
D(definition("emptyProps", [], V, f"(mkProps 0 0 (ctor {V}.unit) (ctor {V}.unit))"))
D(definition("propsNext", [("ps", V)], "Nat", "(natOf (nthOr (tupleOf ps) 0))"))
D(definition("propsLive", [("ps", V)], "Nat", "(natOf (nthOr (tupleOf ps) 1))"))
D(definition("propsEntries", [("ps", V)], V, "(nthOr (tupleOf ps) 2)"))
D(definition("propsIndex", [("ps", V)], V, "(nthOr (tupleOf ps) 3)"))
# the leaf of the index a key leads to (a trie's depth is below its count of keys)
D(definition("propLeaf", [("ps", V), ("key", LN)], V, "(critLeaf ((propsNext ps) + 1) (propsIndex ps) key)"))
# the insertion number of a live key
D(definition("propSlot", [("ps", V), ("key", LN)], "(Option Nat)",
             match("(propLeaf ps key)", V, {"adt": (["tag", "d", "fs"], f"(if (keyMatches fs key) then {some('Nat', '(project d magnitude)')} else {none('Nat')})")}, default=none("Nat"))))
# the stored entry of a key, or none
D(definition("propEntry", [("ps", V), ("key", LN)], f"(Option {V})",
             match("(propSlot ps key)", "Option", {"none": ([], none(V)), "some": (["i"], "(Js.Values::btGet (i + 1) (propsEntries ps) i)")})))
# store entry e under key: in place, or a new number at the end whose leaf
# hangs off the index at the first bit where key leaves the key it led to
D(definition("propsAdd", [("ps", V), ("e", V), ("index", V)], V,
             "(let n : Nat := (propsNext ps); (mkProps (n + 1) ((propsLive ps) + 1) (Js.Values::btSet (n + 1) (propsEntries ps) n e) index))"))
D(definition("propsPut", [("ps", V), ("key", LN), ("e", V)], V,
             match("(propLeaf ps key)", V, {"adt": (["tag", "d", "fs"], "(if (keyMatches fs key) then (let i : Nat := (project d magnitude); (mkProps (propsNext ps) (propsLive ps) (Js.Values::btSet (i + 1) (propsEntries ps) i e) (propsIndex ps))) "
                                                    "else (propsAdd ps e (critAdd ((propsNext ps) + 1) (propsIndex ps) key (critOf fs key 0) (critLeafOf key (propsNext ps)))))")},
                   default="(propsAdd ps e (critLeafOf key (propsNext ps)))")))
# the live entries in insertion order
D(definition("liveEntries", [("vs", LV)], LV,
             match("vs", "List", {"nil": ([], f"(nil {V})"), "cons": (["h", "t"], match("h", V, {"uninit": ([], "(liveEntries t)")}, default="(cons h (liveEntries t))"))}),
             recursive="vs"))
D(definition("propsEntryList", [("ps", V)], LV, "(liveEntries (Js.Values::btList ((propsNext ps) + 1) (propsEntries ps)))"))
D(definition("propsOfEntries", [("ps", V), ("es", LV)], V,
             match("es", "List", {"nil": ([], "ps"), "cons": (["e", "t"], "(propsOfEntries (propsPut ps (entryKey e) e) t)")}), recursive="es"))
# delete a key; once most numbers are dead the store is rebuilt
D(definition("propsDelete", [("ps", V), ("key", LN)], V,
             match("(propSlot ps key)", "Option", {"none": ([], "ps"),
                 "some": (["i"], lets([("n", "Nat", "(propsNext ps)"),
                     ("after", V, f"(mkProps n (prim subtract (propsLive ps) 1 : Nat) (Js.Values::btSet (i + 1) (propsEntries ps) i (ctor {V}.uninit)) (trieDrop (n + 1) (propsIndex ps) key))")],
                     "(if ((prim multiply (propsLive after) 2 : Nat) <? n) then (propsOfEntries (emptyProps) (propsEntryList after)) else after)"))})))
D(definition("decodeProps", [("vs", LV)], "(List JsProp)",
             match("vs", "List", {"nil": ([], "(nil JsProp)"), "cons": (["h", "t"], "(cons (decodeProp h) (decodeProps t))")}), recursive="vs"))
D(definition("propList", [("ps", V)], "(List JsProp)", "(decodeProps (propsEntryList ps))"))
def heap_get(store, addr):
    """core's heapGet in place: the cell at the address named addr of the store's heap, as arrayGet routes it to the
    old cells below the heap's base and to the young ones above it, and cellsGet reads them"""
    return lets([("held", f"{C}Heap", f"(project {store} heap)")],
                f"(if ({addr} <? (project held base)) then ({E}cellsGet (project held old) {addr}) "
                f"else ({E}cellsGet (project held young) (prim subtract {addr} (project held base) : Nat)))")


D(definition("encodeObj", [("o", "Obj")], V,
             f"(ctor {V}.adt \"object\" (record {C}Signed {{negative := false, magnitude := (project o cls)}}) {lst(V, [f'(project o {f})' for f in OBJECT_FIELDS])})"))
D(definition("emptyObj", [("cls", "Nat"), ("proto", V)], "Obj",
             f"(record Obj {{cls := cls, props := (emptyProps), proto := proto, call := {UNDEF}, elements := (emptyElems)}})"))
D(definition("objAt", [("store", Store), ("addr", "Nat")], "Obj",
             match(heap_get("store", "addr"), "Option", {
                 "none": ([], f"(emptyObj (Js.Constants::classOrdinary) (jsNull))"),
                 "some": (["cell"], match("cell", V, {"adt": (["name", "d", "fs"],
                     fields("fs", OBJECT_FIELDS, "(record Obj {cls := (project d magnitude), %s})" % ", ".join(f"{f} := {f}" for f in OBJECT_FIELDS),
                            "(record Obj {cls := (project d magnitude), %s})" % ", ".join(f"{f} := {at('fs', i)}" for i, f in enumerate(OBJECT_FIELDS))))},
                     default="(emptyObj (Js.Constants::classOrdinary) (jsNull))"))})))
D(definition("putObj", [("store", Store), ("addr", "Nat"), ("o", "Obj")], Store,
             f"({E}heapSet store addr (encodeObj o))"))
D(definition("newObj", [("store", Store), ("o", "Obj")], "Alloc",
             f"(record Alloc {{addr := ({E}heapSize store), store := ({E}allocate store (encodeObj o))}})"))
for name in SLOTS:
    D(definition(name, [("store", Store)], V, at("(project store state)", SLOT[name])))
D(definition("withProps", [("o", "Obj"), ("ps", V)], "Obj",
             "(record Obj {cls := (project o cls), props := ps, proto := (project o proto), call := (project o call), elements := (project o elements)})"))
D(definition("withProto", [("o", "Obj"), ("p", V)], "Obj",
             "(record Obj {cls := (project o cls), props := (project o props), proto := p, call := (project o call), elements := (project o elements)})"))
D(definition("withElems", [("o", "Obj"), ("es", V)], "Obj",
             "(record Obj {cls := (project o cls), props := (project o props), proto := (project o proto), call := (project o call), elements := es})"))
D(definition("withElements", [("o", "Obj"), ("es", LV)], "Obj", "(withElems o (elemsOf es))"))
D(definition("dataProp", [("key", LN), ("value", V), ("enumerable", "Bool")], "JsProp",
             f"(record JsProp {{key := key, value := value, enumerable := enumerable, getter := {UNDEF}, setter := {UNDEF}, writable := true, configurable := true}})"))
# (undefined, of kindUndefined, is the unit alone: kindOf's test, made in place)
D(definition("isAccessor", [("p", "JsProp")], "Bool",
             match("(project p getter)", V, {"unit": ([], match("(project p setter)", V, {"unit": ([], "false")}, default="true"))}, default="true")))
D(definition("findProp", [("ps", V), ("key", LN)], "(Option JsProp)",
             match("(propEntry ps key)", "Option", {"none": ([], none("JsProp")), "some": (["e"], some("JsProp", "(decodeEntry e key)"))})))
D(definition("defineProp", [("ps", V), ("p", "JsProp")], V, "(propsPut ps (project p key) (encodeProp p))"))
# replace a data value, or add an enumerable data property at the end
D(definition("putProp", [("ps", V), ("key", LN), ("value", V)], V,
             match("(findProp ps key)", "Option", {"none": ([], "(defineProp ps (dataProp key value true))"),
                   "some": (["p"], "(defineProp ps (record JsProp {key := key, value := value, enumerable := (project p enumerable), getter := (project p getter), setter := (project p setter), writable := (project p writable), configurable := (project p configurable)}))")})))
D(definition("removeProp", [("ps", V), ("key", LN)], V, "(propsDelete ps key)"))
D(definition("propsFrom", [("acc", V), ("ps", "(List JsProp)")], V,
             match("ps", "List", {"nil": ([], "acc"), "cons": (["p", "t"], "(propsFrom (defineProp acc p) t)")}), recursive="ps"))
D(definition("propsOf", [("ps", "(List JsProp)")], V, "(propsFrom (emptyProps) ps)"))

# array index keys: canonical decimal below 2^32 - 1
D(definition("digitsValue", [("codes", LN), ("acc", "Nat")], "(Option Nat)",
             match("codes", "List", {"nil": ([], some("Nat", "acc")),
                                      "cons": (["h", "t"], f"(if (((Js.Constants::codeZero) <=? h) && (h <=? (Js.Constants::codeNine))) then (digitsValue t ((prim multiply acc (Js.Constants::decimalBase) : Nat) + (prim subtract h (Js.Constants::codeZero) : Nat))) else {none('Nat')})")}),
             recursive="codes"))
D(definition("arrayIndex", [("key", LN)], "(Option Nat)",
             match("key", "List", {"nil": ([], none("Nat")),
                                    "cons": (["h", "t"], match("(digitsValue (cons h t) 0)", "Option", {
                                        "none": ([], none("Nat")),
                                        "some": (["n"], f"(if (((h =? (Js.Constants::codeZero)) && (not ((Js.Values::countCodes t) =? 0))) || ((Js.Constants::maxIndex) <=? n)) then {none('Nat')} else {some('Nat', 'n')})")}))})))
LENGTH = units("length")
D(definition("lengthKey", [], LN, LENGTH))
D(definition("isElementKey", [("key", LN)], "Bool",
             "((Js.Values::codesEq key (lengthKey)) || (match (arrayIndex key)\n      | Option.none => false\n      | Option.some i => true))"))


def arrayish(cls):
    """whether an object of class cls keeps elements (Js.Constants orders the arrayish classes last)"""
    return f"((Js.Constants::classArray) <=? {cls})"


D(definition("countVals", [("vs", LV)], "Nat", f"({E}countValues vs)"))
D(definition("isArrayish", [("o", "Obj")], "Bool", arrayish("(project o cls)")))

# integrity (Js.Constants' integrity levels) is kept in a hidden
# property whose key is no string's: one code past the last code point
HIDDEN = "(cons (Js.Constants::hiddenKey) (nil Nat))"
D(definition("integrityKey", [], LN, HIDDEN))
D(definition("integrity", [("o", "Obj")], "Nat",
             match("(findProp (project o props) (integrityKey))", "Option", {"none": ([], "(Js.Constants::integrityExtensible)"), "some": (["p"], "(natOf (project p value))")})))
D(definition("isHiddenKey", [("key", LN)], "Bool",
             match("key", "List", {"nil": ([], "false"), "cons": (["h", "t"], "((Js.Constants::hiddenKey) <=? h)")})))
D(definition("elementProp", [("key", LN), ("v", V), ("en", "Bool"), ("level", "Nat")], "JsProp",
             f"(record JsProp {{key := key, value := v, enumerable := en, getter := {UNDEF}, setter := {UNDEF}, writable := (level <? (Js.Constants::integrityFrozen)), configurable := (level <? (Js.Constants::integritySealed))}})"))
# own property, including the virtual elements and length of arrays


def own_prop(index):
    """ownProp's body, the key's array index (an Option Nat) read as index"""
    return (f"(if (isArrayish o) then (if (Js.Values::codesEq key (lengthKey)) then (if ((project o cls) =? (Js.Constants::classArguments)) then (findProp (project o props) key) else {some('JsProp', '(elementProp key ' + js_number('(' + N + 'fromNat (elemsCount (project o elements)))') + ' false (integrity o))')}) else "
            + match(index, "Option", {
                "none": ([], "(findProp (project o props) key)"),
                "some": (["i"], match("(elemsGet (project o elements) i)", "Option", {
                    "none": ([], "(findProp (project o props) key)"),
                    "some": (["v"], match("v", V, {"uninit": ([], none("JsProp"))}, default=some("JsProp", "(elementProp key v true (integrity o))")))}))})
            + ") else (findProp (project o props) key))")


D(definition("ownProp", [("o", "Obj"), ("key", LN)], "(Option JsProp)", own_prop("(arrayIndex key)")))
# The walks a write of a number key that is an array index makes take the
# index (idx, arrayIndex of its text) as found, and parse no text: ownPropAt,
# lookupAt, plainPutAt and putValueAt are ownProp, lookup, plainPut and
# putValue so.
D(definition("ownPropAt", [("o", "Obj"), ("key", LN), ("idx", "(Option Nat)")], "(Option JsProp)", own_prop("idx")))
# A prototype chain has no cycle (setPrototypeOf refuses one), so it is no
# longer than the heap: the walks below take that as their fuel (core's
# heapSize of the store, plus one, read in place).
CHAIN_BOUND = "((project (project store heap) size) + 1)"


# A walk up a prototype chain (walkEntry, walkChain) reads an ordinary
# object's property store where it is kept: the trie finds the key, and no
# entry is decoded on the way. It stops at an arrayish object that may answer
# the key from its elements or length (elementish), whose own property its
# caller reads (ownProp). The caller spends a unit of its fuel and gives the
# walk the rest, and walks on from an arrayish object's prototype with that
# rest too: a chain is no longer than the heap (CHAIN_BOUND less one), so
# neither runs out.
# a key an arrayish object may answer other than from its store: its length,
# or one that starts with a digit (as every array index does)
D(definition("elementish", [("key", LN)], "Bool",
             "((Js.Values::codesEq key (lengthKey)) || "
             + match("key", "List", {"nil": ([], "false"), "cons": (["h", "t"], "(((Js.Constants::codeZero) <=? h) && (h <=? (Js.Constants::codeNine)))")}) + ")"))


def walk_def(name, params, result, end, stop, step, own=None):
    """a walk up a prototype chain from the object at addr, with the parameters params after addr (the key first):
    end where it finds nothing, stop at an arrayish object that may answer the key, and step(read, on) at any other
    object, read reading its fields and on(nothing) walking on from its prototype (nothing when it has none). An
    arrayish object stops it when the key is elementish, or as own(ordinary, skip) has it: ordinary its step as an
    ordinary object's, skip walking on from its prototype"""
    again = lambda a: f"({name} r store {a}{''.join(' ' + n for n, _ in params)})"
    on = lambda read: lambda nothing: match(read("proto"), V, {"pointer": (["root", "steps"], match("root", C + "Root", {"heap": (["a"], again("a"))}, default=nothing))},
                                            default=nothing)
    D(definition(name, [("fuel", "Nat"), ("store", Store), ("addr", "Nat")] + params, result,
                 f"(match fuel\n    | Nat.zero => {end}\n    | Nat.succ r => "
                 + match(f"({E}heapGet store addr)", "Option", {"none": ([], end),
                     "some": (["cell"], match("cell", V, {"adt": (["nm", "d", "fs"], walk_object(step, on, end, stop, own))},
                         default=end))})
                 + ")", recursive="fuel"))


def walk_object(step, on, end, stop, own):
    """walk_def's step at the object of class (project d magnitude) whose fields are fs"""
    read = lambda f: at("fs", OBJECT_FIELDS.index(f))
    ordinary = fields("fs", OBJECT_FIELDS[:2], step(lambda f: f, on(lambda f: f)), step(read, on(read)))
    if own is None:
        return f"(if ({arrayish('(project d magnitude)')} && (elementish key)) then {stop} else {ordinary})"
    return f"(if {arrayish('(project d magnitude)')} then {own(ordinary, on(read)(end))} else {ordinary})"


# what lookup finds up a chain: the entry of the first store that holds the key, or nothing, or where it stopped
D(inductive("Found", [("entry", [V]), ("missing", []), ("arrayish", ["Nat"])]))
ENTRY_STEP = lambda read, on: match(f"(propEntry {read('props')} key)", "Option", {"some": (["e"], "(ctor Found.entry e)"), "none": ([], on("(ctor Found.missing)"))})
walk_def("walkEntry", [("key", LN)], "Found", "(ctor Found.missing)", "(ctor Found.arrayish addr)", ENTRY_STEP)
# walkEntry for a key whose array index is idx, as an arrayish object answers
# it (ownPropAt): from an element it holds (or its length), stopping there;
# from nothing for a hole; else from its store
walk_def("walkEntryAt", [("key", LN), ("idx", "(Option Nat)")], "Found", "(ctor Found.missing)", "(ctor Found.arrayish addr)", ENTRY_STEP,
         lambda ordinary, skip: "(if (Js.Values::codesEq key (lengthKey)) then (ctor Found.arrayish addr) else "
         + match("idx", "Option", {"none": ([], ordinary), "some": (["i"], match(f"(elemsGet {at('fs', OBJECT_FIELDS.index('elements'))} i)", "Option", {
             "none": ([], ordinary), "some": (["v"], match("v", V, {"uninit": ([], skip)}, default="(ctor Found.arrayish addr)"))}))}) + ")")


def lookup_def(name, extra, own, walk):
    """lookup (or lookupAt, with the parameters extra), an arrayish object's own property read by own, the walk walk"""
    again = lambda a: f"({name} r store {a} key{''.join(' ' + n for n, _ in extra)})"
    D(definition(name, [("fuel", "Nat"), ("store", Store), ("addr", "Nat"), ("key", LN)] + extra, "(Option JsProp)",
                 "(match fuel\n    | Nat.zero => (ctor Option.none [JsProp])\n    | Nat.succ r => "
                 + match(walk, "Found", {"entry": (["e"], some("JsProp", "(decodeEntry e key)")), "missing": ([], none("JsProp")),
                     "arrayish": (["here"], "(let o : Obj := (objAt store here); "
                         + match(own, "Option", {"some": (["p"], some("JsProp", "p")),
                                                 "none": ([], f"(if ((kindOf (project o proto)) =? (Js.Constants::kindObject)) then {again('(addrOf (project o proto))')} else {none('JsProp')})")})
                         + ")")})
                 + ")", recursive="fuel"))


lookup_def("lookup", [], "(ownProp o key)", "(walkEntry r store addr key)")
lookup_def("lookupAt", [("idx", "(Option Nat)")], "(ownPropAt o key idx)", "(walkEntryAt r store addr key idx)")
D(definition("gotOf", [("p", "(Option JsProp)"), ("receiver", V)], "Got",
             match("p", "Option", {"none": ([], "(ctor Got.missing)"),
                                    "some": (["q"], "(if (isAccessor q) then (ctor Got.getter (project q getter) receiver) else (ctor Got.value (project q value)))")})))
# a stored entry as a get finds it (gotOf of its decoded property): an
# accessor's getter with the receiver, or the value, read off the entry
ENTRY_GOT = ["k", "value", "enumerable", "getter", "setter"]


def entry_got(read):
    """(isAccessor's test, which takes no fresh binder: propGot's digest, the
    jet's pin, is then the same whatever is generated before it)"""
    return (f"(if (((kindOf {read('getter')}) =? (Js.Constants::kindUndefined)) && ((kindOf {read('setter')}) =? (Js.Constants::kindUndefined))) "
            f"then (ctor Got.value {read('value')}) else (ctor Got.getter {read('getter')} receiver))")


D(definition("entryGot", [("e", V), ("receiver", V)], "Got",
             f"(let fs : {LV} := (tupleOf e); " + fields("fs", ENTRY_GOT, entry_got(lambda f: f), entry_got(lambda f: f"(nthOr fs {ENTRY.index(f)})")) + ")"))
# what a get of key finds in a property store
D(definition("propGot", [("ps", V), ("key", LN), ("receiver", V)], "Got",
             match("(propEntry ps key)", "Option", {"none": ([], "(ctor Got.missing)"), "some": (["e"], "(entryGot e receiver)")})))
# what a get of key finds from the object at addr up its prototype chain
# (gotOf of lookup's property): an ordinary object's entry is read where its
# store keeps it (propGot), and not decoded
D(inductive("Walk", [("got", ["Got"]), ("arrayish", ["Nat"])]))
walk_def("walkChain", [("key", LN), ("receiver", V)], "Walk", "(ctor Walk.got (ctor Got.missing))", "(ctor Walk.arrayish addr)",
         lambda read, on: f"(let got : Got := (propGot {read('props')} key receiver); " + match("got", "Got", {"missing": ([], on("(ctor Walk.got got)"))}, default="(ctor Walk.got got)") + ")")
D(definition("getChain", [("fuel", "Nat"), ("store", Store), ("addr", "Nat"), ("key", LN), ("receiver", V)], "Got",
             "(match fuel\n    | Nat.zero => (ctor Got.missing)\n    | Nat.succ r => "
             + match("(walkChain r store addr key receiver)", "Walk", {"got": (["g"], "g"),
                 "arrayish": (["here"], "(let o : Obj := (objAt store here); "
                     + match("(ownProp o key)", "Option", {"some": (["p"], f"(gotOf {some('JsProp', 'p')} receiver)"),
                                                         "none": ([], "(if ((kindOf (project o proto)) =? (Js.Constants::kindObject)) then (getChain r store (addrOf (project o proto)) key receiver) else (ctor Got.missing))")})
                     + ")")})
             + ")", recursive="fuel"))
D(definition("getFrom", [("store", Store), ("base", V), ("key", LN)], "Got",
             f"(let k : Nat := (kindOf base); (if (k =? (Js.Constants::kindObject)) then (getChain {CHAIN_BOUND} store {addr_of('base')} key base) else (if (k =? (Js.Constants::kindString)) then "
             f"(if (Js.Values::codesEq key (lengthKey)) then (ctor Got.value {js_number(f'({N}fromNat (Js.Values::stringLength base))')}) else "
             + match("(arrayIndex key)", "Option", {
                 "none": ([], f"(getChain {CHAIN_BOUND} store (addrOf (stringProto store)) key base)"),
                 "some": (["i"], match("(Js.Values::stringUnit base i)", "Option", {
                     "none": ([], f"(getChain {CHAIN_BOUND} store (addrOf (stringProto store)) key base)"),
                     "some": (["u"], "(ctor Got.value (jsString (cons u (nil Nat))))")}))})
             + f") else (if (k =? (Js.Constants::kindNumber)) then (getChain {CHAIN_BOUND} store (addrOf (numberProto store)) key base) else (if (k =? (Js.Constants::kindBoolean)) then (getChain {CHAIN_BOUND} store (addrOf (booleanProto store)) key base) else (if ((k =? (Js.Constants::kindSymbol)) && ((kindOf (symbolProto store)) =? (Js.Constants::kindObject))) then (getChain {CHAIN_BOUND} store (addrOf (symbolProto store)) key base) else (ctor Got.missing)))))))"))

# errors
D(definition("makeError", [("store", Store), ("proto", V), ("message", LN)], "Alloc",
             f"(newObj store (record Obj {{cls := (Js.Constants::classError), props := (propsOf (cons (dataProp {units('message')} (jsString message) false) (nil JsProp))), proto := proto, call := {UNDEF}, elements := (emptyElems)}}))"))
D(definition("makeBareError", [("store", Store), ("proto", V)], "Alloc",
             f"(newObj store (record Obj {{cls := (Js.Constants::classError), props := (emptyProps), proto := proto, call := {UNDEF}, elements := (emptyElems)}}))"))
D(definition("throwError", [("store", Store), ("proto", V), ("message", LN)], Native,
             f"(let a : Alloc := (makeError store proto message); (ctor {Native}.raised (jsObject (project a addr)) (project a store)))"))
D(definition("typeError", [("store", Store), ("message", LN)], Native, "(throwError store (typeErrorProto store) message)"))

# frames: run a JS function value as a call from the native's own call site.
# A body the program does not hold yet (a prelude function, a library object)
# stops the native with Outcome.effect "uor.load" [path] and the store the
# native began with: once the host has added the body, the run steps that
# native call again and finds it.
# a JS function's frame arguments: its captures, `this`, the arguments'
# tuple, then each argument again in its own local (as Js.Lower's calls pass
# them, so that its parameters are found in place)
D(definition("frameArgs", [("caps", LV), ("this", V), ("args", LV)], LV,
             f"(cons (ctor {V}.tuple caps) (cons this (cons (ctor {V}.tuple args) args)))"))
D(definition("pushCall", [("call", Call), ("store", Store), ("fnv", V), ("this", V), ("args", LV)], Native,
             lets([("o", "Obj", "(objAt store (addrOf fnv))")], match("(project o call)", V, {
                 "closure": (["path", "caps"], match(f"({E}findBody (project (project call program) bodies) path)", "Option", {
                     "none": ([], f"(ctor {Native}.stop ({E}loadBody path (project call store)))"),
                     "some": (["body"], f"(ctor {Native}.resume ({E}pushFrame store ({E}enterFrame body (frameArgs caps this args) (project call destination) (project call target) (project call unwind) (ctor Option.none [String]) (nil {V}) (project call site))))")}))},
                 default=f"(typeError store {units('is not a function')})"))))

# ---------------------------------------------------------- conversions --

# what calling v calls: an object's closure (undefined, or a closure)
D(definition("callOf", [("store", Store), ("v", V)], V,
             match("v", V, {"pointer": (["root", "steps"], match("root", C + "Root", {"heap": (["addr"], match(heap_get("store", "addr"), "Option", {
                 "some": (["cell"], match("cell", V, {"adt": (["nm", "d", "fs"], at("fs", "(Js.Constants::objectCallField)"))}, default=UNDEF))}, default=UNDEF))}, default=UNDEF))}, default=UNDEF)))
D(definition("isClosure", [("c", V)], "Bool", "((kindOf c) =? (Js.Constants::kindOther))"))
D(definition("isCallable", [("store", Store), ("v", V)], "Bool", "(isClosure (callOf store v))"))
D(definition("isFunctionClass", [("c", "Nat")], "Bool", "((c =? (Js.Constants::classFunction)) || (c =? (Js.Constants::classArrow)))"))
D(definition("typeofCodes", [("store", Store), ("v", V)], LN,
             "(let k : Nat := (kindOf v); (if (k =? (Js.Constants::kindUndefined)) then %s else (if (k =? (Js.Constants::kindNull)) then %s else (if (k =? (Js.Constants::kindBoolean)) then %s else (if (k =? (Js.Constants::kindNumber)) then %s else (if (k =? (Js.Constants::kindString)) then %s else (if (k =? (Js.Constants::kindSymbol)) then %s else (if (isCallable store v) then %s else %s))))))))"
             % (units("undefined"), units("object"), units("boolean"), units("number"), units("string"), units("symbol"), units("function"), units("object"))))
D(definition("truthy", [("v", V)], "Bool",
             f"(let k : Nat := (kindOf v); (if (k =? (Js.Constants::kindBoolean)) then (boolOf v) else (if (k =? (Js.Constants::kindNumber)) then (not (((bitsOf v) =? 0) || (((bitsOf v) =? (Js.Constants::signBit)) || ({N}isNaN (bitsOf v))))) else (if (k =? (Js.Constants::kindString)) then (not ((Js.Values::stringLength v) =? 0)) else ((k =? (Js.Constants::kindObject)) || (k =? (Js.Constants::kindSymbol)))))))"))
D(definition("isBuiltinFn", [("store", Store), ("v", V)], "Bool",
             match("(project (objAt store (addrOf v)) call)", V, {"closure": (["path", "caps"], '(prim equal path "js/native" : Bool)')}, default="true")))
# ToPrimitive and ToString without running user code: an object whose
# toString or valueOf is a user function stops with `undefined`.
SYMBOL_BASE = "(Js.Constants::symbolKeyBase)"
D(definition("symbolNumber", [("v", V)], "Nat", match("v", V, {"adt": (["name", "d", "fs"], "(project d magnitude)")}, default="0")))
D(definition("symbolDescription", [("v", V)], V, match("v", V, {"adt": (["name", "d", "fs"], at("fs", 0))}, default=UNDEF)))
D(definition("symbolText", [("v", V)], LN,
             f"(join2 {units('Symbol(')} (join2 (codesOf (symbolDescription v)) {units(')')}))"))
D(definition("symbolKey", [("v", V)], LN, f"(cons ({SYMBOL_BASE} + (symbolNumber v)) (nil Nat))"))
D(definition("makeSymbol", [("n", "Nat"), ("desc", V)], V,
             f"(ctor {V}.adt \"symbol\" (record {C}Signed {{negative := false, magnitude := n}}) (cons desc (nil {V})))"))
# A number key that is an array index (its text canonical decimal below
# 2^32 - 1, -0 reading as 0) is that index, read off its bits: a positive x
# below maxIndexBits is a whole number when it is at least one and its
# significand's bits below its binary point (integralExponent less its biased
# exponent of them) are zero.
D(definition("numberIndex", [("x", "Nat")], "(Option Nat)",
             f"(if ((x =? 0) || (x =? (Js.Constants::signBit))) then {some('Nat', '0')} else (if (x <? (Js.Constants::maxIndexBits)) then "
             + lets([("e", "Nat", "(prim quotient x (Js.Constants::twoPow52) 0 : Nat)")],
                    f"(if (e <? (Js.Constants::exponentBias)) then {none('Nat')} else "
                    + lets([("m", "Nat", "((Js.Constants::twoPow52) + (prim remainder x (Js.Constants::twoPow52) 0 : Nat))"),
                            ("unit", "Nat", f"({B}pow2 (prim subtract (Js.Constants::integralExponent) e : Nat))")],
                           f"(if ((prim remainder m unit 0 : Nat) =? 0) then {some('Nat', '(prim quotient m unit 0 : Nat)')} else {none('Nat')})") + ")")
             + f" else {none('Nat')}))"))
# a number's text: an array index's is its decimal (numberIndex), read
# without numberToString's general conversion
D(definition("numberText", [("x", "Nat")], LN,
             match("(numberIndex x)", "Option", {"some": (["i"], f"({N}decimalCodes i)"), "none": ([], f"({N}numberToString x)")})))
# (by the value's constructor, as kindOf reads it: only a Value.adt has its kind found by kindOf)
D(definition("primString", [("v", V)], LN, match("v", V, {
    "unit": ([], units("undefined")),
    "boolean": (["b"], f"(if b then {units('true')} else {units('false')})"),
    "int": (["w", "sg", "bits"], "(numberText bits)"),
    "adt": (["name", "d", "fs"], f"(let k : Nat := (kindOf v); (if (k =? (Js.Constants::kindString)) then (Js.Values::stringUnits v) else (if (k =? (Js.Constants::kindNull)) then {units('null')} else (if (k =? (Js.Constants::kindSymbol)) then (symbolText v) else (nil Nat)))))")},
    default="(nil Nat)")))
# a primitive as a JS string value: a string is kept as it is (its tree)
D(definition("primStringValue", [("v", V)], V,
             "(if ((kindOf v) =? (Js.Constants::kindString)) then v else (jsString (primString v)))"))
D(definition("primNumber", [("v", V)], "Nat",
             f"(let k : Nat := (kindOf v); (if (k =? (Js.Constants::kindUndefined)) then {NAN} else (if (k =? (Js.Constants::kindNull)) then 0 else (if (k =? (Js.Constants::kindBoolean)) then (if (boolOf v) then (Js.Constants::oneBits) else 0) else (if (k =? (Js.Constants::kindNumber)) then (bitsOf v) else (if (k =? (Js.Constants::kindString)) then ({N}stringToNumber (codesOf v)) else {NAN}))))))"))
D(definition("errorText", [("store", Store), ("v", V)], LN,
             lets([("nm", LN, f"(match (gotOf (lookup {CHAIN_BOUND} store (addrOf v) {units('name')}) v)\n      | Got.value x => (if ((kindOf x) =? (Js.Constants::kindUndefined)) then {units('Error')} else (primString x))\n      | Got.getter g x => {units('Error')}\n      | Got.missing => {units('Error')})"),
                   ("msg", LN, f"(match (gotOf (lookup {CHAIN_BOUND} store (addrOf v) {units('message')}) v)\n      | Got.value x => (if ((kindOf x) =? (Js.Constants::kindUndefined)) then (nil Nat) else (primString x))\n      | Got.getter g x => (nil Nat)\n      | Got.missing => (nil Nat))")],
                  f"(if ((Js.Values::countCodes msg) =? 0) then nm else (if ((Js.Values::countCodes nm) =? 0) then msg else (join2 nm (join2 {units(': ')} msg))))")))
# well-known symbols, created first by prelude/lib/symbol.js in this order:
D(definition("hasSymbolProp", [("store", Store), ("v", V), ("n", "Nat")], "Bool",
             match(f"(lookup {CHAIN_BOUND} store (addrOf v) (cons ({SYMBOL_BASE} + n) (nil Nat)))", "Option", {"none": ([], "false"), "some": (["p"], "(if (isAccessor p) then true else (not ((kindOf (project p value)) <=? (Js.Constants::kindNull))))")})))
D(definition("stringTag", [("store", Store), ("v", V)], "(Option (List Nat))",
             match(f"(lookup {CHAIN_BOUND} store (addrOf v) (cons ({SYMBOL_BASE} + (Js.Constants::symbolToStringTag)) (nil Nat)))", "Option", {"none": ([], f"(match (findProp (project (objAt store (addrOf v)) props) (cons ({SYMBOL_BASE} + (Js.Constants::symbolBuiltinTag)) (nil Nat)))\n      | Option.none => {none(LN)}\n      | Option.some q => {some(LN, '(codesOf (project q value))')})"), "some": (["p"], f"(if ((kindOf (project p value)) =? (Js.Constants::kindString)) then {some(LN, '(codesOf (project p value))')} else {none(LN)})")})))
D(definition("userConversion", [("store", Store), ("v", V)], "Bool",
             lets([("userVal", "Bool", f"(match (lookup {CHAIN_BOUND} store (addrOf v) {units('valueOf')})\n      | Option.none => false\n      | Option.some p => (if (isAccessor p) then true else (if ((kindOf (project p value)) =? (Js.Constants::kindObject)) then (not (isBuiltinFn store (project p value))) else false)))"),
                   ("userStr", "Bool", f"(match (lookup {CHAIN_BOUND} store (addrOf v) {units('toString')})\n      | Option.none => false\n      | Option.some p => (if (isAccessor p) then true else (if ((kindOf (project p value)) =? (Js.Constants::kindObject)) then (not (isBuiltinFn store (project p value))) else false)))")],
                  "(userVal || (userStr || (hasSymbolProp store v (Js.Constants::symbolToPrimitive))))")))
# User-defined conversions. A native that needs ToPrimitive of an object whose
# toString or valueOf is user code asks for it: it fails with a request (the
# raised marker `convert`), and `natives` runs the prelude's __toPrimitive on
# the object in a new frame whose return lands in js.memo. js.memo caches the
# primitive under (frame depth, block, object, hint) and marks a retry; the
# caller then re-enters the block of its call, which holds only the call
# (see Js.Lower's callWith), so the native runs again and finds the cached
# primitive. A native run that is not a retry first drops the cache entries
# of its depth and deeper, so a cached primitive never outlives the call that
# asked for it. Hints are Js.Constants' hint codes.
D(definition("rawNat", [("n", "Nat")], V, nat("n")))
D(definition("frameDepth", [("store", Store)], "Nat", "(project store height)"))
D(definition("topBlock", [("store", Store)], "Nat",
             match("(project store frames)", "List", {"nil": ([], "0"), "cons": (["f", "t"], "(project f block)")})))
D(definition("setSlot", [("store", Store), ("i", "Nat"), ("v", V)], Store,
             f"({E}withState store ({E}setValue (project store state) i v))"))
# The protocol's state is one slot, conversion: unit when no retry is marked
# and the cache is empty (as on most calls, so a native's bookkeeping reads
# one slot), else a tuple [mark, cache] of the marked retry's [depth, block]
# (or none) and the cache's entries.
D(definition("conversionParts", [("store", Store)], LV, "(tupleOf (conversion store))"))
D(definition("retryMarkOf", [("store", Store)], LV, "(tupleOf (nthOr (conversionParts store) 0))"))
D(definition("cacheEntries", [("store", Store)], LV, "(tupleOf (nthOr (conversionParts store) 1))"))
D(definition("conversionOf", [("mark", LV), ("cache", LV)], V, f"(ctor {V}.tuple (cons (ctor {V}.tuple mark) (cons (ctor {V}.tuple cache) (nil {V}))))"))
D(definition("withConversion", [("store", Store), ("mark", LV), ("cache", LV)], Store,
             f"(setSlot store {SLOT['conversion']} " + match("mark", "List", {"nil": ([], match("cache", "List", {"nil": ([], UNDEF)}, default="(conversionOf mark cache)"))}, default="(conversionOf mark cache)") + ")"))
D(definition("cacheFind", [("es", LV), ("d", "Nat"), ("b", "Nat"), ("addr", "Nat"), ("hint", "Nat")], f"(Option {V})",
             match("es", "List", {"nil": ([], none(V)),
                                   "cons": (["e", "t"], f"(let fs : {LV} := (tupleOf e); (if ((((natOf {at('fs', 0)}) =? d) && ((natOf {at('fs', 1)}) =? b)) && (((natOf {at('fs', 2)}) =? addr) && ((natOf {at('fs', 3)}) =? hint))) then {some(V, at('fs', 4))} else (cacheFind t d b addr hint)))")}),
             recursive="es"))
D(definition("cachedPrim", [("store", Store), ("addr", "Nat"), ("hint", "Nat")], f"(Option {V})",
             "(cacheFind (cacheEntries store) (frameDepth store) (topBlock store) addr hint)"))
D(definition("keepShallower", [("es", LV), ("d", "Nat")], LV,
             match("es", "List", {"nil": ([], f"(nil {V})"),
                                   "cons": (["e", "t"], f"(if ((natOf {at('(tupleOf e)', 0)}) <? d) then (cons e (keepShallower t d)) else (keepShallower t d))")}),
             recursive="es"))
D(definition("allShallower", [("es", LV), ("d", "Nat")], "Bool",
             match("es", "List", {"nil": ([], "true"),
                                   "cons": (["e", "t"], f"(if ((natOf {at('(tupleOf e)', 0)}) <? d) then (allShallower t d) else false)")}),
             recursive="es"))
# most native calls find no entry to drop: the store is then left as it is
D(definition("dropCache", [("store", Store), ("d", "Nat")], Store,
             f"(let es : {LV} := (cacheEntries store); (if (allShallower es d) then store else (withConversion store (retryMarkOf store) (keepShallower es d))))"))
D(definition("conversionRequest", [("store", Store), ("v", V), ("hint", "Nat")], Native,
             f"(ctor {Native}.raised (ctor {V}.adt \"convert\" (record {C}Signed {{negative := false, magnitude := 0}}) (cons v (cons (rawNat hint) (nil {V})))) store)"))
D(definition("userPrim", [("store", Store), ("v", V), ("hint", "Nat")], "Prim",
             match("(cachedPrim store (addrOf v) hint)", "Option", {"some": (["p"], "(ctor Prim.value p)"), "none": ([], "(ctor Prim.failed (conversionRequest store v hint))")})))
# an object that is not an array, converted without running user code
D(definition("builtinName", [("store", Store), ("f", V)], "String",
             f"(if ((kindOf f) =? (Js.Constants::kindObject)) then " + match("(project (objAt store (addrOf f)) call)", V, {"closure": (["path", "caps"], match("caps", "List", {
                 "nil": ([], '""'), "cons": (["h", "t"], match("h", V, {"text": (["nm"], "nm")}, default='""'))}))}, default='""') + ' else "")'))
D(definition("methodName", [("store", Store), ("v", V), ("key", LN)], "String",
             match(f"(lookup {CHAIN_BOUND} store (addrOf v) key)", "Option", {"none": ([], '""'), "some": (["p"], '(if (isAccessor p) then "" else (builtinName store (project p value)))')})))
# Object.prototype.toString's tag (Math's comes from its @@toStringTag)
D(definition("tagText", [("store", Store), ("v", V)], LN,
             lets([("k", "Nat", "(kindOf v)")],
                  f"(join2 {units('[object ')} (join2 (if (k =? (Js.Constants::kindUndefined)) then {units('Undefined')} else (if (k =? (Js.Constants::kindNull)) then {units('Null')} else (if (k =? (Js.Constants::kindBoolean)) then {units('Boolean')} else (if (k =? (Js.Constants::kindNumber)) then {units('Number')} else (if (k =? (Js.Constants::kindString)) then {units('String')} else "
                  f"(match (stringTag store v)\n      | Option.some tag => tag\n      | Option.none => (if ((addrOf v) =? (addrOf (mathObject store))) then {units('Math')} else (let c : Nat := (project (objAt store (addrOf v)) cls); (if (c =? (Js.Constants::classArray)) then {units('Array')} else (if (isFunctionClass c) then {units('Function')} else (if (c =? (Js.Constants::classError)) then {units('Error')} else (if (c =? (Js.Constants::classArguments)) then {units('Arguments')} else {units('Object')})))))))))))) {units(']')}))")))
D(definition("getOwnData", [("store", Store), ("addr", "Nat"), ("key", LN)], V,
             match("(findProp (project (objAt store addr) props) key)", "Option", {"none": ([], "(jsString (nil Nat))"), "some": (["p"], "(project p value)")})))
D(definition("functionText", [("store", Store), ("addr", "Nat")], LN,
             f"(join2 {units('function ')} (join2 (codesOf (getOwnData store addr {units('name')})) {units('() { [native code] }')}))"))
D(definition("objectPrim", [("store", Store), ("v", V), ("hint", "Nat")], "Prim",
             lets([("o", "Obj", "(objAt store (addrOf v))"), ("ts", "String", f"(methodName store v {units('toString')})")],
                  f"(if (userConversion store v) then (userPrim store v hint) else "
                  f"(if (prim equal ts \"Error.prototype.toString\" : Bool) then (ctor Prim.value (jsString (errorText store v))) else "
                  f"(if (prim equal ts \"Object.prototype.toString\" : Bool) then (ctor Prim.value (jsString (tagText store v))) else "
                  f"(if ((project o cls) =? (Js.Constants::classError)) then (ctor Prim.value (jsString (errorText store v))) else "
                  f"(if ((kindOf (project o call)) =? (Js.Constants::kindOther)) then (ctor Prim.value (jsString (functionText store (addrOf v)))) else (ctor Prim.value (jsString {units('[object Object]')})))))))")))
# Array join over primitive elements, without fuel; an element that is an
# object or a symbol leaves the join to the prelude's __arrayJoin, where
# nested arrays recurse through JS frames under the run's fuel and a cycle
# joins as "" (as engines do).
D(definition("joinPrims", [("vs", LV), ("sep", LN)], f"(Option {LN})",
             match("vs", "List", {"nil": ([], some(LN, "(nil Nat)")),
                                   "cons": (["h", "t"], lets([("hk", "Nat", "(kindOf h)")],
                                       f"(if ((hk =? (Js.Constants::kindObject)) || (hk =? (Js.Constants::kindSymbol))) then {none(LN)} else (let piece : {LN} := (if ((hk =? (Js.Constants::kindUndefined)) || ((hk =? (Js.Constants::kindNull)) || (hk =? (Js.Constants::kindOther)))) then (nil Nat) else (primString h)); "
                                       + match("t", "List", {"nil": ([], some(LN, "piece")),
                                                              "cons": (["h2", "t2"], match("(joinPrims t sep)", "Option", {"none": ([], none(LN)), "some": (["rest"], some(LN, "(join2 piece (join2 sep rest))"))}))}) + "))"))}),
             recursive="vs"))
D(definition("toPrimitive", [("store", Store), ("v", V), ("hint", "Nat")], "Prim",
             f"(if (not ((kindOf v) =? (Js.Constants::kindObject))) then (ctor Prim.value v) else (if (userConversion store v) then (userPrim store v hint) else (if ((project (objAt store (addrOf v)) cls) =? (Js.Constants::classArray)) then (match (joinPrims (elemsList (project (objAt store (addrOf v)) elements)) {units(',')})\n      | Option.some cs => (ctor Prim.value (jsString cs))\n      | Option.none => (userPrim store v hint)) else (objectPrim store v hint))))"))

# -------------------------------------------------------------- natives --
# Every native below has parameters (call : NativeCall, store, a, b, c) where
# a, b, c are its first three arguments (undefined when absent).

NATIVES = []


def native(name, body, defname=None):
    defname = defname or "n" + "".join(p[:1].upper() + p[1:] for p in name.replace("js.", "").split("."))
    D(definition(defname, [("call", Call), ("store", Store), ("a", V), ("b", V), ("c", V)], Native, body))
    NATIVES.append((name, defname))


def done(v, st="store"):
    return f"(ctor {Native}.done {v} {st})"


def with_codes(expr, var, body):
    return f"(match {expr}\n      | Codes.failed n => n\n      | Codes.found {var} => {body})"


def with_num(expr, var, body):
    return f"(match {expr}\n      | Prim.failed n => n\n      | Prim.value {var}0 => (let {var} : Nat := (bitsOf {var}0); {body}))"


def with_prim(expr, var, body):
    return f"(match {expr}\n      | Prim.failed n => n\n      | Prim.value {var} => {body})"


FLT = lambda op: f"({F}{op} (Js.Constants::exponentBits) (Js.Constants::fractionBits)"
D(definition("toStringCodes", [("store", Store), ("v", V)], "Codes",
             match("(toPrimitive store v (Js.Constants::hintString))", "Prim", {"value": (["p"], f"(if ((kindOf p) =? (Js.Constants::kindSymbol)) then (ctor Codes.failed (typeError store {units('Cannot convert a Symbol value to a string')})) else (ctor Codes.found (primString p)))"), "failed": (["n"], "(ctor Codes.failed n)")})))
D(definition("toNumberBits", [("store", Store), ("v", V)], "Prim",
             match("v", V, {"int": (["w", "sg", "x"], f"(ctor Prim.value {js_number('x')})")}, default=match("(toPrimitive store v (Js.Constants::hintNumber))", "Prim", {"value": (["p"], f"(if ((kindOf p) =? (Js.Constants::kindSymbol)) then (ctor Prim.failed (typeError store {units('Cannot convert a Symbol value to a number')})) else (ctor Prim.value {js_number('(primNumber p)')}))"), "failed": (["n"], "(ctor Prim.failed n)")}))))
# each operand's kind read once; two numbers are added first
ADD_NUMBERS = lambda x, y: done(js_number(f"({F}floatAdd (Js.Constants::exponentBits) (Js.Constants::fractionBits) {x} {y})"))


def add_prims(pa, pb, ka, kb):
    """js.add of the primitives pa and pb, of kinds ka and kb"""
    return let("anyString", "Bool", f"(({ka} =? (Js.Constants::kindString)) || ({kb} =? (Js.Constants::kindString)))",
               f"(if (({ka} =? (Js.Constants::kindNumber)) && ({kb} =? (Js.Constants::kindNumber))) then {ADD_NUMBERS(f'(bitsOf {pa})', f'(bitsOf {pb})')} else "
               f"(if (({ka} =? (Js.Constants::kindSymbol)) || ({kb} =? (Js.Constants::kindSymbol))) then (typeError store (if anyString then {units('Cannot convert a Symbol value to a string')} else {units('Cannot convert a Symbol value to a number')})) else "
               f"(if anyString then {done(f'(Js.Values::stringConcat {string_value(pa, ka)} {string_value(pb, kb)})')} else {ADD_NUMBERS(f'(primNumber {pa})', f'(primNumber {pb})')})))")


def string_value(p, k):
    """primStringValue of the primitive p, of kind k"""
    return f"(if ({k} =? (Js.Constants::kindString)) then {p} else (jsString (primString {p})))"


# js.add of any operands: primitives are their own ToPrimitive, only an
# object is converted
D(definition("addValues", [("store", Store), ("a", V), ("b", V)], Native, lets([("ka", "Nat", "(kindOf a)"), ("kb", "Nat", "(kindOf b)")],
    "(if ((ka =? (Js.Constants::kindObject)) || (kb =? (Js.Constants::kindObject))) then "
    + with_prim("(toPrimitive store a (Js.Constants::hintDefault))", "pa", with_prim("(toPrimitive store b (Js.Constants::hintDefault))", "pb",
                lets([("kpa", "Nat", "(kindOf pa)"), ("kpb", "Nat", "(kindOf pb)")], add_prims("pa", "pb", "kpa", "kpb"))))
    + f" else {add_prims('a', 'b', 'ka', 'kb')})")))
# two numbers, two strings, and a string and a number are added in place,
# their kinds read by their constructors (kindOf); any other operands by
# addValues
ADD_VALUES = "(addValues store a b)"
CONCAT = lambda x, y: done(f"(Js.Values::stringConcat {x} {y})")
native("js.add", match("a", V, {
    "int": (["aw", "asg", "x"], match("b", V, {
        "int": (["bw", "bsg", "y"], ADD_NUMBERS("x", "y")),
        "adt": (["nb", "db", "fb"], f"(if {is_string('nb')} then {CONCAT('(jsString (primString a))', 'b')} else {ADD_VALUES})")}, default=ADD_VALUES)),
    "adt": (["na", "da", "fa"], f"(if {is_string('na')} then " + match("b", V, {
        "int": (["bw", "bsg", "y"], CONCAT("a", "(jsString (primString b))")),
        "adt": (["nb", "db", "fb"], f"(if {is_string('nb')} then {CONCAT('a', 'b')} else {ADD_VALUES})")}, default=ADD_VALUES) + f" else {ADD_VALUES})")}, default=ADD_VALUES))
for nm, fop in (("sub", "floatSub"), ("mul", "floatMul"), ("div", "floatDiv"), ("rem", "floatRem")):
    native("js." + nm, with_num("(toNumberBits store a)", "x", with_num("(toNumberBits store b)", "y",
           done(js_number(f"({F}{fop} (Js.Constants::exponentBits) (Js.Constants::fractionBits) x y)")))))
# exponentiation: exact for an integral exponent (correctly rounded), else stopped
D(definition("isIntegralBits", [("x", "Nat")], "Bool", f"(({F}floatIsFinite (Js.Constants::exponentBits) (Js.Constants::fractionBits) x) && (({F}floatTrunc (Js.Constants::exponentBits) (Js.Constants::fractionBits) x) =? x))"))
D(definition("powRatio", [("x", "Nat"), ("n", "Nat"), ("inv", "Bool")], "Nat",
             f"(let neg : Bool := (((Js.Constants::signBit) <=? x) && ((prim remainder n 2 0 : Nat) =? 1)); "
             f"(let mag : Nat := ({F}floatMag (Js.Constants::exponentBits) (Js.Constants::fractionBits) x); (let sig : Nat := ({F}floatSig (Js.Constants::exponentBits) (Js.Constants::fractionBits) x); (let ex : Nat := ({F}floatExp (Js.Constants::exponentBits) (Js.Constants::fractionBits) x); "
             f"(if (mag =? 0) then (if (n =? 0) then (Js.Constants::oneBits) else (if inv then (if neg then (Js.Constants::negativeInfinityBits) else (Js.Constants::infinityBits)) else (if neg then (Js.Constants::signBit) else 0))) else "
             f"(let p0 : Nat := ({B}powBy sig n n); (let num : Nat := (if ((Js.Constants::integralExponent) <=? ex) then (prim multiply p0 ({B}pow2 (prim multiply (prim subtract ex (Js.Constants::integralExponent) : Nat) n : Nat)) : Nat) else p0); "
             f"(let den : Nat := (if ((Js.Constants::integralExponent) <=? ex) then 1 else ({B}pow2 (prim multiply (prim subtract (Js.Constants::integralExponent) ex : Nat) n : Nat))); (if inv then ({N}roundRatio neg den num) else ({N}roundRatio neg num den))))))))))"))
# exponentiation (Number::exponentiate): the special values as the spec gives
# them, exact for an integral exponent, sqrt for an exponent of one half (as
# V8's fdlibm pow), and otherwise stopped: the spec leaves the result
# implementation-approximated.
D(definition("isOddIntegral", [("y", "Nat")], "Bool",
             f"((isIntegralBits y) && ((prim remainder ({F}floatToNat (Js.Constants::exponentBits) (Js.Constants::fractionBits) (Js.Constants::integerBits) ({F}floatAbs (Js.Constants::exponentBits) (Js.Constants::fractionBits) y)) 2 0 : Nat) =? 1))"))
D(definition("expSpecial", [("x", "Nat"), ("y", "Nat")], "(Option Nat)", lets([
    ("ax", "Nat", f"({F}floatMag (Js.Constants::exponentBits) (Js.Constants::fractionBits) x)"), ("ay", "Nat", f"({F}floatMag (Js.Constants::exponentBits) (Js.Constants::fractionBits) y)"),
    ("ny", "Bool", f"({F}floatNegative (Js.Constants::exponentBits) (Js.Constants::fractionBits) y)"), ("nx", "Bool", f"({F}floatNegative (Js.Constants::exponentBits) (Js.Constants::fractionBits) x)"),
    ("odd", "Bool", "(isOddIntegral y)")],
    f"(if ({N}isNaN y) then (ctor Option.some [Nat] (Js.Constants::nanBits)) else (if (ay =? 0) then (ctor Option.some [Nat] (Js.Constants::oneBits)) else (if ({N}isNaN x) then (ctor Option.some [Nat] (Js.Constants::nanBits)) else "
    f"(if (ay =? (Js.Constants::infinityBits)) then (if (ax =? (Js.Constants::oneBits)) then (ctor Option.some [Nat] (Js.Constants::nanBits)) else (if ({B}sameBool ((Js.Constants::oneBits) <? ax) (not ny)) then (ctor Option.some [Nat] (Js.Constants::infinityBits)) else (ctor Option.some [Nat] 0))) else "
    f"(if (ax =? (Js.Constants::infinityBits)) then (if nx then (if ny then (ctor Option.some [Nat] (if odd then (Js.Constants::signBit) else 0)) else (ctor Option.some [Nat] (if odd then (Js.Constants::negativeInfinityBits) else (Js.Constants::infinityBits)))) else (ctor Option.some [Nat] (if ny then 0 else (Js.Constants::infinityBits)))) else "
    f"(if (ax =? 0) then (if ny then (ctor Option.some [Nat] (if (nx && odd) then (Js.Constants::negativeInfinityBits) else (Js.Constants::infinityBits))) else (ctor Option.some [Nat] (if (nx && odd) then (Js.Constants::signBit) else 0))) else "
    f"(if (isIntegralBits y) then (ctor Option.none [Nat]) else (if nx then (ctor Option.some [Nat] (Js.Constants::nanBits)) else (if (y =? (Js.Constants::halfBits)) then (ctor Option.some [Nat] ({F}floatSqrt (Js.Constants::exponentBits) (Js.Constants::fractionBits) x)) else (ctor Option.none [Nat]))))))))))")))
# a native that continues in JS: the marker `callJs` names a global function
D(definition("callJs", [("store", Store), ("fname", "String"), ("this", V), ("args", LV)], Native,
             f"(ctor {Native}.raised (ctor {V}.adt \"callJs\" (record {C}Signed {{negative := false, magnitude := 0}}) (cons (ctor {V}.text fname) (cons this (cons (ctor {V}.tuple args) (nil {V}))))) store)"))
# V8's ** is fdlibm's pow for every exponent but 1, -1 and 2 (x, 1/x and
# x*x, each one correctly rounded); fdlibm's pow is the prelude's __math_pow
native("js.exp", with_num("(toNumberBits store a)", "x", with_num("(toNumberBits store b)", "y",
       f"(match (expSpecial x y)\n      | Option.some r => {done('(jsNumber r)')}\n      | Option.none => (if ((y =? (Js.Constants::oneBits)) || ((y =? (Js.Constants::minusOneBits)) || (y =? (Js.Constants::twoBits)))) then "
       f"{done('(jsNumber (powRatio x (' + F + 'floatToNat (Js.Constants::exponentBits) (Js.Constants::fractionBits) (Js.Constants::integerBits) (' + F + 'floatAbs (Js.Constants::exponentBits) (Js.Constants::fractionBits) y)) (' + F + 'floatNegative (Js.Constants::exponentBits) (Js.Constants::fractionBits) y)))')} else (callJs store {string('__math_pow')} {UNDEF} (cons (jsNumber x) (cons (jsNumber y) (nil {V}))))))")))
D(definition("lessThan", [("store", Store), ("a", V), ("b", V)], "Prim",
             with_prim("(toPrimitive store a (Js.Constants::hintNumber))", "pa", with_prim("(toPrimitive store b (Js.Constants::hintNumber))", "pb",
                       f"(if (((kindOf pa) =? (Js.Constants::kindString)) && ((kindOf pb) =? (Js.Constants::kindString))) then (ctor Prim.value (jsBool (Js.Values::stringLess pa pb))) else "
                       f"(match ({N}numberLess (primNumber pa) (primNumber pb))\n        | Option.none => (ctor Prim.value {UNDEF})\n        | Option.some t => (ctor Prim.value (jsBool t))))")).replace("=> n\n", "=> (ctor Prim.failed n)\n")))
native("js.lt", with_prim("(lessThan store a b)", "r", f"(if ((kindOf r) =? (Js.Constants::kindUndefined)) then {done('(jsBool false)')} else {done('r')})"))
native("js.gt", with_prim("(lessThan store b a)", "r", f"(if ((kindOf r) =? (Js.Constants::kindUndefined)) then {done('(jsBool false)')} else {done('r')})"))
native("js.le", with_prim("(lessThan store b a)", "r", f"(if ((kindOf r) =? (Js.Constants::kindUndefined)) then {done('(jsBool false)')} else {done('(jsBool (not (boolOf r)))')})"))
native("js.ge", with_prim("(lessThan store a b)", "r", f"(if ((kindOf r) =? (Js.Constants::kindUndefined)) then {done('(jsBool false)')} else {done('(jsBool (not (boolOf r)))')})"))
# (strictEquals by the operands' kinds, for every pair it does not read in place)
D(definition("strictEqualsKinds", [("a", V), ("b", V)], "Bool",
             f"(let ka : Nat := (kindOf a); (if (not (ka =? (kindOf b))) then false else (if (ka =? (Js.Constants::kindNumber)) then ({N}numberEqual (bitsOf a) (bitsOf b)) else (if (ka =? (Js.Constants::kindString)) then (Js.Values::stringsEqual a b) else (if (ka =? (Js.Constants::kindBoolean)) then (boolOf a) = (boolOf b) else (if (ka =? (Js.Constants::kindObject)) then ((addrOf a) =? (addrOf b)) else (if (ka =? (Js.Constants::kindSymbol)) then ((symbolNumber a) =? (symbolNumber b)) else true)))))))".replace("(boolOf a) = (boolOf b)", f"({B}sameBool (boolOf a) (boolOf b))")))
# a number, a boolean, the undefined value, a string and an object are compared in place:
# each is of its kind only if the other is of the same constructor (kindOf)
STRICT_KINDS = "(strictEqualsKinds a b)"
D(definition("strictEquals", [("a", V), ("b", V)], "Bool", match("a", V, {
    "int": (["aw", "asg", "x"], match("b", V, {"int": (["bw", "bsg", "y"], f"({N}numberEqual x y)")}, default="false")),
    "boolean": (["p"], match("b", V, {"boolean": (["q"], f"({B}sameBool p q)")}, default="false")),
    "unit": ([], match("b", V, {"unit": ([], "true")}, default="false")),
    "adt": (["na", "da", "fa"], f"(if {is_string('na')} then " + match("b", V, {"adt": (["nb", "db", "fb"], f"(if {is_string('nb')} then (Js.Values::stringsEqual a b) else false)")}, default="false") + f" else {STRICT_KINDS})"),
    "pointer": (["ra", "sa"], match("ra", C + "Root", {
        "heap": (["x"], match("b", V, {"pointer": (["rb", "sb"], match("rb", C + "Root", {"heap": (["y"], "(x =? y)"), "local": (["u", "v"], "false")}))}, default="false")),
        "local": (["u", "v"], STRICT_KINDS)}))}, default=STRICT_KINDS)))
native("js.strictEq", done("(jsBool (strictEquals a b))"))
native("js.strictNe", done("(jsBool (not (strictEquals a b)))"))
D(definition("looseEquals", [("fuel", "Nat"), ("store", Store), ("a", V), ("b", V)], "Prim",
             "(match fuel\n    | Nat.zero => (ctor Prim.failed (ctor %s.stop (ctor %sOutcome.exhausted)))\n    | Nat.succ r => " % (Native, C)
             + lets([("ka", "Nat", "(kindOf a)"), ("kb", "Nat", "(kindOf b)")],
                    "(if (ka =? kb) then (ctor Prim.value (jsBool (strictEquals a b))) else "
                    "(if ((ka <=? (Js.Constants::kindNull)) && (kb <=? (Js.Constants::kindNull))) then (ctor Prim.value (jsBool true)) else "
                    "(if ((ka <=? (Js.Constants::kindNull)) || (kb <=? (Js.Constants::kindNull))) then (ctor Prim.value (jsBool false)) else "
                    "(if ((ka =? (Js.Constants::kindNumber)) && (kb =? (Js.Constants::kindString))) then (ctor Prim.value (jsBool (%snumberEqual (bitsOf a) (primNumber b)))) else "
                    "(if ((ka =? (Js.Constants::kindString)) && (kb =? (Js.Constants::kindNumber))) then (ctor Prim.value (jsBool (%snumberEqual (primNumber a) (bitsOf b)))) else "
                    "(if (ka =? (Js.Constants::kindBoolean)) then (looseEquals r store (jsNumber (primNumber a)) b) else "
                    "(if (kb =? (Js.Constants::kindBoolean)) then (looseEquals r store a (jsNumber (primNumber b))) else "
                    "(if (ka =? (Js.Constants::kindObject)) then (match (toPrimitive store a (Js.Constants::hintDefault))\n        | Prim.failed n => (ctor Prim.failed n)\n        | Prim.value pa => (looseEquals r store pa b)) else "
                    "(if (kb =? (Js.Constants::kindObject)) then (match (toPrimitive store b (Js.Constants::hintDefault))\n        | Prim.failed n => (ctor Prim.failed n)\n        | Prim.value pb => (looseEquals r store a pb)) else (ctor Prim.value (jsBool false)))))))))))" % (N, N))
             + ")", recursive="fuel"))
# looseEquals converts each side at most twice (object to primitive, then
# boolean to number) and then compares: looseEqualityRounds rounds
native("js.looseEq", with_prim("(looseEquals (Js.Constants::looseEqualityRounds) store a b)", "r", done("r")))
native("js.looseNe", with_prim("(looseEquals (Js.Constants::looseEqualityRounds) store a b)", "r", done("(jsBool (not (boolOf r)))")))
for nm, op in (("bitAnd", "bitsAnd"), ("bitOr", "bitsOr"), ("bitXor", "bitsXor")):
    native("js." + nm, with_num("(toNumberBits store a)", "x", with_num("(toNumberBits store b)", "y",
           done(js_number(f"({N}int32Value ({B}{op} (Js.Constants::int32Bits) ({N}toInt32 x) ({N}toInt32 y)))")))))
native("js.shl", with_num("(toNumberBits store a)", "x", with_num("(toNumberBits store b)", "y",
       done(js_number(f"({N}int32Value (prim remainder (prim multiply ({N}toInt32 x) ({B}pow2 (prim remainder ({N}toUint32 y) (Js.Constants::int32Bits) 0 : Nat)) : Nat) (Js.Constants::twoPow32) 0 : Nat))")))))
native("js.shr", with_num("(toNumberBits store a)", "x", with_num("(toNumberBits store b)", "y",
       done(f"(let s : Nat := (prim remainder ({N}toUint32 y) (Js.Constants::int32Bits) 0 : Nat); (let u : Nat := ({N}toInt32 x); (jsNumber ({N}int32Value (if ((Js.Constants::twoPow31) <=? u) then (prim subtract (Js.Constants::maxIndex) (prim quotient (prim subtract (Js.Constants::maxIndex) u : Nat) ({B}pow2 s) 0 : Nat) : Nat) else (prim quotient u ({B}pow2 s) 0 : Nat))))))"))))
native("js.ushr", with_num("(toNumberBits store a)", "x", with_num("(toNumberBits store b)", "y",
       done(js_number(f"({N}uint32Value (prim quotient ({N}toUint32 x) ({B}pow2 (prim remainder ({N}toUint32 y) (Js.Constants::int32Bits) 0 : Nat)) 0 : Nat))")))))
native("js.neg", with_num("(toNumberBits store a)", "x", done(js_number(f"({F}floatNeg (Js.Constants::exponentBits) (Js.Constants::fractionBits) x)"))))
native("js.toNumber", with_num("(toNumberBits store a)", "x", done(js_number("x"))))
native("js.toNumeric", with_num("(toNumberBits store a)", "x", done(js_number("x"))))
native("js.bitNot", with_num("(toNumberBits store a)", "x", done(f"(jsNumber ({N}int32Value (prim subtract (Js.Constants::maxIndex) ({N}toInt32 x) : Nat)))")))
native("js.not", done("(jsBool (not (truthy a)))"))
native("js.void", done(UNDEF))
native("js.truthy", done("(jsBool (truthy a))"))
native("js.isNullish", done("(jsBool ((kindOf a) <=? (Js.Constants::kindNull)))"))
native("js.typeof", done("(jsString (typeofCodes store a))"))

# property access
# a key's text; a number that is an array index (numberIndex) is its decimal
D(definition("keyCodes", [("store", Store), ("k", V)], "Codes",
             "(let kk : Nat := (kindOf k); (if (kk =? (Js.Constants::kindString)) then (ctor Codes.found (Js.Values::stringUnits k)) else (if (kk =? (Js.Constants::kindSymbol)) then (ctor Codes.found (symbolKey k)) else "
             + match("k", V, {"int": (["w", "sg", "x"], match("(numberIndex x)", "Option", {"some": (["i"], f"(ctor Codes.found ({N}decimalCodes i))"), "none": ([], "(toStringCodes store k)")}))}, default="(toStringCodes store k)") + ")))"))
# V8's wording, e.g. Cannot read properties of null (reading 'x')
D(definition("readFailure", [("base", V), ("key", LN), ("verb", LN)], LN,
             f"(join2 {units('Cannot ')} (join2 verb (join2 {units(' properties of ')} (join2 (primString base) (join2 {units(' (')} (join2 verb (join2 {units('ing ' + chr(39))} (join2 key {units(chr(39) + ')')}))))))))"))
# A callee: a callable object's closure (core calls that), any other value as
# it is (the call's js.callTarget then raises, after the arguments, as the
# language has it). js.getMethod and js.globalCallee read a callee so; a
# getter's result is a function object, which goes through js.callTarget.
D(definition("calleeOf", [("store", Store), ("v", V)], V,
             match("v", V, {"pointer": (["root", "steps"], match("root", C + "Root", {"heap": (["addr"], match(f"({E}heapGet store addr)", "Option", {
                 "some": (["cell"], match("cell", V, {"adt": (["nm", "d", "fs"], match("(prim index fs (Js.Constants::objectCallField) : (Option %s))" % V, "Option", {
                     "some": (["target"], match("target", V, {"closure": (["path", "caps"], "target")}, default="v"))}, default="v"))}, default="v"))}, default="v"))}, default="v"))}, default="v")))
# the element of an array or arguments object at index i, when it holds one
# there (no hole): what a get or a write of a number key that is i reaches
# first, found without the key's text
D(definition("elementAt", [("store", Store), ("a", V), ("i", "Nat")], f"(Option {V})",
             match("a", V, {"pointer": (["root", "steps"], match("root", C + "Root", {"heap": (["addr"], match(heap_get("store", "addr"), "Option", {
                 "some": (["cell"], match("cell", V, {"adt": (["nm", "d", "fs"],
                     f"(if {arrayish('(project d magnitude)')} then "
                     + match(f"(elemsGet {at('fs', OBJECT_FIELDS.index('elements'))} i)", "Option", {"none": ([], none(V)), "some": (["v"], match("v", V, {"uninit": ([], none(V))}, default=some(V, "v")))})
                     + f" else {none(V)})")}, default=none(V)))}, default=none(V)))}, default=none(V)))}, default=none(V))))


def read_prop(found):
    """js.getProp's body, the value it finds (not a getter's) given to `found`:
    an element at a number key is read without the key's text, and a string
    key of an object up its chain at once"""
    return match("b", V, {"int": (["bw", "bs", "bx"], match("(numberIndex bx)", "Option", {
        "some": (["i"], match("(elementAt store a i)", "Option", {"some": (["v"], done(found("v"))), "none": ([], let("key", LN, f"({N}decimalCodes i)", read_key(found)))})),
        "none": ([], read_keyed(found))})),
        "adt": (["bn", "bd", "bf"], f"(if (prim equal bn (Js.Values::stringName) : Bool) then "
                + match("a", V, {"pointer": (["root", "steps"], match("root", C + "Root", {"heap": (["addr"], let("key", LN, "(Js.Values::stringUnits b)", got_read(f"(getChain {CHAIN_BOUND} store addr key a)", found)))}, default=read_keyed(found)))}, default=read_keyed(found))
                + f" else {read_keyed(found)})")}, default=read_keyed(found))


def got_read(got, found):
    """what a get answers with what it finds, got: the value given to `found`, undefined, or the getter's call"""
    return match(got, "Got", {
        "value": (["v"], done(found("v"))), "missing": ([], done(UNDEF)),
        "getter": (["g", "recv"], f"(if ((kindOf g) =? (Js.Constants::kindUndefined)) then {done(UNDEF)} else (pushCall call store g recv (nil {V})))")})


def read_key(found):
    """js.getProp's body by the key's text, `key`"""
    return f"(if ((kindOf a) <=? (Js.Constants::kindNull)) then (typeError store (readFailure a key {units('read')})) else {got_read('(getFrom store a key)', found)})"


def read_keyed(found):
    """js.getProp's body by the key's text, found by keyCodes (an index's text is its decimal, numberIndex)"""
    return with_codes("(keyCodes store b)", "key", read_key(found))


native("js.getProp", read_prop(lambda v: v))
native("js.getMethod", read_prop(lambda v: f"(calleeOf store {v})"))
native("js.toPropertyKey", with_codes("(keyCodes store a)", "key", done("(jsString key)")))
# write through an own or inherited setter, or define/replace an own data property
D(definition("ctorName", [("store", Store), ("addr", "Nat")], LN,
             match(f"(lookup {CHAIN_BOUND} store addr {units('constructor')})", "Option", {
                 "none": ([], units("Object")),
                 "some": (["p"], f"(if ((kindOf (project p value)) =? (Js.Constants::kindObject)) then (let n : {LN} := (codesOf (getOwnData store (addrOf (project p value)) {units('name')})); (if ((Js.Values::countCodes n) =? 0) then {units('Object')} else n)) else {units('Object')})")})))
D(definition("objectLabel", [("store", Store), ("addr", "Nat")], LN,
             f"(if ((project (objAt store addr) cls) =? (Js.Constants::classArray)) then {units('[object Array]')} else (join2 {units('#<')} (join2 (ctorName store addr) {units('>')})))"))
def plain_put(own, index):
    """plainPut's body, the own property read by own and the key's array index by index"""
    return (f"(if ((not ((integrity o) =? (Js.Constants::integrityExtensible))) && (match {own}\n      | Option.none => true\n      | Option.some p => false)) then (typeError store (join2 {units('Cannot add property ')} (join2 key {units(', object is not extensible')}))) else "
            f"(if (((project o cls) =? (Js.Constants::classArguments)) && ((Js.Values::codesEq key (lengthKey)) || (match {index}\n      | Option.none => false\n      | Option.some i => ((elemsCount (project o elements)) <=? i)))) then {done('v', '(putObj store addr (withProps o (putProp (project o props) key v)))')} else "
            f"(if (isArrayish o) then (if (Js.Values::codesEq key (lengthKey)) then (let n : Nat := (if ((primNumber v) =? (Js.Constants::signBit)) then 0 else (primNumber v)); (if ((isIntegralBits n) && (n <=? (Js.Constants::maxIndexBits))) then {done('v', '(putObj store addr (withElems o (elemsResize (project o elements) (' + F + 'floatToNat (Js.Constants::exponentBits) (Js.Constants::fractionBits) (Js.Constants::integerBits) n))))')} else (throwError store (rangeErrorProto store) {units('Invalid array length')}))) else "
            + match(index, "Option", {
                "none": ([], done("v", "(putObj store addr (withProps o (putProp (project o props) key v)))")),
                "some": (["i"], done("v", "(putObj store addr (withElems o (elemsSet (project o elements) i v)))"))})
            + f") else {done('v', '(putObj store addr (withProps o (putProp (project o props) key v)))')})))")


D(definition("plainPut", [("store", Store), ("addr", "Nat"), ("o", "Obj"), ("key", LN), ("v", V)], Native, plain_put("(ownProp o key)", "(arrayIndex key)")))
D(definition("plainPutAt", [("store", Store), ("addr", "Nat"), ("o", "Obj"), ("key", LN), ("idx", "(Option Nat)"), ("v", V)], Native, plain_put("(ownPropAt o key idx)", "idx")))


def put_value(find, put):
    """putValue's body, the chain read by find and a data write made by put"""
    return lets([("addr", "Nat", addr_of("a")), ("o", "Obj", "(objAt store addr)")],
                match(find, "Option", {
                    "some": (["p"], f"(if (isAccessor p) then (if ((kindOf (project p setter)) =? (Js.Constants::kindUndefined)) then (typeError store (join2 {units('Cannot set property ')} (join2 key {units(' which has only a getter')}))) else (pushCall call store (project p setter) a (cons v (nil {V})))) else (if (project p writable) then {put} else (typeError store (join2 {units('Cannot assign to read only property ' + chr(39))} (join2 key (join2 {units(chr(39) + ' of object ' + chr(39))} (join2 (objectLabel store addr) {units(chr(39))})))))))"),
                    "none": ([], put)}))


D(definition("putValue", [("call", Call), ("store", Store), ("a", V), ("key", LN), ("v", V)], Native,
             put_value(f"(lookup {CHAIN_BOUND} store addr key)", "(plainPut store addr o key v)")))
D(definition("putValueAt", [("call", Call), ("store", Store), ("a", V), ("key", LN), ("idx", "(Option Nat)"), ("v", V)], Native,
             put_value(f"(lookupAt {CHAIN_BOUND} store addr key idx)", "(plainPutAt store addr o key idx v)")))
SET_KEYED = with_codes("(keyCodes store b)", "key",
                       f"(if ((kindOf a) =? (Js.Constants::kindObject)) then (putValue call store a key c) else (typeError store (readFailure a key {units('set')})))")
# a write to an element an array or arguments object holds (elementAt) that
# is writable (the object not frozen) replaces it, as putValue would, without
# the key's text; any other write of an index key takes the index as found
# (putValueAt), its text its decimal (keyCodes)
SET_INDEXED = lets([("key", LN, f"({N}decimalCodes i)")],
                   f"(if ((kindOf a) =? (Js.Constants::kindObject)) then (putValueAt call store a key {some('Nat', 'i')} c) else (typeError store (readFailure a key {units('set')})))")
native("js.setProp", match("b", V, {"int": (["bw", "bs", "bx"], match("(numberIndex bx)", "Option", {
    "some": (["i"], match("(elementAt store a i)", "Option", {
        "some": (["old"], lets([("addr", "Nat", addr_of("a")), ("o", "Obj", "(objAt store addr)")],
                               f"(if ((integrity o) <? (Js.Constants::integrityFrozen)) then {done('c', '(putObj store addr (withElems o (elemsSet (project o elements) i c)))')} else {SET_INDEXED})")),
        "none": ([], SET_INDEXED)})),
    "none": ([], SET_KEYED)}))}, default=SET_KEYED))
native("js.deleteProp", with_codes("(keyCodes store b)", "key",
       "(if ((kindOf a) =? (Js.Constants::kindObject)) then " + lets([("addr", "Nat", "(addrOf a)"), ("o", "Obj", "(objAt store addr)")],
           f"(if ((match (findProp (project o props) key)\n      | Option.none => false\n      | Option.some p => (not (project p configurable))) || (((Js.Constants::integritySealed) <=? (integrity o)) && ((isArrayish o) && (match (ownProp o key)\n      | Option.none => false\n      | Option.some p => true)))) then (typeError store (join2 {units('Cannot delete property ' + chr(39))} (join2 key (join2 {units(chr(39) + ' of ')} (objectLabel store addr))))) else "
           "(if (isArrayish o) then " + match("(arrayIndex key)", "Option", {
               "none": ([], done("(jsBool true)", "(putObj store addr (withProps o (removeProp (project o props) key)))")),
               "some": (["i"], done("(jsBool true)", f"(putObj store addr (withElems o (if (i <? (elemsCount (project o elements))) then (elemsSet (project o elements) i (ctor {V}.uninit)) else (project o elements))))"))})
           + f" else {done('(jsBool true)', '(putObj store addr (withProps o (removeProp (project o props) key)))')}))") + f" else {done('(jsBool true)')})"))

# globals
D(definition("globalAddr", [("store", Store)], "Nat", addr_of("(global store)")))


def read_global(found):
    """js.getGlobal's body, the value of a data property given to `found`"""
    return lets([("key", LN, "(Js.Values::textUnits (textOf a))"), ("glob", V, "(global store)")], match(f"(getChain {CHAIN_BOUND} store {addr_of('glob')} key glob)", "Got", {
        "missing": ([], f"(throwError store (referenceErrorProto store) (join2 key {units(' is not defined')}))"),
        "getter": (["g", "recv"], f"(pushCall call store g recv (nil {V}))"),
        "value": (["v"], done(found("v")))}))


native("js.getGlobal", read_global(lambda v: v))
native("js.globalCallee", read_global(lambda v: f"(calleeOf store {v})"))
native("js.setGlobal", lets([("key", LN, "(Js.Values::textUnits (textOf a))")], match(f"(lookup {CHAIN_BOUND} store (globalAddr store) key)", "Option", {
    "none": ([], f"(throwError store (referenceErrorProto store) (join2 key {units(' is not defined')}))"),
    "some": (["p"], "(putValue call store (global store) key b)")})))
native("js.typeofGlobal", lets([("key", LN, "(Js.Values::textUnits (textOf a))")], match(f"(lookup {CHAIN_BOUND} store (globalAddr store) key)", "Option", {
    "none": ([], done(f"(jsString {units('undefined')})")),
    "some": (["p"], done("(jsString (typeofCodes store (project p value)))"))})))
NATIVE_ARGS = "(project call args)"

# allocation
D(definition("reverseVals", [("vs", LV), ("acc", LV)], LV,
             match("vs", "List", {"nil": ([], "acc"), "cons": (["h", "t"], "(reverseVals t (cons h acc))")}), recursive="vs"))
D(definition("allocObj", [("store", Store), ("o", "Obj")], Native,
             f"(let al : Alloc := (newObj store o); {done('(jsObject (project al addr))', '(project al store)')})"))
D(definition("makeArrayFrom", [("store", Store), ("es", LV)], Native,
             f"(allocObj store (record Obj {{cls := (Js.Constants::classArray), props := (emptyProps), proto := (arrayProto store), call := {UNDEF}, elements := (elemsOf es)}}))"))
D(definition("propsInOrder", [("fuel", "Nat"), ("vs", LV), ("acc", V)], V,
             "(match fuel\n    | Nat.zero => acc\n    | Nat.succ r => " + match("vs", "List", {"nil": ([], "acc"),
                                   "cons": (["k", "t"], match("t", "List", {"nil": ([], "acc"),
                                                                            "cons": (["v", "rest"], "(propsInOrder r rest (defineProp acc (dataProp (codesOf k) v true)))")}))}) + ")",
             recursive="fuel"))
D(definition("makeObjectFrom", [("store", Store), ("pairs", LV)], Native,
             # later duplicates win, first position kept: fold from the front
             f"(allocObj store (record Obj {{cls := (Js.Constants::classOrdinary), props := (propsInOrder (countVals pairs) pairs (emptyProps)), proto := (objectProto store), call := {UNDEF}, elements := (emptyElems)}}))"))
native("js.makeArray", f"(makeArrayFrom store {NATIVE_ARGS})")
native("js.makeObject", f"(makeObjectFrom store {NATIVE_ARGS})")
# a construct the model refuses (Js.Lower's other): the run stops, naming it
native("js.unsupported", match("a", V, {"text": (["what"], f"(ctor {Native}.stop (ctor {C}Outcome.undefined what))")},
                               default=f"(ctor {Native}.stop (ctor {C}Outcome.undefined \"an unsupported construct\"))"))
native("js.makeArguments", f"(allocObj store (record Obj {{cls := (Js.Constants::classArguments), props := (propsOf (cons (dataProp {LENGTH} (jsNumber ({N}fromNat (countVals (tupleOf a)))) false) (nil JsProp))), proto := (objectProto store), call := {UNDEF}, elements := (elemsOf (tupleOf a))}}))")
native("js.argument", done(f"(nthOr (tupleOf a) (natOf b))"))
# a function object and its prototype object
D(definition("functionObject", [("store", Store), ("clo", V), ("name", LN), ("arity", "Nat"), ("withPrototype", "Bool")], "Alloc",
             lets([("pa", "Alloc", "(newObj store (emptyObj (Js.Constants::classOrdinary) (objectProto store)))"),
                   ("fnAddr", "Nat", "(if withPrototype then ((project pa addr) + 1) else (project pa addr))"),
                   ("s1", Store, f"(if withPrototype then (putObj (project pa store) (project pa addr) (withProps (emptyObj (Js.Constants::classOrdinary) (objectProto store)) (propsOf (cons (dataProp {units('constructor')} (jsObject fnAddr) false) (nil JsProp))))) else store)"),
                   ("props", "(List JsProp)", f"(cons (dataProp {units('length')} {js_number(f'({N}fromNat arity)')} false) (cons (dataProp {units('name')} (jsString name) false) (if withPrototype then (cons (dataProp {units('prototype')} (jsObject (project pa addr)) false) (nil JsProp)) else (nil JsProp))))")],
                  f"(newObj s1 (record Obj {{cls := (Js.Constants::classFunction), props := (propsOf props), proto := (functionProto store), call := clo, elements := (emptyElems)}}))")))
native("js.makeFunction", f"(let al : Alloc := (functionObject store a (Js.Values::textUnits (textOf b)) (natOf c) true); {done('(jsObject (project al addr))', '(project al store)')})")
native("js.callTarget", f"(let target : {V} := (callOf store a); (if (isClosure target) then {done('target')} else (typeError store (join2 (typeofCodes store a) {units(' is not a function')}))))")
native("js.constructThis", f"(if ((isCallable store a) && (not ((project (objAt store (addrOf a)) cls) =? (Js.Constants::classArrow)))) then (match (getFrom store a {units('prototype')})\n      | Got.value p => (allocObj store (emptyObj (Js.Constants::classOrdinary) (if ((kindOf p) =? (Js.Constants::kindObject)) then p else (objectProto store))))\n      | Got.getter g r => (allocObj store (emptyObj (Js.Constants::classOrdinary) (objectProto store)))\n      | Got.missing => (allocObj store (emptyObj (Js.Constants::classOrdinary) (objectProto store)))) else (typeError store {units('is not a constructor')}))")
native("js.constructResult", done("(if ((kindOf a) =? (Js.Constants::kindObject)) then a else b)"))
# for-in: the enumerable string keys of the object and its prototypes
D(definition("indexKeys", [("count", "Nat"), ("i", "Nat")], LV,
             f"(match count\n    | Nat.zero => (nil {V})\n    | Nat.succ r => (cons (jsString ({N}decimalCodes i)) (indexKeys r (i + 1))))", recursive="count"))
D(definition("presentIndexKeys", [("es", LV), ("i", "Nat")], LV,
             match("es", "List", {"nil": ([], f"(nil {V})"),
                                   "cons": (["h", "t"], let("rest", LV, "(presentIndexKeys t (i + 1))", match("h", V, {"uninit": ([], "rest")},
                                                                                                                default=f"(cons (jsString ({N}decimalCodes i)) rest)")))}),
             recursive="es"))
# integer-like keys first, ascending; then the others in insertion order
D(definition("insertIndex", [("n", "Nat"), ("key", LN), ("sorted", LV)], LV,
             match("sorted", "List", {"nil": ([], f"(cons (jsString key) (nil {V}))"),
                                       "cons": (["h", "t"], f"(match (arrayIndex (codesOf h))\n      | Option.none => (cons (jsString key) (cons h t))\n      | Option.some m => (if (n <? m) then (cons (jsString key) (cons h t)) else (cons h (insertIndex n key t))))")}),
             recursive="sorted"))
D(definition("orderKeys", [("ps", "(List JsProp)"), ("ints", LV), ("strs", LV)], LV,
             match("ps", "List", {"nil": ([], f"({E}appendValues ints (reverseVals strs (nil {V})))"),
                                   "cons": (["p", "t"], "(if ((project p enumerable) && (not (isHiddenKey (project p key)))) then (match (arrayIndex (project p key))\n      | Option.none => (orderKeys t ints (cons (jsString (project p key)) strs))\n      | Option.some n => (orderKeys t (insertIndex n (project p key) ints) strs)) else (orderKeys t ints strs))")}),
             recursive="ps"))
D(definition("ownKeys", [("o", "Obj")], LV,
             f"({E}appendValues (if (isArrayish o) then (presentIndexKeys (elemsList (project o elements)) 0) else (nil {V})) (orderKeys (propList (project o props)) (nil {V}) (nil {V})))"))
D(definition("containsKey", [("vs", LV), ("k", V)], "Bool",
             match("vs", "List", {"nil": ([], "false"), "cons": (["h", "t"], "(if (Js.Values::codesEq (codesOf h) (codesOf k)) then true else (containsKey t k))")}), recursive="vs"))
D(definition("addNew", [("acc", LV), ("vs", LV)], LV,
             match("vs", "List", {"nil": ([], "acc"), "cons": (["h", "t"], f"(addNew (if (containsKey acc h) then acc else ({E}appendValues acc (cons h (nil {V})))) t)")}), recursive="vs"))
D(definition("chainKeys", [("fuel", "Nat"), ("store", Store), ("v", V), ("acc", LV)], LV,
             "(match fuel\n    | Nat.zero => acc\n    | Nat.succ r => (if ((kindOf v) =? (Js.Constants::kindObject)) then (let o : Obj := (objAt store (addrOf v)); (chainKeys r store (project o proto) (addNew acc (ownKeys o)))) else acc))",
             recursive="fuel"))
# for-in: the keys are snapshotted into a heap cell (object, remaining keys);
# a key whose property was deleted before it is reached is skipped
D(definition("liveKeys", [("store", Store), ("obj", V), ("ks", LV)], LV,
             match("ks", "List", {"nil": ([], f"(nil {V})"),
                                   "cons": (["h", "t"], f"(if ((kindOf obj) =? (Js.Constants::kindObject)) then (match (lookup {CHAIN_BOUND} store (addrOf obj) (codesOf h))\n      | Option.none => (liveKeys store obj t)\n      | Option.some p => (cons h t)) else (cons h t))")}),
             recursive="ks"))
D(definition("iterCell", [("store", Store), ("it", V)], LV,
             lets([("addr", "Nat", "(addrOf it)")], match(heap_get("store", "addr"), "Option", {
                 "none": ([], f"(nil {V})"),
                 "some": (["cell"], match("cell", V, {"tuple": (["fs"], f"(liveKeys store {at('fs', 0)} (tupleOf {at('fs', 1)}))")}, default=f"(nil {V})"))}))))
D(definition("setIter", [("store", Store), ("it", V), ("ks", LV)], Store,
             lets([("addr", "Nat", "(addrOf it)"), ("obj", V, match(heap_get("store", "addr"), "Option", {
                 "none": ([], UNDEF),
                 "some": (["cell"], match("cell", V, {"tuple": (["fs"], at("fs", 0))}, default=UNDEF))}))],
                  f"({E}heapSet store addr (ctor {V}.tuple (cons obj (cons (ctor {V}.tuple ks) (nil {V})))))")))
native("js.forInKeys", f"(let ks : {LV} := (if ((kindOf a) =? (Js.Constants::kindString)) then (indexKeys (Js.Values::stringLength a) 0) else (chainKeys {CHAIN_BOUND} store a (nil {V}))); "
       f"{done('(jsObject (' + E + 'heapSize store))', '(' + E + 'allocate store (ctor ' + V + '.tuple (cons a (cons (ctor ' + V + '.tuple ks) (nil ' + V + ')))))')})")
native("js.keysHas", lets([("ks", LV, "(iterCell store a)")], f"(match ks\n      | List.nil => {done('(jsBool false)', '(setIter store a ks)')}\n      | List.cons h t => {done('(jsBool true)', '(setIter store a ks)')})"))
native("js.keyAt", lets([("ks", LV, "(iterCell store a)")], f"(match ks\n      | List.nil => {done(UNDEF)}\n      | List.cons h t => {done('h', '(setIter store a t)')})"))

# ------------------------------------------------------------- built-ins --
# Each built-in function object's closure is (js/native, [name]); the body
# js/native calls js.invokeBuiltin with (captures, this, args).

BUILTINS = []  # (name, body) ; body has `call store this args` in scope


# the message of a definition the property it would change refuses
REDEFINE = units("Cannot redefine property: ")


def builtin(name, body):
    BUILTINS.append((name, body))


ARG = lambda i: at("args", i)
builtin("Object", f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then {done(ARG(0))} else (allocObj store (emptyObj (Js.Constants::classOrdinary) (objectProto store))))")
builtin("Object.keys", f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then (makeArrayFrom store (ownKeys (objAt store (addrOf {ARG(0)})))) else (if ((kindOf {ARG(0)}) =? (Js.Constants::kindString)) then (makeArrayFrom store (indexKeys (Js.Values::stringLength {ARG(0)}) 0)) else (if ((kindOf {ARG(0)}) <=? (Js.Constants::kindNull)) then (typeError store {units('Cannot convert undefined or null to object')}) else (makeArrayFrom store (nil {V})))))")
builtin("Object.create", f"(if (((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) || ((kindOf {ARG(0)}) =? (Js.Constants::kindNull))) then (allocObj store (emptyObj (Js.Constants::classOrdinary) {ARG(0)})) else (typeError store {units('Object prototype may only be an Object or null')}))")
builtin("Object.getPrototypeOf", f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then {done('(project (objAt store (addrOf ' + ARG(0) + ')) proto)')} else (typeError store {units('Object.getPrototypeOf called on non-object')}))")
builtin("Object.setPrototypeOf", lets([("k", "Nat", f"(kindOf {ARG(0)})"), ("pk", "Nat", f"(kindOf {ARG(1)})")],
        f"(if (k <=? (Js.Constants::kindNull)) then (typeError store {units('Object.setPrototypeOf called on null or undefined')}) else "
        f"(if (not ((pk =? (Js.Constants::kindObject)) || (pk =? (Js.Constants::kindNull)))) then (typeError store (join2 {units('Object prototype may only be an Object or null: ')} (primString {ARG(1)}))) else "
        f"(if (not (k =? (Js.Constants::kindObject))) then {done(ARG(0))} else (let o : Obj := (objAt store (addrOf {ARG(0)})); "
        f"(if (strictEquals (project o proto) {ARG(1)}) then {done(ARG(0))} else "
        f"(if (not ((integrity o) =? (Js.Constants::integrityExtensible))) then (typeError store (join2 (objectLabel store (addrOf {ARG(0)})) {units(' is not extensible')})) else "
        f"(if (protoChainHas {CHAIN_BOUND} store {ARG(1)} {ARG(0)}) then (typeError store {units('Cyclic __proto__ value')}) else "
        + done(ARG(0), f"(putObj store (addrOf {ARG(0)}) (withProto o {ARG(1)}))") + ")))))))"))
D(definition("protoChainHas", [("fuel", "Nat"), ("store", Store), ("v", V), ("target", V)], "Bool",
             f"(match fuel\n    | Nat.zero => false\n    | Nat.succ r => (if ((kindOf v) =? (Js.Constants::kindObject)) then (let addr : Nat := {addr_of('v')}; (if (addr =? {addr_of('target')}) then true else (protoChainHas r store (project (objAt store addr) proto) target))) else false))",
             recursive="fuel"))
native("js.instanceOf", f"(if (not (isCallable store b)) then (typeError store {units('Right-hand side of ' + chr(39) + 'instanceof' + chr(39) + ' is not callable')}) else (if (not ((kindOf a) =? (Js.Constants::kindObject))) then {done('(jsBool false)')} else (match (getFrom store b {units('prototype')})\n      | Got.value p => {done(f'(jsBool (protoChainHas {CHAIN_BOUND} store (project (objAt store (addrOf a)) proto) p))')}\n      | Got.getter g r => {done('(jsBool false)')}\n      | Got.missing => {done('(jsBool false)')})))")
# a data property no definition may change but to itself (ES5 8.12.9), and
# SameValue (ES5 9.12)
D(definition("fixedProp", [("p", "JsProp")], "Bool", "((not (project p configurable)) && ((not (project p writable)) && (not (isAccessor p))))"))
D(definition("sameValue", [("a", V), ("b", V)], "Bool",
             f"(if (((kindOf a) =? (Js.Constants::kindNumber)) && ((kindOf b) =? (Js.Constants::kindNumber))) then (((bitsOf a) =? (bitsOf b)) || (({N}isNaN (bitsOf a)) && ({N}isNaN (bitsOf b)))) else (strictEquals a b))"))
builtin("Object.defineProperty", "(if (not ((kindOf %s) =? (Js.Constants::kindObject))) then (typeError store %s) else " % (ARG(0), units("Object.defineProperty called on non-object")) + with_codes(f"(keyCodes store {ARG(1)})", "key", lets([
    ("o", "Obj", f"(objAt store (addrOf {ARG(0)}))"),
    ("existing", "(Option JsProp)", "(ownProp o key)"),
    ("en", "Bool", match(f"(descField store {ARG(2)} {units('enumerable')})", "Option", {
        "none": ([], match("existing", "Option", {"none": ([], "false"), "some": (["p"], "(project p enumerable)")})),
        "some": (["p"], "(truthy (project p value))")})),
    ("wr", "Bool", match(f"(descField store {ARG(2)} {units('writable')})", "Option", {
        "none": ([], match("existing", "Option", {"none": ([], "false"), "some": (["p"], "(project p writable)")})),
        "some": (["p"], "(truthy (project p value))")})),
    ("cf", "Bool", match(f"(descField store {ARG(2)} {units('configurable')})", "Option", {
        "none": ([], match("existing", "Option", {"none": ([], "false"), "some": (["p"], "(project p configurable)")})),
        "some": (["p"], "(truthy (project p value))")})),
    ("g", V, f"(descValue store {ARG(2)} {units('get')})"), ("s", V, f"(descValue store {ARG(2)} {units('set')})"),
    ("val", V, match(f"(descField store {ARG(2)} {units('value')})", "Option", {
        "some": (["p"], "(project p value)"),
        "none": ([], match("existing", "Option", {"none": ([], UNDEF), "some": (["p"], "(project p value)")}))}))],
    f"(if ((not ((integrity o) =? (Js.Constants::integrityExtensible))) && (match existing\n      | Option.none => true\n      | Option.some p => false)) then (typeError store (join2 {units('Cannot define property ')} (join2 key {units(', object is not extensible')}))) else "
    # a non-configurable, non-writable data property keeps its value and attributes (ES5 8.12.9)
    f"(if (match existing\n      | Option.none => false\n      | Option.some p => ((fixedProp p) && (cf || (wr || ((not ({B}sameBool en (project p enumerable))) || ((not ((kindOf g) =? (Js.Constants::kindUndefined))) || ((not ((kindOf s) =? (Js.Constants::kindUndefined))) || (not (sameValue val (project p value)))))))))) then (typeError store (join2 {REDEFINE} key)) else "
    f"(if (((isArrayish o) && (isElementKey key)) && (not ((kindOf g) =? (Js.Constants::kindUndefined)))) then (ctor {Native}.stop (ctor {C}Outcome.undefined \"an accessor on an array\")) else (if ((isArrayish o) && (isElementKey key)) then (match (plainPut store (addrOf {ARG(0)}) o key val)\n      | {Native}.done x s2 => {done(ARG(0), 's2')}\n      | {Native}.resume s2 => (ctor {Native}.resume s2)\n      | {Native}.raised x s2 => (ctor {Native}.raised x s2)\n      | {Native}.stop x => (ctor {Native}.stop x)) else {done(ARG(0), '(putObj store (addrOf ' + ARG(0) + ') (withProps o (defineProp (project o props) (record JsProp {key := key, value := val, enumerable := en, getter := g, setter := s, writable := wr, configurable := cf}))))')}))))")) + ")")
def desc_obj(pairs):
    items = []
    for k, v in pairs:
        items += [f"(jsString {units(k)})", v]
    return f"(makeObjectFrom store {lst(V, items)})"


builtin("Object.getOwnPropertyDescriptor", "(if (not ((kindOf %s) =? (Js.Constants::kindObject))) then %s else " % (ARG(0), done(UNDEF)) + with_codes(f"(keyCodes store {ARG(1)})", "key",
    match(f"(ownProp (objAt store (addrOf {ARG(0)})) key)", "Option", {
        "none": ([], done(UNDEF)),
        "some": (["p"], "(if (isAccessor p) then " + desc_obj([("get", "(project p getter)"), ("set", "(project p setter)"), ("enumerable", "(jsBool (project p enumerable))"), ("configurable", "(jsBool (project p configurable))")])
                 + " else " + desc_obj([("value", "(project p value)"), ("writable", "(jsBool (project p writable))"), ("enumerable", "(jsBool (project p enumerable))"), ("configurable", "(jsBool (project p configurable))")]) + ")")})) + ")")
builtin("Object.prototype.hasOwnProperty", with_codes(f"(keyCodes store {ARG(0)})", "key",
        f"(if ((kindOf this) =? (Js.Constants::kindObject)) then (match (ownProp (objAt store {addr_of('this')}) key)\n      | Option.none => {done('(jsBool false)')}\n      | Option.some p => {done('(jsBool true)')}) else {done('(jsBool false)')})"))
native("js.hasIn", f"(if (not ((kindOf b) =? (Js.Constants::kindObject))) then (typeError store {units('Cannot use ' + chr(39) + 'in' + chr(39) + ' operator to search for a key in a non-object')}) else " + with_codes("(keyCodes store a)", "key",
       match(f"(lookup {CHAIN_BOUND} store (addrOf b) key)", "Option", {"none": ([], done("(jsBool false)")), "some": (["p"], done("(jsBool true)"))})) + ")")
# defineProperty: value/get/set/enumerable read from the descriptor (own data properties)
D(definition("descField", [("store", Store), ("d", V), ("name", LN)], "(Option JsProp)",
             f"(if ((kindOf d) =? (Js.Constants::kindObject)) then (findProp (project (objAt store {addr_of('d')}) props) name) else (ctor Option.none [JsProp]))"))
# every own string key, enumerable or not: Object.getOwnPropertyNames
builtin("__ownKeys", f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then (makeArrayFrom store (allOwnKeys (objAt store (addrOf {ARG(0)})))) else (makeArrayFrom store (nil {V})))")
builtin("__integrity", done(f"(jsNumber ({N}fromNat (if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then (integrity (objAt store (addrOf {ARG(0)}))) else (Js.Constants::integrityFrozen))))"))
D(definition("descValue", [("store", Store), ("d", V), ("name", LN)], V,
             match("(descField store d name)", "Option", {"none": ([], UNDEF), "some": (["p"], "(project p value)")})))
D(definition("orderAll", [("ps", "(List JsProp)"), ("ints", LV), ("strs", LV)], LV,
             match("ps", "List", {"nil": ([], f"({E}appendValues ints (reverseVals strs (nil {V})))"),
                                   "cons": (["p", "t"], "(if (not (isHiddenKey (project p key))) then (match (arrayIndex (project p key))\n      | Option.none => (orderAll t ints (cons (jsString (project p key)) strs))\n      | Option.some n => (orderAll t (insertIndex n (project p key) ints) strs)) else (orderAll t ints strs))")}),
             recursive="ps"))
# Object.preventExtensions (1), Object.seal (2), Object.freeze (3)
# an arrow function (front end: TypeScript's ES5 emit wraps each in __arrow):
# the function object, re-classed so that `new` refuses it, without `prototype`
builtin("__arrow", f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then (let o : Obj := (objAt store (addrOf {ARG(0)})); {done(ARG(0), '(putObj store (addrOf ' + ARG(0) + ') (record Obj {cls := (Js.Constants::classArrow), props := (removeProp (project o props) ' + units('prototype') + '), proto := (project o proto), call := (project o call), elements := (project o elements)}))')}) else {done(ARG(0))})")
builtin("__setIntegrity", f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then {done(ARG(0), '(putObj store (addrOf ' + ARG(0) + ') (setIntegrity (objAt store (addrOf ' + ARG(0) + ')) (' + F + 'floatToNat (Js.Constants::exponentBits) (Js.Constants::fractionBits) (Js.Constants::integerBits) (primNumber ' + ARG(1) + '))))')} else {done(ARG(0))})")
D(definition("allOwnKeys", [("o", "Obj")], LV,
             f"({E}appendValues (if (isArrayish o) then (presentIndexKeys (elemsList (project o elements)) 0) else (nil {V})) (if ((project o cls) =? (Js.Constants::classArray)) then (cons (jsString (lengthKey)) (orderAll (propList (project o props)) (nil {V}) (nil {V}))) else (orderAll (propList (project o props)) (nil {V}) (nil {V}))))"))
builtin("__symbolNew", lets([("n", "Nat", "(countVals (symbolTable store))")],
        done("(makeSymbol n " + ARG(0) + ")", f"(setSlot store {SLOT['symbols']} (ctor {V}.tuple ({E}appendValues (symbolTable store) (cons {ARG(0)} (nil {V})))))")))
# a private symbol: a key the program cannot list (the libraries' internal slots)
builtin("__symbolPrivate", lets([("n", "Nat", "(countVals (symbolTable store))")],
        done("(makeSymbol n " + ARG(0) + ")", f"(setSlot store {SLOT['symbols']} (ctor {V}.tuple ({E}appendValues (symbolTable store) (cons (ctor {V}.tuple (cons {ARG(0)} (nil {V}))) (nil {V})))))")))
builtin("__symbolDescription", done(f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindSymbol)) then (symbolDescription {ARG(0)}) else {UNDEF})"))
builtin("__setSymbolPrototype", done(UNDEF, f"(setSlot store {SLOT['symbolProto']} {ARG(0)})"))
D(definition("lockProps", [("ps", "(List JsProp)"), ("level", "Nat")], "(List JsProp)",
             match("ps", "List", {"nil": ([], "(nil JsProp)"),
                                   "cons": (["p", "t"], "(cons (if (isHiddenKey (project p key)) then p else (record JsProp {key := (project p key), value := (project p value), enumerable := (project p enumerable), getter := (project p getter), setter := (project p setter), writable := (if ((level =? (Js.Constants::integrityFrozen)) && (not (isAccessor p))) then false else (project p writable)), configurable := (if ((Js.Constants::integritySealed) <=? level) then false else (project p configurable))})) (lockProps t level))")}),
             recursive="ps"))
# Object.getOwnPropertySymbols
builtin("__ownSymbols", f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then (makeArrayFrom store (symbolKeys store (propList (project (objAt store (addrOf {ARG(0)})) props)))) else (makeArrayFrom store (nil {V})))")
builtin("Object.prototype.toString", done("(jsString (tagText store this))"))
builtin("Object.prototype.valueOf", done("this"))
D(definition("setIntegrity", [("o", "Obj"), ("level", "Nat")], "Obj",
             lets([("l", "Nat", "(if (level <? (integrity o)) then (integrity o) else level)")],
                  "(withProps o (defineProp (propsOf (lockProps (propList (project o props)) l)) (record JsProp {key := (integrityKey), value := (rawNat l), enumerable := false, getter := " + UNDEF + ", setter := " + UNDEF + ", writable := false, configurable := false})))")))
builtin("Function", f"(ctor {Native}.stop (ctor {C}Outcome.undefined \"the Function constructor (code from a string)\"))")
D(definition("symbolTable", [("store", Store)], LV, "(tupleOf (symbols store))"))
builtin("Function.prototype.toString", f"(if (((kindOf this) =? (Js.Constants::kindObject)) && (isFunctionClass (project (objAt store (addrOf this)) cls))) then {done('(jsString (functionText store (addrOf this)))')} else (typeError store {units('Function.prototype.toString requires that this be a Function')}))")
builtin("Function.prototype.call", f"(pushCall call store this {ARG(0)} (match args\n      | List.nil => (nil {V})\n      | List.cons h t => t))")
builtin("Function.prototype.apply", f"(if ((kindOf {ARG(1)}) =? (Js.Constants::kindObject)) then (pushCall call store this {ARG(0)} (elemsList (project (objAt store (addrOf {ARG(1)})) elements))) else (pushCall call store this {ARG(0)} (nil {V})))")
builtin("Array.isArray", done(f"(jsBool (if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then ((project (objAt store (addrOf {ARG(0)})) cls) =? (Js.Constants::classArray)) else false))"))
builtin("Array", f"(if (((countVals args) =? 1) && ((kindOf {ARG(0)}) =? (Js.Constants::kindNumber))) then (let x : Nat := (primNumber {ARG(0)}); (if (({F}floatIsFinite (Js.Constants::exponentBits) (Js.Constants::fractionBits) x) && (((not ({F}floatNegative (Js.Constants::exponentBits) (Js.Constants::fractionBits) x)) || (x =? (Js.Constants::signBit))) && ((({F}floatTrunc (Js.Constants::exponentBits) (Js.Constants::fractionBits) x) =? x) && (x <=? (Js.Constants::maxIndexBits))))) then (makeArrayFrom store ({E}uninits ({F}floatToNat (Js.Constants::exponentBits) (Js.Constants::fractionBits) (Js.Constants::integerBits) x))) else (throwError store (rangeErrorProto store) {units('Invalid array length')}))) else (makeArrayFrom store args))")
ARR = f"(objAt store {addr_of('this')})"
def idx_text(n):
    return f"({N}numberToString ({N}fromNat {n}))"
NOT_EXT = lambda n: f"(typeError store (join2 {units('Cannot add property ')} (join2 {idx_text(n)} {units(', object is not extensible')})))"
NO_DELETE = lambda n: f"(typeError store (join2 {units('Cannot delete property ' + chr(39))} (join2 {idx_text(n)} {units(chr(39) + ' of [object Array]')})))"
READ_ONLY0 = f"(typeError store {units('Cannot assign to read only property ' + chr(39) + '0' + chr(39) + ' of object ' + chr(39) + '[object Array]' + chr(39))})"
builtin("Array.prototype.push", lets([("o", "Obj", ARR), ("es", V, "(elemsPushAll (project o elements) args)")],
        f"(if ((not ((integrity o) =? (Js.Constants::integrityExtensible))) && (not ((countVals args) =? 0))) then {NOT_EXT('(elemsCount (project o elements))')} else "
        + done(js_number(f"({N}fromNat (elemsCount es))"), "(putObj store (addrOf this) (withElems o es))") + ")"))
builtin("Array.prototype.pop", lets([("o", "Obj", ARR), ("n", "Nat", "(elemsCount (project o elements))")],
        f"(if (n =? 0) then {done(UNDEF)} else (if ((Js.Constants::integritySealed) <=? (integrity o)) then {NO_DELETE('(prim subtract n 1 : Nat)')} else {done('(elemAt (project o elements) (prim subtract n 1 : Nat))', '(putObj store (addrOf this) (withElems o (elemsPop (project o elements))))')}))"))
builtin("Array.prototype.shift", lets([("o", "Obj", ARR)], match("(elemsList (project o elements))", "List", {
    "nil": ([], done(UNDEF)), "cons": (["h", "t"], f"(if ((integrity o) =? (Js.Constants::integrityFrozen)) then {READ_ONLY0} else (if ((integrity o) =? (Js.Constants::integritySealed)) then {NO_DELETE('(countVals t)')} else " + done("h", "(putObj store (addrOf this) (withElements o t))") + "))")})))
builtin("Array.prototype.unshift", lets([("o", "Obj", ARR), ("es", LV, f"({E}appendValues args (elemsList (project o elements)))")],
        f"(if ((not ((integrity o) =? (Js.Constants::integrityExtensible))) && (not ((countVals args) =? 0))) then {NOT_EXT('(elemsCount (project o elements))')} else " + done(f"(jsNumber ({N}fromNat (countVals es)))", "(putObj store (addrOf this) (withElements o es))") + ")"))
builtin("Array.prototype.reverse", lets([("o", "Obj", ARR)], f"(if (((integrity o) =? (Js.Constants::integrityFrozen)) && (1 <? (elemsCount (project o elements)))) then {READ_ONLY0} else " + done("this", f"(putObj store (addrOf this) (withElements o (reverseVals (elemsList (project o elements)) (nil {V}))))") + ")"))
builtin("Array.prototype.join", with_codes(f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindUndefined)) then (ctor Codes.found {units(',')}) else (toStringCodes store {ARG(0)}))", "sep",
        match(f"(joinPrims (elemsList (project {ARR} elements)) sep)", "Option", {"some": (["cs"], done("(jsString cs)")),
              "none": ([], f"(callJs store {string('__arrayJoin')} this (cons (jsString sep) (nil {V})))")})))
builtin("Array.prototype.toString", match(f"(joinPrims (elemsList (project {ARR} elements)) {units(',')})", "Option", {"some": (["cs"], done("(jsString cs)")),
        "none": ([], f"(callJs store {string('__arrayJoin')} this (cons (jsString {units(',')}) (nil {V})))")}))
D(definition("symbolKeys", [("store", Store), ("ps", "(List JsProp)")], LV,
             match("ps", "List", {"nil": ([], f"(nil {V})"),
                                   "cons": (["p", "t"], match("(project p key)", "List", {"nil": ([], "(symbolKeys store t)"),
                                       "cons": (["h", "r"], f"(if (({SYMBOL_BASE} <=? h) && (not ((kindOf (nthOr (symbolTable store) (prim subtract h {SYMBOL_BASE} : Nat))) =? (Js.Constants::kindOther)))) then (cons (makeSymbol (prim subtract h {SYMBOL_BASE} : Nat) (nthOr (symbolTable store) (prim subtract h {SYMBOL_BASE} : Nat))) (symbolKeys store t)) else (symbolKeys store t))")}))}),
             recursive="ps"))
builtin("Array.prototype.slice", lets([("es", LV, f"(elemsList (project {ARR} elements))"), ("n", "Nat", "(countVals es)"),
                                       ("lo", "Nat", f"(relIndex {ARG(0)} n 0)"), ("hi", "Nat", f"(relIndex {ARG(1)} n n)")],
        f"(makeArrayFrom store (takeList ({E}skipValues lo es) (prim subtract hi lo : Nat)))"))
builtin("Array.prototype.concat", f"(makeArrayFrom store ({E}appendValues (elemsList (project {ARR} elements)) (concatArgs store args)))")
# relative index: ToIntegerOrInfinity clamped into [0, len]
D(definition("relIndex", [("v", V), ("len", "Nat"), ("dflt", "Nat")], "Nat",
             f"(if ((kindOf v) =? (Js.Constants::kindUndefined)) then dflt else (let x : Nat := (primNumber v); (if ({N}isNaN x) then 0 else (let m : Nat := ({F}floatToNat (Js.Constants::exponentBits) (Js.Constants::fractionBits) (Js.Constants::integerBits) ({F}floatTrunc (Js.Constants::exponentBits) (Js.Constants::fractionBits) ({F}floatAbs (Js.Constants::exponentBits) (Js.Constants::fractionBits) x))); (if (({F}floatNegative (Js.Constants::exponentBits) (Js.Constants::fractionBits) x) && (not (m =? 0))) then (prim subtract len m : Nat) else (if (len <? m) then len else m))))))"))
D(definition("concatArgs", [("store", Store), ("args", LV)], LV,
             match("args", "List", {"nil": ([], f"(nil {V})"),
                                     "cons": (["h", "t"], f"({E}appendValues (if ((kindOf h) =? (Js.Constants::kindObject)) then (if ((project (objAt store (addrOf h)) cls) =? (Js.Constants::classArray)) then (elemsList (project (objAt store (addrOf h)) elements)) else (cons h (nil {V}))) else (cons h (nil {V}))) (concatArgs store t))")}),
             recursive="args"))
MINUS_ONE = "(Js.Constants::minusOneBits)"
builtin("Array.prototype.indexOf", match(f"(indexOfValue (elemsList (project {ARR} elements)) {ARG(0)} 0)", "Option", {
    "none": ([], done(f"(jsNumber {MINUS_ONE})")), "some": (["i"], done(f"(jsNumber ({N}fromNat i))"))}))
STR = "(codesOf this)"
builtin("String", f"(if ((countVals args) =? 0) then {done('(jsString (nil Nat))')} else (if ((kindOf {ARG(0)}) =? (Js.Constants::kindSymbol)) then {done('(jsString (symbolText ' + ARG(0) + '))')} else " + with_codes(f"(toStringCodes store {ARG(0)})", "cs", done("(jsString cs)")) + "))")
builtin("Number", f"(if ((countVals args) =? 0) then {done('(jsNumber 0)')} else " + with_num(f"(toNumberBits store {ARG(0)})", "x", done(js_number("x"))) + ")")
builtin("Boolean", done(f"(jsBool (truthy {ARG(0)}))"))
builtin("String.prototype.charCodeAt", match(f"(Js.Values::stringUnit this (relIndex {ARG(0)} (Js.Constants::twoPow32) 0))", "Option", {
    "none": ([], done(f"(jsNumber {NAN})")), "some": (["u"], done(f"(jsNumber ({N}fromNat u))"))}))
builtin("String.prototype.charAt", match(f"(Js.Values::stringUnit this (relIndex {ARG(0)} (Js.Constants::twoPow32) 0))", "Option", {
    "none": ([], done("(jsString (nil Nat))")), "some": (["u"], done("(jsString (cons u (nil Nat)))"))}))
D(definition("indexOfValue", [("vs", LV), ("v", V), ("i", "Nat")], "(Option Nat)",
             match("vs", "List", {"nil": ([], none("Nat")), "cons": (["h", "t"], f"(if (strictEquals h v) then {some('Nat', 'i')} else (indexOfValue t v (i + 1)))")}), recursive="vs"))
builtin("String.prototype.lastIndexOf", with_codes(f"(toStringCodes store {ARG(0)})", "pat", match(f"(lastIndexIn {STR} pat 0 (if ((kindOf {ARG(1)}) =? (Js.Constants::kindUndefined)) then (Js.Constants::twoPow32) else (if ({N}isNaN (primNumber {ARG(1)})) then (Js.Constants::twoPow32) else (clampIndex {ARG(1)} (Js.Constants::twoPow32) 0))) {none('Nat')})", "Option", {
    "none": ([], done(f"(jsNumber {MINUS_ONE})")), "some": (["i"], done(f"(jsNumber ({N}fromNat i))"))})))
builtin("String.prototype.indexOf", with_codes(f"(toStringCodes store {ARG(0)})", "pat", match(f"(let from : Nat := (clampIndex {ARG(1)} (Js.Values::countCodes {STR}) 0); (indexFrom (dropCodes {STR} from) pat from))", "Option", {
    "none": ([], done(f"(jsNumber {MINUS_ONE})")), "some": (["i"], done(f"(jsNumber ({N}fromNat i))"))})))
builtin("String.prototype.slice", lets([("s", V, "(stringOrEmpty this)"), ("n", "Nat", "(Js.Values::stringLength s)"), ("lo", "Nat", f"(relIndex {ARG(0)} n 0)"), ("hi", "Nat", f"(relIndex {ARG(1)} n n)")],
        done("(Js.Values::stringSlice s lo hi)")))
D(definition("lastIndexIn", [("a", LN), ("p", LN), ("i", "Nat"), ("limit", "Nat"), ("best", "(Option Nat)")], "(Option Nat)",
             match("a", "List", {"nil": ([], f"(if ((i <=? limit) && (startsWith (nil Nat) p)) then {some('Nat', 'i')} else best)"),
                                  "cons": (["h", "t"], f"(lastIndexIn t p (i + 1) limit (if ((i <=? limit) && (startsWith (cons h t) p)) then {some('Nat', 'i')} else best))")}),
             recursive="a"))
builtin("String.prototype.substring", lets([("s", V, "(stringOrEmpty this)"), ("n", "Nat", "(Js.Values::stringLength s)"), ("x", "Nat", f"(clampIndex {ARG(0)} n 0)"), ("y", "Nat", f"(clampIndex {ARG(1)} n n)"),
                                            ("lo", "Nat", "(if (x <? y) then x else y)"), ("hi", "Nat", "(if (x <? y) then y else x)")],
        done("(Js.Values::stringSlice s lo hi)")))
D(definition("clampIndex", [("v", V), ("len", "Nat"), ("dflt", "Nat")], "Nat",
             f"(if ((kindOf v) =? (Js.Constants::kindUndefined)) then dflt else (let x : Nat := (primNumber v); (if (({N}isNaN x) || ({F}floatNegative (Js.Constants::exponentBits) (Js.Constants::fractionBits) x)) then 0 else (let m : Nat := ({F}floatToNat (Js.Constants::exponentBits) (Js.Constants::fractionBits) (Js.Constants::integerBits) ({F}floatTrunc (Js.Constants::exponentBits) (Js.Constants::fractionBits) x)); (if (len <? m) then len else m)))))"))
builtin("String.prototype.concat", with_codes(f"(concatStrings store args {STR})", "cs", done("(jsString cs)")))
builtin("String.prototype.toString", done("this"))
builtin("String.prototype.valueOf", done("this"))
D(definition("concatStrings", [("store", Store), ("args", LV), ("acc", LN)], "Codes",
             match("args", "List", {"nil": ([], "(ctor Codes.found acc)"),
                                     "cons": (["h", "t"], "(match (toStringCodes store h)\n      | Codes.failed n => (ctor Codes.failed n)\n      | Codes.found cs => (concatStrings store t (join2 acc cs)))")}),
             recursive="args"))
D(definition("mapCase", [("cs", LN), ("upper", "Bool")], LN,
             match("cs", "List", {"nil": ([], "(nil Nat)"),
                                   "cons": (["h", "t"], "(cons (if upper then (if (((Js.Constants::codeLowerA) <=? h) && (h <=? (Js.Constants::codeLowerZ))) then (prim subtract h (Js.Constants::caseOffset) : Nat) else h) else (if (((Js.Constants::codeUpperA) <=? h) && (h <=? (Js.Constants::codeUpperZ))) then (h + (Js.Constants::caseOffset)) else h)) (mapCase t upper))")}),
             recursive="cs"))
for nm, up in (("toUpperCase", "true"), ("toLowerCase", "false")):
    builtin("String.prototype." + nm, f"(if (allAscii {STR}) then {done('(jsString (mapCase ' + STR + ' ' + up + '))')} else (ctor {Native}.stop (ctor {C}Outcome.undefined \"case mapping beyond ASCII\")))")
# code units whose case mapping is the identity or ASCII's: ASCII, and the
# supplementary planes reached through high surrogates D83C-D83F (symbols
# and emoji, which have no case)
D(definition("allAscii", [("cs", LN)], "Bool", match("cs", "List", {"nil": ([], "true"), "cons": (["h", "t"], "(if ((h <? (Js.Constants::asciiLimit)) || ((((Js.Constants::caselessHighFirst) <=? h) && (h <=? (Js.Constants::caselessHighLast))) || (((Js.Constants::lowSurrogate) <=? h) && (h <=? (Js.Constants::lowSurrogateLast))))) then (allAscii t) else false)")}), recursive="cs"))
D(definition("splitCodes", [("fuel", "Nat"), ("cs", LN), ("sep", LN)], LV,
             "(match fuel\n    | Nat.zero => (cons (jsString cs) (nil %s))\n    | Nat.succ r => (match (indexFrom cs sep 0)\n      | Option.none => (cons (jsString cs) (nil %s))\n      | Option.some i => (cons (jsString (takeCodes cs i)) (splitCodes r (dropCodes cs (i + (Js.Values::countCodes sep))) sep))))" % (V, V),
             recursive="fuel"))
LIMIT = f"(if ((kindOf {ARG(1)}) =? (Js.Constants::kindUndefined)) then (Js.Constants::maxIndex) else ({N}toUint32 (primNumber {ARG(1)})))"
builtin("String.prototype.split", f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindUndefined)) then (makeArrayFrom store (takeList (cons this (nil {V})) {LIMIT})) else " + with_codes(f"(toStringCodes store {ARG(0)})", "sep",
        f"(if ((Js.Values::countCodes sep) =? 0) then (makeArrayFrom store (takeList (eachUnit {STR}) {LIMIT})) else (makeArrayFrom store (takeList (splitCodes (Js.Values::countCodes {STR}) {STR} sep) {LIMIT})))") + ")")
D(definition("eachUnit", [("cs", LN)], LV, match("cs", "List", {"nil": ([], f"(nil {V})"), "cons": (["h", "t"], "(cons (jsString (cons h (nil Nat))) (eachUnit t))")}), recursive="cs"))
builtin("String.fromCharCode", done("(jsString (fromCodes store args))"))
builtin("Number.prototype.toString", f"(if (((kindOf {ARG(0)}) =? (Js.Constants::kindUndefined)) || ((primNumber {ARG(0)}) =? (Js.Constants::tenBits))) then {done('(jsString (' + N + 'numberToString (bitsOf this)))')} else (ctor {Native}.stop (ctor {C}Outcome.undefined \"Number.prototype.toString with a radix\")))")
builtin("Number.prototype.valueOf", done("this"))
builtin("Boolean.prototype.toString", done("(jsString (primString this))"))
builtin("isNaN", with_num(f"(toNumberBits store {ARG(0)})", "x", done(f"(jsBool ({N}isNaN x))")))
builtin("isFinite", with_num(f"(toNumberBits store {ARG(0)})", "x", done(f"(jsBool ({N}isFinite x))")))
D(definition("fromCodes", [("store", Store), ("args", LV)], LN,
             match("args", "List", {"nil": ([], "(nil Nat)"), "cons": (["h", "t"], f"(cons (prim remainder ({N}toUint32 (primNumber h)) (Js.Constants::unitModulus) 0 : Nat) (fromCodes store t))")}), recursive="args"))
builtin("__declareGlobal", done(UNDEF, f"(declareGlobal store (codesOf {ARG(0)}) {UNDEF} false)"))
# a function declaration's global is bound unless the global object holds the
# name non-configurable and not both writable and enumerable (ES2015
# CanDeclareGlobalFunction), such as a realm internal; __declareInternal
# binds a realm internal (the prelude's, frontend/front.mjs options.internal)
# where the global object holds no such name
builtin("__declareFunction", f"(if (redeclarable store (codesOf {ARG(0)})) then {done(UNDEF, f'(declareGlobal store (codesOf {ARG(0)}) {ARG(1)} true)')} else (typeError store (join2 {REDEFINE} (codesOf {ARG(0)}))))")
builtin("__declareInternal", f"(if (absentGlobal store (codesOf {ARG(0)})) then {done(UNDEF, f'(declareInternal store (codesOf {ARG(0)}) {ARG(1)})')} else (typeError store (join2 {REDEFINE} (codesOf {ARG(0)}))))")
builtin("__bitsHi", done(f"(jsNumber ({N}fromNat (prim quotient (primNumber {ARG(0)}) (Js.Constants::twoPow32) 0 : Nat)))"))
builtin("__bitsLo", done(f"(jsNumber ({N}fromNat (prim remainder (primNumber {ARG(0)}) (Js.Constants::twoPow32) 0 : Nat)))"))
builtin("__fromBits", done(f"(jsNumber ((prim multiply ({N}toUint32 (primNumber {ARG(0)})) (Js.Constants::twoPow32) : Nat) + ({N}toUint32 (primNumber {ARG(1)}))))"))
# exact decimal conversion, for the prelude's toFixed, toExponential and toPrecision (prelude/lib/number.js): the
# floor of a finite non-zero number's decimal logarithm, and the decimal digits of round-half-up(|x| * 10^s), for an
# integer s, on the model's naturals (Js.Number::floorLog10, scaledDigits)
builtin("__decimalExponent", done(f"(jsNumber ({N}floorLog10 (primNumber {ARG(0)})))"))
builtin("__decimalDigits", lets([("s", "Nat", f"(primNumber {ARG(1)})"),
                                 ("k", "Nat", f"({F}floatToNat (Js.Constants::exponentBits) (Js.Constants::fractionBits) (Js.Constants::integerBits) ({F}floatAbs (Js.Constants::exponentBits) (Js.Constants::fractionBits) s))"),
                                 ("down", "Bool", f"({F}floatNegative (Js.Constants::exponentBits) (Js.Constants::fractionBits) s)")],
        done(f"(jsString ({N}scaledDigits (primNumber {ARG(0)}) (if down then 0 else k) (if down then k else 0)))")))
# a safe integer's digits in a radix from 2 to 36, for the prelude's toString(radix) (prelude/lib/number.js): its
# glyphs, 0-9 then a-z, as V8's DoubleToRadixCString writes an integer below 2^53, on the model's naturals; one
# digit for each bit at most
D(definition("digitGlyph", [("d", "Nat")], "Nat",
             "(if (d <? (Js.Constants::decimalBase)) then ((Js.Constants::codeZero) + d) else ((Js.Constants::codeLowerA) + (prim subtract d (Js.Constants::decimalBase) : Nat)))"))
D(definition("radixGlyphs", [("fuel", "Nat"), ("n", "Nat"), ("radix", "Nat"), ("acc", LN)], LN,
             f"(match fuel\n    | Nat.zero => acc\n    | Nat.succ r => (let digit : {LN} := (cons (digitGlyph (prim remainder n radix 0 : Nat)) acc); (if (n <? radix) then digit else (radixGlyphs r (prim quotient n radix 0 : Nat) radix digit))))",
             recursive="fuel"))
NAT_OF = lambda bits: f"({F}floatToNat (Js.Constants::exponentBits) (Js.Constants::fractionBits) (Js.Constants::integerBits) {bits})"
builtin("__radixDigits", lets([("n", "Nat", NAT_OF(f"(primNumber {ARG(0)})"))], done(f"(jsString (radixGlyphs (({N}bitLength n) + 1) n {NAT_OF(f'(primNumber {ARG(1)})')} (nil Nat)))")))
# Number.prototype.toString(radix) of a finite number, as V8's DoubleToRadixCString writes it, for the prelude
# (prelude/lib/number.js): its binary64 operations are core's Float ones, and each comparison is of two non-negative
# numbers, whose bit patterns order as they do. The fraction's digits are found while the fraction is at least delta,
# half the gap to the next binary64 scaled by each digit; a fraction past the half (and past delta's reach to one)
# rounds the digits up, a carry past the point going to the integer part (radixCarry: none). An integer from 2^53 on
# is divided by the radix while its quotient is, each a zero digit, then written digit by digit. delta grows by the
# radix, at least twice, each digit from at least MIN_VALUE, two to the integralExponent - 1 below one, so no
# fraction takes more digits than integralExponent; no integer below 2^integerBits takes more quotients.
FLOAT = lambda op, *xs: f"({F}{op} (Js.Constants::exponentBits) (Js.Constants::fractionBits) {' '.join(xs)})"
D(definition("radixGlyphsOf", [("ds", LN), ("acc", LN)], LN,
             match("ds", "List", {"nil": ([], "acc"), "cons": (["h", "t"], "(radixGlyphsOf t (cons (digitGlyph h) acc))")}), recursive="ds"))
D(definition("radixPoint", [("ds", LN)], LN, "(cons (Js.Constants::codeDot) (radixGlyphsOf ds (nil Nat)))"))
D(definition("radixCarry", [("ds", LN), ("radix", "Nat")], f"(Option {LN})",
             match("ds", "List", {"nil": ([], none(LN)),
                                  "cons": (["h", "t"], f"(if ((h + 1) <? radix) then {some(LN, '(radixPoint (cons (h + 1) t))')} else (radixCarry t radix))")}),
             recursive="ds"))
D(definition("radixFraction", [("fuel", "Nat"), ("fraction", "Nat"), ("delta", "Nat"), ("rb", "Nat"), ("radix", "Nat"), ("ds", LN)], f"(Option {LN})",
             "(match fuel\n    | Nat.zero => %s\n    | Nat.succ r => %s)" % (some(LN, "(radixPoint ds)"), lets([
                 ("scaled", "Nat", FLOAT("floatMul", "fraction", "rb")), ("reach", "Nat", FLOAT("floatMul", "delta", "rb")),
                 ("digit", "Nat", NAT_OF("scaled")), ("rest", "Nat", FLOAT("floatSub", "scaled", f"({N}fromNat digit)")),
                 ("written", LN, "(cons digit ds)")],
                 f"(if ((((Js.Constants::halfBits) <? rest) || ((rest =? (Js.Constants::halfBits)) && ((prim remainder digit (Js.Constants::binaryBase) 0 : Nat) =? 1))) && ((Js.Constants::oneBits) <? {FLOAT('floatAdd', 'rest', 'reach')})) then (radixCarry written radix) "
                 f"else (if (reach <=? rest) then (radixFraction r rest reach rb radix written) else {some(LN, '(radixPoint written)')}))")),
             recursive="fuel"))
D(definition("radixZeros", [("fuel", "Nat"), ("integer", "Nat"), ("rb", "Nat"), ("zeros", "Nat")], "(Nat * Nat)",
             "(match fuel\n    | Nat.zero => (integer, zeros)\n    | Nat.succ r => %s)" % lets([("q", "Nat", FLOAT("floatDiv", "integer", "rb"))],
                 "(if ((Js.Constants::twoPow53Bits) <=? q) then (radixZeros r q rb (zeros + 1)) else (integer, zeros))"),
             recursive="fuel"))
D(definition("radixInteger", [("fuel", "Nat"), ("integer", "Nat"), ("rb", "Nat"), ("acc", LN)], LN,
             "(match fuel\n    | Nat.zero => acc\n    | Nat.succ r => %s)" % lets([
                 ("rem", "Nat", FLOAT("floatRem", "integer", "rb")), ("written", LN, f"(cons (digitGlyph {NAT_OF('rem')}) acc)"),
                 ("next", "Nat", FLOAT("floatDiv", FLOAT("floatSub", "integer", "rem"), "rb"))],
                 "(if (0 <? next) then (radixInteger r next rb written) else written)"),
             recursive="fuel"))
builtin("__radixString", lets([
    ("v", "Nat", f"(primNumber {ARG(0)})"), ("rb", "Nat", f"(primNumber {ARG(1)})"), ("radix", "Nat", NAT_OF("rb")),
    ("mag", "Nat", f"({N}magnitude v)"), ("whole", "Nat", FLOAT("floatFloor", "mag")), ("fraction", "Nat", FLOAT("floatSub", "mag", "whole")),
    ("half", "Nat", FLOAT("floatMul", "(Js.Constants::halfBits)", FLOAT("floatSub", "(mag + 1)", "mag"))),
    ("delta", "Nat", "(if (half <? (Js.Constants::minValueBits)) then (Js.Constants::minValueBits) else half)"),
    ("frac", f"(Option {LN})", f"(if (delta <=? fraction) then (radixFraction (Js.Constants::integralExponent) fraction delta rb radix (nil Nat)) else {some(LN, '(nil Nat)')})"),
    ("integer", "Nat", match("frac", "Option", {"none": ([], FLOAT("floatAdd", "whole", "(Js.Constants::oneBits)")), "some": (["f"], "whole")})),
    ("digits", LN, f"(if (integer <? (Js.Constants::twoPow53Bits)) then (let n : Nat := {NAT_OF('integer')}; (radixGlyphs (({N}bitLength n) + 1) n radix (nil Nat))) else "
                   f"(let z : (Nat * Nat) := (radixZeros (Js.Constants::integerBits) integer rb 0); (radixInteger (Js.Constants::integerBits) (first z) rb ({N}zeroCodes (second z)))))"),
    ("body", LN, "(join2 digits (match frac\n      | Option.none => (nil Nat)\n      | Option.some f => f))")],
    done(f"(jsString (if (((Js.Constants::signBit) <=? v) && (0 <? mag)) then (cons (Js.Constants::codeMinus) body) else body))")))
# V8's DateStringTokenizer, for the prelude's date parser (prelude/lib/date.js __date_tokens): a date string's tokens
# as objects { tag, length, value }, in order, the last the end's. The units read are the string's, then a code 0,
# which ends the input as V8's does. A numeral keeps its first maxDigits digits; a word is told by its first prefix
# units, each with ASCII's case bit set (zero past its end), the key of the short table's keywords, or of the long
# table's when the word is longer; a keyword is [tag, value]. The tags and the two lengths are the prelude's,
# passed with the string (DateLex); a token whose value is none has -1.
D(structure("DateLex", [("short", V), ("long", V), ("prefix", "Nat"), ("digits", "Nat"), ("number", V), ("symbol", V),
                        ("space", V), ("unknown", V), ("end", V), ("invalid", V)]))
D(structure("DateToken", [("tag", V), ("length", "Nat"), ("value", V)]))
D(structure("DateScan", [("value", "Nat"), ("length", "Nat"), ("rest", LN)]))
D(structure("DateWord", [("key", LN), ("length", "Nat"), ("rest", LN)]))
DT = "(List DateToken)"
D(definition("isDigitCode", [("c", "Nat")], "Bool", "(((Js.Constants::codeZero) <=? c) && (c <=? (Js.Constants::codeNine)))"))
D(definition("isDateSymbol", [("c", "Nat")], "Bool",
             "((c =? (Js.Constants::codeColon)) || ((c =? (Js.Constants::codeMinus)) || ((c =? (Js.Constants::codePlus)) || ((c =? (Js.Constants::codeDot)) || (c =? (Js.Constants::codeRightParen))))))"))
# from "A" up, and no ECMA-262 WhiteSpace but the line terminators LS and PS (ASCII's white space is below "A")
D(definition("isWordUnit", [("c", "Nat")], "Bool",
             f"(((Js.Constants::codeUpperA) <=? c) && ((c <? (Js.Constants::asciiLimit)) || ((not ({N}isSpaceCode c)) || ((c =? (Js.Constants::codeLineSeparator)) || (c =? (Js.Constants::codeParagraphSeparator))))))"))
D(definition("dateDigits", [("cs", LN), ("n", "Nat"), ("digits", "Nat"), ("length", "Nat"), ("most", "Nat")], "DateScan",
             match("cs", "List", {"nil": ([], "(record DateScan {value := n, length := length, rest := (nil Nat)})"),
                                  "cons": (["h", "t"], "(if (isDigitCode h) then (dateDigits t (if (digits <? most) then ((prim multiply n (Js.Constants::decimalBase) : Nat) + (prim subtract h (Js.Constants::codeZero) : Nat)) else n) (digits + 1) (length + 1) most) "
                                                       "else (record DateScan {value := n, length := length, rest := (cons h t)}))")}), recursive="cs"))
D(definition("dateZeros", [("cs", LN), ("length", "Nat"), ("most", "Nat")], "DateScan",
             match("cs", "List", {"nil": ([], "(dateDigits (nil Nat) 0 0 length most)"),
                                  "cons": (["h", "t"], "(if (h =? (Js.Constants::codeZero)) then (dateZeros t (length + 1) most) else (dateDigits (cons h t) 0 0 length most))")}), recursive="cs"))
D(definition("zeroUnits", [("n", "Nat")], LN, "(match n\n    | Nat.zero => (nil Nat)\n    | Nat.succ r => (cons 0 (zeroUnits r)))", recursive="n"))
D(definition("reverseCodes", [("cs", LN), ("acc", LN)], LN,
             match("cs", "List", {"nil": ([], "acc"), "cons": (["h", "t"], "(reverseCodes t (cons h acc))")}), recursive="cs"))
D(definition("dateWord", [("cs", LN), ("slots", "Nat"), ("key", LN), ("length", "Nat")], "DateWord",
             match("cs", "List", {"nil": ([], "(record DateWord {key := (reverseCodes key (zeroUnits slots)), length := length, rest := (nil Nat)})"),
                                  "cons": (["h", "t"], "(if (isWordUnit h) then (if (slots =? 0) then (dateWord t 0 key (length + 1)) else (dateWord t (prim subtract slots 1 : Nat) (cons (UorXCore.Bits::bitsOr (Js.Constants::int32Bits) h (Js.Constants::caseOffset)) key) (length + 1))) "
                                                       "else (record DateWord {key := (reverseCodes key (zeroUnits slots)), length := length, rest := (cons h t)}))")}), recursive="cs"))
# a parenthesized comment, its "(" read: units up to its balancing ")" or the end
D(definition("dateComment", [("cs", LN), ("balance", "Nat")], LN,
             match("cs", "List", {"nil": ([], "(nil Nat)"),
                 "cons": (["h", "t"], "(if ((balance =? 0) || (h =? 0)) then (cons h t) else (dateComment t (if (h =? (Js.Constants::codeRightParen)) then (prim subtract balance 1 : Nat) else (if (h =? (Js.Constants::codeLeftParen)) then (balance + 1) else balance))))")}),
             recursive="cs"))
NONE_VALUE = "(jsNumber (Js.Constants::minusOneBits))"
D(definition("dateKeyword", [("store", Store), ("lx", "DateLex"), ("w", "DateWord")], "DateToken",
             lets([("table", V, f"(if ((project w length) <=? (project lx prefix)) then (project lx short) else (project lx long))")],
                  match("(findProp (project (objAt store (addrOf table)) props) (project w key))", "Option", {
                      "none": ([], "(record DateToken {tag := (project lx invalid), length := (project w length), value := (jsNumber 0)})"),
                      "some": (["p"], "(let kw : %s := (project (objAt store (addrOf (project p value))) elements); (record DateToken {tag := (elemAt kw 0), length := (project w length), value := (elemAt kw 1)}))" % V)}))))
D(definition("dateTokens", [("fuel", "Nat"), ("store", Store), ("lx", "DateLex"), ("cs", LN)], DT,
             f"(match fuel\n    | Nat.zero => (nil DateToken)\n    | Nat.succ r => " + match("cs", "List", {
                 "nil": ([], f"(cons (record DateToken {{tag := (project lx end), length := 0, value := {NONE_VALUE}}}) (nil DateToken))"),
                 "cons": (["h", "t"],
                     f"(if (h =? 0) then (cons (record DateToken {{tag := (project lx end), length := 0, value := {NONE_VALUE}}}) (nil DateToken)) else "
                     "(if (isDigitCode h) then (let d : DateScan := (dateZeros (cons h t) 0 (project lx digits)); (cons (record DateToken {tag := (project lx number), length := (project d length), value := (jsNumber (%sfromNat (project d value)))}) (dateTokens r store lx (project d rest)))) else " % N
                     + f"(if (isDateSymbol h) then (cons (record DateToken {{tag := (project lx symbol), length := 1, value := (jsNumber ({N}fromNat h))}}) (dateTokens r store lx t)) else "
                     "(if (isWordUnit h) then (let w : DateWord := (dateWord (cons h t) (project lx prefix) (nil Nat) 0); (cons (dateKeyword store lx w) (dateTokens r store lx (project w rest)))) else "
                     f"(if ({N}isSpaceCode h) then (cons (record DateToken {{tag := (project lx space), length := 1, value := {NONE_VALUE}}}) (dateTokens r store lx t)) else "
                     f"(cons (record DateToken {{tag := (project lx unknown), length := 1, value := {NONE_VALUE}}}) (dateTokens r store lx (if (h =? (Js.Constants::codeLeftParen)) then (dateComment t 1) else t))))))))")}) + ")",
             recursive="fuel"))
D(structure("Made", [("values", LV), ("store", Store)]))
D(definition("dateTokenObjects", [("store", Store), ("ts", DT)], "Made",
             match("ts", "List", {"nil": ([], f"(record Made {{values := (nil {V}), store := store}})"),
                 "cons": (["t", "rest"], lets([
                     ("o", "Obj", f"(withProps (emptyObj (Js.Constants::classOrdinary) (objectProto store)) (propsOf (cons (dataProp {units('tag')} (project t tag) true) (cons (dataProp {units('length')} (jsNumber ({N}fromNat (project t length))) true) (cons (dataProp {units('value')} (project t value) true) (nil JsProp))))))"),
                     ("a", "Alloc", "(newObj store o)"),
                     ("m", "Made", "(dateTokenObjects (project a store) rest)")],
                     "(record Made {values := (cons (jsObject (project a addr)) (project m values)), store := (project m store)})"))}), recursive="ts"))
builtin("__dateTokens", lets([
    ("cs", LN, f"(join2 (codesOf {ARG(0)}) (cons 0 (nil Nat)))"),
    ("lx", "DateLex", "(record DateLex {short := %s, long := %s, prefix := %s, digits := %s, number := %s, symbol := %s, space := %s, unknown := %s, end := %s, invalid := %s})"
     % (ARG(1), ARG(2), NAT_OF(f"(primNumber {ARG(3)})"), NAT_OF(f"(primNumber {ARG(4)})"), ARG(5), ARG(6), ARG(7), ARG(8), ARG(9), ARG(10))),
    ("m", "Made", "(dateTokenObjects store (dateTokens (Js.Values::countCodes cs) store lx cs))")],
    "(makeArrayFrom (project m store) (project m values))"))
# the order of a stable sort of an array of strings by their code units, as the indices of its elements, for the
# prelude's default Array.prototype.sort (prelude/runtime.js), which sorts its elements' strings: a merge sort, the
# halves' merge taking the second's first only when it is less, so ties keep their order; a level of halving for
# each bit of the count at most
KL = "(List Keyed)"
D(structure("Keyed", [("key", V), ("index", "Nat")]))
D(definition("keyedOf", [("vs", LV), ("i", "Nat")], KL,
             match("vs", "List", {"nil": ([], "(nil Keyed)"), "cons": (["h", "t"], "(cons (record Keyed {key := h, index := i}) (keyedOf t (i + 1)))")}), recursive="vs"))
D(definition("takeKeyed", [("xs", KL), ("n", "Nat")], KL,
             match("xs", "List", {"nil": ([], "(nil Keyed)"), "cons": (["h", "t"], "(if (n =? 0) then (nil Keyed) else (cons h (takeKeyed t (prim subtract n 1 : Nat))))")}), recursive="xs"))
D(definition("dropKeyed", [("xs", KL), ("n", "Nat")], KL,
             match("xs", "List", {"nil": ([], "(nil Keyed)"), "cons": (["h", "t"], "(if (n =? 0) then (cons h t) else (dropKeyed t (prim subtract n 1 : Nat)))")}), recursive="xs"))
D(definition("mergeKeyed", [("fuel", "Nat"), ("xs", KL), ("ys", KL)], KL,
             "(match fuel\n    | Nat.zero => xs\n    | Nat.succ r => " + match("xs", "List", {"nil": ([], "ys"), "cons": (["x", "xt"], match("ys", "List", {"nil": ([], "xs"),
                 "cons": (["y", "yt"], "(if (Js.Values::stringLess (project y key) (project x key)) then (cons y (mergeKeyed r xs yt)) else (cons x (mergeKeyed r xt ys)))")}))}) + ")",
             recursive="fuel"))
D(definition("sortKeyed", [("fuel", "Nat"), ("n", "Nat"), ("xs", KL)], KL,
             "(match fuel\n    | Nat.zero => xs\n    | Nat.succ r => (if (n <? 2) then xs else (let h : Nat := (prim quotient n 2 0 : Nat); "
             "(mergeKeyed (n + 1) (sortKeyed r h (takeKeyed xs h)) (sortKeyed r (prim subtract n h : Nat) (dropKeyed xs h))))))",
             recursive="fuel"))
D(definition("keyedIndices", [("xs", KL)], LV,
             match("xs", "List", {"nil": ([], f"(nil {V})"), "cons": (["h", "t"], f"(cons (jsNumber ({N}fromNat (project h index))) (keyedIndices t))")}), recursive="xs"))
builtin("__sortedOrder", f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then (let es : {LV} := (elemsList (project (objAt store (addrOf {ARG(0)})) elements)); "
        f"(let n : Nat := (countVals es); (makeArrayFrom store (keyedIndices (sortKeyed (({N}bitLength n) + 1) n (keyedOf es 0)))))) else (makeArrayFrom store (nil {V})))")
# the last index of a sorted array of numbers whose element is at most x, or -1: a binary search over the indices lo
# to hi - 1, for the prelude's Unicode tables (prelude/lib/unicode.js); one halving for each bit of the count at most
D(definition("atMost", [("a", "Nat"), ("x", "Nat")], "Bool",
             match(f"({N}numberLess x a)", "Option", {"none": ([], "false"), "some": (["below"], "(not below)")})))
D(definition("lastAtMost", [("fuel", "Nat"), ("es", V), ("lo", "Nat"), ("hi", "Nat"), ("x", "Nat"), ("found", V)], V,
             "(match fuel\n    | Nat.zero => found\n    | Nat.succ r => (if (hi <=? lo) then found else (let mid : Nat := (prim quotient (lo + hi) 2 0 : Nat); "
             f"(if (atMost (primNumber (elemAt es mid)) x) then (lastAtMost r es (mid + 1) hi x {js_number(f'({N}fromNat mid)')}) else (lastAtMost r es lo mid x found)))))",
             recursive="fuel"))
builtin("__lastAtMost", done(f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindObject)) then "
                             f"(let es : {V} := (project (objAt store (addrOf {ARG(0)})) elements); (let n : Nat := (elemsCount es); "
                             f"(lastAtMost (({N}bitLength n) + 1) es 0 n (primNumber {ARG(1)}) (jsNumber (Js.Constants::minusOneBits))))) "
                             "else (jsNumber (Js.Constants::minusOneBits)))"))
# a string's code units as an array of numbers, for the prelude's scanners (prelude/lib/date.js), which read them
# by index rather than by a charCodeAt call each
D(definition("unitNumbers", [("cs", LN)], LV,
             match("cs", "List", {"nil": ([], f"(nil {V})"), "cons": (["h", "t"], f"(cons {js_number(f'({N}fromNat h)')} (unitNumbers t))")}), recursive="cs"))
builtin("__codeUnits", f"(makeArrayFrom store (unitNumbers (codesOf {ARG(0)})))")
# whether a code unit is ECMA-262 WhiteSpace or LineTerminator (Js.Number::isSpaceCode), for the prelude's trimming
# and parsing; a number that is not a code unit is not
builtin("__isSpace", lets([("bits", "Nat", f"(primNumber {ARG(0)})"), ("k", "Nat", NAT_OF("bits"))], done(f"(jsBool ((({N}fromNat k) =? bits) && ({N}isSpaceCode k)))")))
# a host operation (clock, randomness, environment): __host is a function
# object over the body js/host (Js.Lower), whose Callee.host call stops the
# run with Outcome.effect "js" for Verdant to answer; it has no native body
BUILTINS.append(("__host", None))
builtin("__numberBits", done(f"(jsString ({N}decimalCodes (bitsOf {ARG(0)})))"))
for nm, op in (("floor", "floatFloor"), ("ceil", "floatCeil"), ("trunc", "floatTrunc"), ("abs", "floatAbs"), ("sqrt", "floatSqrt")):
    builtin("Math." + nm, with_num(f"(toNumberBits store {ARG(0)})", "x", done(js_number(f"({F}{op} (Js.Constants::exponentBits) (Js.Constants::fractionBits) x)"))))
# binary64 words, for the prelude's bit-exact libraries
# global declaration instantiation (the front end's program prologue)
D(definition("declareGlobal", [("store", Store), ("key", LN), ("v", V), ("replace", "Bool")], Store,
             lets([("g", "Obj", "(objAt store (globalAddr store))")],
                  match("(findProp (project g props) key)", "Option", {
                      "none": ([], f"(putObj store (globalAddr store) (withProps g (defineProp (project g props) (record JsProp {{key := key, value := v, enumerable := true, getter := {UNDEF}, setter := {UNDEF}, writable := true, configurable := false}}))))"),
                      "some": (["p"], f"(if replace then (putObj store (globalAddr store) (withProps g (defineProp (project g props) (record JsProp {{key := key, value := v, enumerable := true, getter := {UNDEF}, setter := {UNDEF}, writable := true, configurable := (project p configurable)}})))) else store)")}))))
D(definition("redeclarable", [("store", Store), ("key", LN)], "Bool",
             match("(findProp (project (objAt store (globalAddr store)) props) key)", "Option", {
                 "none": ([], "true"), "some": (["p"], "((project p configurable) || ((project p writable) && (project p enumerable)))")})))
D(definition("absentGlobal", [("store", Store), ("key", LN)], "Bool",
             match("(findProp (project (objAt store (globalAddr store)) props) key)", "Option", {"none": ([], "true"), "some": (["p"], "false")})))
D(definition("declareInternal", [("store", Store), ("key", LN), ("v", V)], Store,
             lets([("g", "Obj", "(objAt store (globalAddr store))")],
                  f"(putObj store (globalAddr store) (withProps g (defineProp (project g props) (record JsProp {{key := key, value := v, enumerable := false, getter := {UNDEF}, setter := {UNDEF}, writable := false, configurable := false}}))))")))
builtin("Math.max", with_prim("(extremum store args (Js.Constants::negativeInfinityBits) true)", "r", done("r")))
builtin("Math.min", with_prim("(extremum store args (Js.Constants::infinityBits) false)", "r", done("r")))
builtin("Math.pow", f"(nExp call store {ARG(0)} {ARG(1)} {UNDEF})")
for err in ("Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError"):
    slotname = err[0].lower() + err[1:] + "Proto"
    builtin(err, f"(if ((kindOf {ARG(0)}) =? (Js.Constants::kindUndefined)) then (let al : Alloc := (makeBareError store ({slotname} store)); {done('(jsObject (project al addr))', '(project al store)')}) else " + with_codes(f"(toStringCodes store {ARG(0)})", "msg",
            f"(let al : Alloc := (makeError store ({slotname} store) msg); {done('(jsObject (project al addr))', '(project al store)')})") + ")")
builtin("Error.prototype.toString", f"(if ((kindOf this) =? (Js.Constants::kindObject)) then {done('(jsString (errorText store this))')} else (typeError store {units('Error.prototype.toString requires that this be an Object')}))")

# dispatch: the closure's one capture names the built-in
BODY_DEFS = []
# Math.max/min: every argument converted in order (user valueOf included)
D(definition("extremum", [("store", Store), ("args", LV), ("acc", "Nat"), ("max", "Bool")], "Prim",
             match("args", "List", {"nil": ([], "(ctor Prim.value (jsNumber acc))"),
                                     "cons": (["h", "t"], f"(match (toNumberBits store h)\n      | Prim.failed n => (ctor Prim.failed n)\n      | Prim.value xv => (let x : Nat := (bitsOf xv); (if (({N}isNaN x) || ({N}isNaN acc)) then (extremum store t {NAN} max) else (extremum store t (if max then (if ({N}numberEqual x acc) then (if ({N}isNegativeZero x) then acc else x) else (match ({N}numberLess acc x)\n        | Option.none => acc\n        | Option.some lt => (if lt then x else acc))) else (if ({N}numberEqual x acc) then (if ({N}isNegativeZero x) then x else acc) else (match ({N}numberLess x acc)\n        | Option.none => acc\n        | Option.some lt => (if lt then x else acc)))) max))))")}),
             recursive="args"))


def by_name(kind, rows, subject="name"):
    """Dispatch on a name: kind is an inductive with a constructor for each
    row's definition (and `unlinked`); kind's names and constructors are two
    lists in one order, and the constructor at the name's place (nativeOpOf or
    builtinOf, the guest's `pick` jet) is matched, so a dispatch costs a pick
    and one match however many names there are. Returns the dispatch on the
    name subject (by default the variable name), given each row's call
    (call_of its definition) and the fallback."""
    fn = kind[:1].lower() + kind[1:]
    D(inductive(kind, [(d, []) for _, d in rows] + [("unlinked", [])]))
    D(definition(f"{fn}Names", [], "(List String)", lst("String", [string(nm) for nm, _ in rows])))
    D(definition(f"{fn}Items", [], f"(List {kind})", lst(kind, [f"(ctor {kind}.{d})" for _, d in rows])))
    D(definition(f"{fn}Of", [("name", "String"), ("names", "(List String)"), ("items", f"(List {kind})")], kind,
                 match("names", "List", {"nil": ([], f"(ctor {kind}.unlinked)"),
                                         "cons": (["n", "ns"], match("items", "List", {"nil": ([], f"(ctor {kind}.unlinked)"),
                                             "cons": (["it", "rest"], f"(if (prim equal name n : Bool) then it else ({fn}Of name ns rest))")}))}), recursive="names"))
    return lambda call_of, fallback: match(f"({fn}Of {subject} ({fn}Names) ({fn}Items))", kind, {**{d: ([], call_of(d)) for _, d in rows}, "unlinked": ([], fallback)})


for name, body in BUILTINS:
    if body is None:
        continue
    dn = "b" + "".join(ch for ch in name.title() if ch.isalnum())
    D(definition(dn, [("call", Call), ("store", Store), ("this", V), ("args", LV)], Native, body))
    BODY_DEFS.append((name, dn))
D(definition("invokeBuiltin", [("call", Call), ("store", Store), ("name", "String"), ("this", V), ("args", LV)], Native,
             by_name("Builtin", BODY_DEFS)(lambda dn: f"({dn} call store this args)",
                     f"(ctor {Native}.stop (ctor {C}Outcome.undefined (Js.Syntax::textAppend \"built-in \" name)))")))

# ----------------------------------------------------------------- realm --
# Allocation order: the intrinsic objects of SLOTS order (global last among
# them is not required: addresses are recorded in state), then one function
# object per built-in, installed as a non-enumerable property.
ORDINARY, ARRAY = "(Js.Constants::classOrdinary)", "(Js.Constants::classArray)"
INTRINSICS = [  # (slot, cls, proto slot or None, own data props [(key, jsvalue expr)])
    ("objectProto", ORDINARY, None, []),
    ("functionProto", ORDINARY, "objectProto", []),
    ("arrayProto", ARRAY, "objectProto", []),
    ("errorProto", ORDINARY, "objectProto", [("name", f"(jsString {units('Error')})"), ("message", "(jsString (nil Nat))")]),
    ("typeErrorProto", ORDINARY, "errorProto", [("name", f"(jsString {units('TypeError')})"), ("message", "(jsString (nil Nat))")]),
    ("rangeErrorProto", ORDINARY, "errorProto", [("name", f"(jsString {units('RangeError')})"), ("message", "(jsString (nil Nat))")]),
    ("referenceErrorProto", ORDINARY, "errorProto", [("name", f"(jsString {units('ReferenceError')})"), ("message", "(jsString (nil Nat))")]),
    ("syntaxErrorProto", ORDINARY, "errorProto", [("name", f"(jsString {units('SyntaxError')})"), ("message", "(jsString (nil Nat))")]),
    ("stringProto", ORDINARY, "objectProto", []),
    ("numberProto", ORDINARY, "objectProto", []),
    ("booleanProto", ORDINARY, "objectProto", []),
    ("global", ORDINARY, "objectProto", [("NaN", f"(jsNumber {NAN})"), ("Infinity", "(jsNumber (Js.Constants::infinityBits))"), ("undefined", UNDEF)]),
]
ORDER = [s for s, *_ in INTRINSICS]
ADDR = {s: i for i, s in enumerate(ORDER)}
# a Math object is one more ordinary object
MATH = len(ORDER)

# where each built-in goes: (holder, key); holder is a slot name, "Math", or a constructor's name
INSTALL = []
CTOR_PROTO = {"Object": "objectProto", "Function": "functionProto", "Array": "arrayProto", "String": "stringProto",
              "Number": "numberProto", "Boolean": "booleanProto", "Error": "errorProto", "TypeError": "typeErrorProto",
              "RangeError": "rangeErrorProto", "ReferenceError": "referenceErrorProto", "SyntaxError": "syntaxErrorProto"}
for name, _ in BUILTINS:
    parts = name.split(".")
    if len(parts) == 1:
        INSTALL.append(("global", name, name))
    elif parts[0] == "Math":
        INSTALL.append(("Math", parts[1], name))
    elif parts[1] == "prototype":
        INSTALL.append((CTOR_PROTO[parts[0]], parts[2], name))
    else:
        INSTALL.append(("ctor:" + parts[0], parts[1], name))
# Function.prototype.call/apply need the Function.prototype slot
INSTALL = [(("functionProto" if h is None else h), k, n) for h, k, n in INSTALL]

# Generate the realm as straight-line code over a store: allocate intrinsics,
# then each built-in function, then install properties.
realm = []
s = "s0"
realm.append(("s0", Store, "store"))
heap0 = f"({E}heapSize s0)"
realm.append(("h0", "Nat", heap0))
for i, (slot_, cls, proto, props) in enumerate(INTRINSICS):
    pv = "(jsNull)" if proto is None else f"(jsObject (h0 + {ADDR[proto]}))"
    plist = "(nil JsProp)"
    for k, v in reversed(props):
        plist = f"(cons (dataProp {units(k)} {v} false) {plist})"
    nxt = f"s{len(realm)}"
    realm.append((nxt, Store, f"(project (newObj {s} (withProps (emptyObj {cls} {pv}) (propsOf {plist}))) store)"))
    s = nxt
nxt = f"s{len(realm)}"
realm.append((nxt, Store, f"(project (newObj {s} (emptyObj (Js.Constants::classOrdinary) (jsObject (h0 + {ADDR['objectProto']})))) store)"))
s = nxt
# state now, so functionObject sees functionProto
state = lst(V, [UNDEF if n == "conversion" else f"(ctor {V}.tuple (nil {V}))" if n == "symbols" else "(jsNull)" if n == "symbolProto" else f"(jsObject (h0 + {MATH if n == 'mathObject' else ADDR[n]}))" for n in SLOTS])
nxt = f"s{len(realm)}"
realm.append((nxt, Store, f"({E}withState {s} {state})"))
s = nxt
fn_addr = {}
for idx, (name, _) in enumerate(BUILTINS):
    arity = 1
    is_ctor = name in CTOR_PROTO
    nxt = f"s{len(realm)}"
    # constructors get their prototype installed below, so no fresh prototype object
    clo = f"(ctor {V}.closure \"js/host\" (nil {V}))" if name == "__host" else f"(ctor {V}.closure \"js/native\" (cons (ctor {V}.text {string(name)}) (nil {V})))"
    realm.append((nxt, Store, f"(project (functionObject {s} {clo} {units(name.split('.')[-1])} {arity} false) store)"))
    fn_addr[name] = f"(h1 + {idx})"   # without a prototype, functionObject allocates only the function
    s = nxt
# install: put a property on the holder
# h1: the first address after the intrinsics and Math


def holder_addr(h):
    if h == "Math":
        return f"(h0 + {MATH})"
    if h.startswith("ctor:"):
        return fn_addr[h[5:]]
    return f"(h0 + {ADDR[h]})"


installs = []
for h, k, name in INSTALL:
    installs.append((holder_addr(h), k, f"(jsObject {fn_addr[name]})"))
for ctor_name, proto in CTOR_PROTO.items():
    if ctor_name not in fn_addr:
        continue
    if proto:
        installs.append((fn_addr[ctor_name], "prototype", f"(jsObject (h0 + {ADDR[proto]}))"))
        installs.append((f"(h0 + {ADDR[proto]})", "constructor", f"(jsObject {fn_addr[ctor_name]})"))
installs.append((f"(h0 + {ADDR['global']})", "Math", f"(jsObject (h0 + {MATH}))"))
installs.append((f"(h0 + {ADDR['global']})", "globalThis", f"(jsObject (h0 + {ADDR['global']}))"))
for holder, k, v in installs:
    nxt = f"s{len(realm)}"
    realm.append((nxt, Store, f"(installProp {s} {holder} {units(k)} {v})"))
    s = nxt
native("js.invokeBuiltin", "(invokeBuiltin call store (textOf (nthOr (tupleOf a) 0)) b (tupleOf c))")
D(definition("installProp", [("store", Store), ("addr", "Nat"), ("key", LN), ("v", V)], Store,
             "(let o : Obj := (objAt store addr); (putObj store addr (withProps o (defineProp (project o props) (dataProp key v false)))))"))
# the realm as one straight-line definition; h1 is the first address after
# the intrinsics and Math
NATIVES.append(("js.realm", "nRealm"))
D(definition("nRealm", [("call", Call), ("store", Store), ("a", V), ("b", V), ("c", V)], Native,
             lets(realm[:2] + [("h1", "Nat", f"(h0 + {len(ORDER) + 1})")] + realm[2:],
                  done(f"(jsObject (h0 + {ADDR['global']}))", realm[-1][0]))))

# ------------------------------------------------------------- the table --
# ------------------------------------------- natives that call into JS --
# js.memo: the return of a conversion frame (see userPrim); core calls it by
# name alone, as that frame's onReturn
MEMO = "js.memo"
native(MEMO, lets([("ctx", LV, match("(project store frames)", "List", {"nil": ([], f"(nil {V})"), "cons": (["f", "t"], "(project (project f activation) context)")})),
                        ("entry", V, f"(ctor {V}.tuple (cons (nthOr ctx 0) (cons (nthOr ctx 1) (cons (rawNat (addrOf (nthOr ctx 2))) (cons (nthOr ctx 3) (cons a (nil {V})))))))")],
                       done("a", f"(withConversion store (cons (nthOr ctx 0) (cons (nthOr ctx 1) (nil {V}))) (cons entry (cacheEntries store)))")))
# the closure a global names, if it names a function
D(definition("globalClosure", [("store", Store), ("fname", "String")], f"(Option {V})",
             match(f"(lookup {CHAIN_BOUND} store (globalAddr store) (Js.Values::textUnits fname))", "Option", {
                 "none": ([], none(V)),
                 "some": (["p"], f"(if ((kindOf (project p value)) =? (Js.Constants::kindObject)) then " + match("(project (objAt store (addrOf (project p value))) call)", V, {
                     "closure": (["path", "caps"], some(V, f"(ctor {V}.closure path caps)"))}, default=none(V)) + f" else {none(V)})")})))
D(definition("enterJs", [("call", Call), ("store", Store), ("fname", "String"), ("this", V), ("args", LV), ("target", "(Option Nat)"), ("onReturn", "(Option String)"), ("ctx", LV)], Native,
             match("(globalClosure store fname)", "Option", {
                 "none": ([], f"(ctor {Native}.stop (ctor {C}Outcome.undefined (Js.Syntax::textAppend \"the prelude function \" fname)))"),
                 "some": (["clo"], match("clo", V, {"closure": (["path", "caps"], match(f"({E}findBody (project (project call program) bodies) path)", "Option", {
                     "none": ([], f"(ctor {Native}.stop ({E}loadBody path (project call store)))"),
                     "some": (["body"], f"(ctor {Native}.resume ({E}pushFrame store ({E}enterFrame body (frameArgs caps this args) (project call destination) target (project call unwind) onReturn ctx (project call site))))")}))}, default=f"(ctor {Native}.stop (ctor {C}Outcome.undefined (Js.Syntax::textAppend \"the prelude function \" fname)))"))})))
HINTS = lst(V, [f"(jsString {units(h)})" for h in HINT_NAMES])
# a native's answer, the conversion protocol's requests carried out: the call's
# frame depth and block (of store0, the store it was called with) are read only
# when the native asks for a conversion
D(definition("afterRaised", [("call", Call), ("store0", Store), ("p", V), ("s", Store)], Native,
             match("p", V, {"adt": (["tag", "sg", "fs"],
                     f"(if (prim equal tag \"convert\" : Bool) then (let d : Nat := (frameDepth store0); (let b : Nat := (topBlock store0); (enterJs call s \"__toPrimitive\" {UNDEF} (cons (nthOr fs 0) (cons (nthOr {HINTS} (natOf (nthOr fs 1))) (nil {V}))) (ctor Option.some [Nat] b) (ctor Option.some [String] {string(MEMO)}) (cons (rawNat d) (cons (rawNat b) (cons (nthOr fs 0) (cons (nthOr fs 1) (nil {V})))))))) else "
                     f"(if (prim equal tag \"callJs\" : Bool) then (enterJs call s (textOf (nthOr fs 0)) (nthOr fs 1) (tupleOf (nthOr fs 2)) (project call target) (ctor Option.none [String]) (nil {V})) else (ctor {Native}.raised p s)))")},
                     default=f"(ctor {Native}.raised p s)")))
native_on = by_name("NativeOp", NATIVES, "(project call name)")


def native_with(a, b, c):
    """the native call's native run on s1 with first arguments a, b, c"""
    return native_on(lambda dn: f"({dn} call s1 {a} {b} {c})", f"(ctor {Native}.stop (ctor {C}Outcome.unlinked (project call name)))")


# the conversion protocol's bookkeeping before a native runs, when a retry is
# marked or the cache holds entries: the retry of the marked call clears the
# mark, any other call drops the cache entries of its depth and deeper
D(definition("retryOrDrop", [("store0", Store)], Store, lets([
    ("mk", LV, "(retryMarkOf store0)"), ("d", "Nat", "(frameDepth store0)"), ("b", "Nat", "(topBlock store0)"),
    ("retry", "Bool", f"(((countVals mk) =? 2) && (((natOf {at('mk', 0)}) =? d) && ((natOf {at('mk', 1)}) =? b)))")],
    f"(if retry then (withConversion store0 (nil {V}) (cacheEntries store0)) else (dropCache store0 d))")))
# step: the answer to every native call (a first-order function the driver
# applies; each native runs through the conversion protocol). The native runs
# on the store with the protocol's bookkeeping done (s1): none when the
# conversion slot is idle, as it is on most calls. Its call keeps the
# store it was called with, which a stop hands back to run the call again.
# The conversion slot is the state's first (SLOTS), read off its head.
# A native's first three arguments, undefined past the call's, are read in
# one walk, and its answer goes through afterRaised only when it raised.
assert SLOT["conversion"] == 0
D(definition("step", [("call", Call)], Native, lets([
    ("store0", Store, "(project call store)"),
    ("s1", Store, match("(project store0 state)", "List", {
        "nil": ([], "store0"), "cons": (["slot", "slots"], match("slot", V, {"unit": ([], "store0")}, default="(retryOrDrop store0)"))})),
    ("r", Native, match("(project call args)", "List", {"nil": ([], native_with(UNDEF, UNDEF, UNDEF)), "cons": (["a", "r1"],
        match("r1", "List", {"nil": ([], native_with("a", UNDEF, UNDEF)), "cons": (["b", "r2"],
            match("r2", "List", {"nil": ([], native_with("a", "b", UNDEF)), "cons": (["c", "r3"], native_with("a", "b", "c"))}))}))}))],
    match("r", Native, {"raised": (["p", "s"], "(afterRaised call store0 p s)")}, default="r"))))

# The globals of the realm a script starts in, for Js.Lower's stable calls.
# realmGlobal: the own data properties of the global object, its intrinsic
# values, the built-ins and objects installed there and the globals the
# prelude declares (frontend/prelude.mjs preludeGlobals); a script that reads
# by name only these and its own never reaches the global object's
# prototypes by a name, where an accessor would receive the global object.
# realmWritten: the globals the prelude assigns. realmNeeds: the other
# globals the prelude reads by name, which such a script must declare.
PRELUDE_GLOBALS = json.loads(subprocess.run(["node", str(ROOT / "frontend/prelude.mjs"), "--globals"],
                                            check=True, capture_output=True, text=True).stdout)
GLOBAL_NAMES = ([k for s_, _, _, props in INTRINSICS if s_ == "global" for k, _ in props]
                + [k for h, k, _ in installs if h == holder_addr("global")] + PRELUDE_GLOBALS["declared"])
for nm, names in (("realmGlobal", GLOBAL_NAMES), ("realmWritten", PRELUDE_GLOBALS["written"])):
    D(definition(nm, [("name", "String")], "Bool", let("key", "Bytes", "(UorXCore.Bits::bytes name)", name_in("key", names))))
D(definition("realmNeeds", [], "(List String)", lst("String", [string(n) for n in PRELUDE_GLOBALS["named"] if n not in GLOBAL_NAMES])))

for d in decls:
    depth = 0
    instr = False
    prev = ""
    for ch in d:
        if ch == '"' and prev != "\\":
            instr = not instr
        elif not instr:
            depth += ch == "("
            depth -= ch == ")"
        prev = ch
    if depth != 0:
        print("unbalanced", depth, d[:80].replace("\n", " "))
out = ROOT / "src/Js/Runtime.lex.tex"
out.write_text(module("Js.Runtime", ["Js.Constants", "UorXCore.Syntax", "UorXCore.Bits", "UorXCore.Float", "UorXCore.Eval", "Js.Number", "Js.Syntax", "Js.Values"], decls))
print("wrote", out, sum(len(d) for d in decls), "bytes,", len(NATIVES), "natives,", len(BUILTINS), "built-ins")
