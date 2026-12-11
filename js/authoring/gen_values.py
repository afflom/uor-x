"""Generate src/Js/Values.lex.tex: the indexed representations shared by
Js.Lower and Js.Runtime.

    python3 authoring/gen_values.py

A JS string is Value.adt "string" with its length (in UTF-16 code units) as
the discriminant and one field, a Braun tree of its units (Value.int unitBits):
length is O(1) and a unit is found in O(log n). Arrays keep their elements
in the same kind of tree (Js.Runtime: elements).
"""
import pathlib
from lex import *  # noqa

generating("Js.Values")

ROOT = pathlib.Path(__file__).resolve().parent.parent
C = CORE
E = "UorXCore.Eval::"
V = C + "Value"
LV = f"(List {V})"
LN = "(List Nat)"
decls = []
D = decls.append

D(definition("field", [("vs", LV), ("i", "Nat")], V,
             match(f"({E}nthValue vs i)", "Option", {"none": ([], f"(ctor {V}.unit)"), "some": (["v"], "v")})))
# A Braun tree of values: unit, or a tuple [value, odd, even]. Index 0 is the
# root; an odd index i is (i - 1) / 2 in the odd subtree, an even one i / 2 - 1
# in the even subtree. get, set, push and pop walk one path: O(log n).
D(definition("btNode", [("v", V), ("odd", V), ("even", V)], V, f"(ctor {V}.tuple (cons v (cons odd (cons even (nil {V})))))"))
D(definition("btGet", [("fuel", "Nat"), ("t", V), ("i", "Nat")], f"(Option {V})",
             "(match fuel\n    | Nat.zero => (ctor Option.none [%s])\n    | Nat.succ r => " % V
             + match("t", V, {"tuple": (["fs"], f"(if (i =? 0) then ({E}nthValue fs 0) else (if ((prim remainder i 2 0 : Nat) =? 1) then (btGet r (field fs 1) (prim quotient i 2 0 : Nat)) else (btGet r (field fs 2) (prim subtract (prim quotient i 2 0 : Nat) 1 : Nat))))")}, default=none(V))
             + ")", recursive="fuel"))
D(definition("btSet", [("fuel", "Nat"), ("t", V), ("i", "Nat"), ("v", V)], V,
             "(match fuel\n    | Nat.zero => t\n    | Nat.succ r => "
             + match("t", V, {"tuple": (["fs"], "(if (i =? 0) then (btNode v (field fs 1) (field fs 2)) else (if ((prim remainder i 2 0 : Nat) =? 1) then (btNode (field fs 0) (btSet r (field fs 1) (prim quotient i 2 0 : Nat) v) (field fs 2)) else (btNode (field fs 0) (field fs 1) (btSet r (field fs 2) (prim subtract (prim quotient i 2 0 : Nat) 1 : Nat) v))))")},
                     default=f"(if (i =? 0) then (btNode v (ctor {V}.unit) (ctor {V}.unit)) else t)")
             + ")", recursive="fuel"))
# remove index i, the last one (a leaf in a Braun tree)
D(definition("btDropLast", [("fuel", "Nat"), ("t", V), ("i", "Nat")], V,
             "(match fuel\n    | Nat.zero => t\n    | Nat.succ r => "
             + match("t", V, {"tuple": (["fs"], f"(if (i =? 0) then (ctor {V}.unit) else (if ((prim remainder i 2 0 : Nat) =? 1) then (btNode (field fs 0) (btDropLast r (field fs 1) (prim quotient i 2 0 : Nat)) (field fs 2)) else (btNode (field fs 0) (field fs 1) (btDropLast r (field fs 2) (prim subtract (prim quotient i 2 0 : Nat) 1 : Nat)))))")}, default="t")
             + ")", recursive="fuel"))
D(definition("interleave", [("a", LV), ("b", LV)], LV,
             match("a", "List", {"nil": ([], "b"), "cons": (["h", "t"], match("b", "List", {"nil": ([], "(cons h t)"), "cons": (["h2", "t2"], "(cons h (cons h2 (interleave t t2)))")}))}),
             recursive="a"))
D(definition("btList", [("fuel", "Nat"), ("t", V)], LV,
             f"(match fuel\n    | Nat.zero => (nil {V})\n    | Nat.succ r => "
             + match("t", V, {"tuple": (["fs"], "(cons (field fs 0) (interleave (btList r (field fs 1)) (btList r (field fs 2))))")}, default=f"(nil {V})")
             + ")", recursive="fuel"))
# every other element of a list, starting with the first (take) or second
D(definition("alternate", [("vs", LV), ("take", "Bool")], LV,
             match("vs", "List", {"nil": ([], f"(nil {V})"), "cons": (["h", "t"], "(if take then (cons h (alternate t false)) else (alternate t true))")}),
             recursive="vs"))
D(definition("btOf", [("fuel", "Nat"), ("vs", LV)], V,
             f"(match fuel\n    | Nat.zero => (ctor {V}.unit)\n    | Nat.succ r => "
             + match("vs", "List", {"nil": ([], f"(ctor {V}.unit)"), "cons": (["h", "t"], "(btNode h (btOf r (alternate t true)) (btOf r (alternate t false)))")})
             + ")", recursive="fuel"))

# a new index 0 in front of the others (each moves up one): the old root goes
# to the front of the old even subtree, which becomes the odd one. O(log n).
D(definition("btCons", [("fuel", "Nat"), ("v", V), ("t", V)], V,
             "(match fuel\n    | Nat.zero => t\n    | Nat.succ r => "
             + match("t", V, {"tuple": (["fs"], "(btNode v (btCons r (field fs 0) (field fs 2)) (field fs 1))")},
                     default=f"(btNode v (ctor {V}.unit) (ctor {V}.unit))")
             + ")", recursive="fuel"))
# vs added at indices n, n + 1, ... of a tree of n elements: O(|vs| log n)
D(definition("btAppend", [("t", V), ("n", "Nat"), ("vs", LV)], V,
             match("vs", "List", {"nil": ([], "t"), "cons": (["h", "rest"], "(btAppend (btSet (n + 1) t n h) (n + 1) rest)")}),
             recursive="vs"))
# vs put in front of a tree, fuel above the resulting size: O(|vs| log n)
D(definition("btPrepend", [("fuel", "Nat"), ("t", V), ("vs", LV)], V,
             match("vs", "List", {"nil": ([], "t"), "cons": (["h", "rest"], "(btCons fuel h (btPrepend fuel t rest))")}),
             recursive="vs"))

# ---------------------------------------------------------------- strings --
D(definition("unitValues", [("units", LN)], LV,
             match("units", "List", {"nil": ([], f"(nil {V})"), "cons": (["h", "t"], f"(cons (ctor {V}.int (Js.Constants::unitBits) false h) (unitValues t))")}),
             recursive="units"))
# the name of a string's Value.adt
D(definition("stringName", [], "String", string("string")))
# the name of a natural's Value.adt (lex.nat_value)
D(definition("natName", [], "String", string(NAT_NAME)))
D(definition("stringNode", [("n", "Nat"), ("tree", V)], V,
             f"(ctor {V}.adt (stringName) (record {SIGNED} {{negative := false, magnitude := n}}) (cons tree (nil {V})))"))
D(definition("stringOf", [("units", LN)], V,
             f"(let vs : {LV} := (unitValues units); (let n : Nat := ({E}countValues vs); (stringNode n (btOf (n + 1) vs))))"))


def string_length(v):
    """stringLength v, read in place"""
    return match(v, V, {"adt": (["name", "d", "fs"], "(project d magnitude)")}, default="0")


def string_tree(v):
    """stringTree v, read in place: the first of its fields"""
    return match(v, V, {"adt": (["name", "d", "fs"], match("fs", "List", {"cons": (["tree", "rest"], "tree")}, default=f"(ctor {V}.unit)"))}, default=f"(ctor {V}.unit)")


D(definition("stringLength", [("v", V)], "Nat", string_length("v")))
D(definition("stringTree", [("v", V)], V, string_tree("v")))
# A string is read where its units are, one btGet (a guest primitive) per
# index: whole-string natives walk the tree instead of flattening it.
D(definition("unitAt", [("t", V), ("i", "Nat")], "(Option Nat)",
             match("(btGet (i + 1) t i)", "Option", {"none": ([], none("Nat")),
                 "some": (["u"], match("u", V, {"int": (["w", "s", "x"], some("Nat", "x"))}, default=none("Nat")))})))
# the values (unitsIn: the units) at indices lo .. lo + count - 1 of a tree,
# in front of acc; the walk goes down from the last, so each is consed once
D(definition("valuesIn", [("count", "Nat"), ("t", V), ("lo", "Nat"), ("acc", LV)], LV,
             "(match count\n    | Nat.zero => acc\n    | Nat.succ r => "
             + match("(btGet ((lo + r) + 1) t (lo + r))", "Option", {"none": ([], "(valuesIn r t lo acc)"), "some": (["v"], "(valuesIn r t lo (cons v acc))")})
             + ")", recursive="count"))
D(definition("unitsIn", [("count", "Nat"), ("t", V), ("lo", "Nat"), ("acc", LN)], LN,
             "(match count\n    | Nat.zero => acc\n    | Nat.succ r => "
             + match("(unitAt t (lo + r))", "Option", {"none": ([], "(unitsIn r t lo acc)"), "some": (["u"], "(unitsIn r t lo (cons u acc))")})
             + ")", recursive="count"))
D(definition("stringValues", [("v", V)], LV, f"(valuesIn (stringLength v) (stringTree v) 0 (nil {V}))"))
# (stringLength and stringTree read in one match)
D(definition("stringUnits", [("v", V)], LN,
             match("v", V, {"adt": (["name", "d", "fs"], f"(unitsIn (project d magnitude) {match('fs', 'List', {'nil': ([], f'(ctor {V}.unit)'), 'cons': (['tree', 'rest'], 'tree')})} 0 (nil Nat))")}, default="(nil Nat)")))
# units lo .. hi - 1 as a new string (empty when hi <= lo)
D(definition("stringSlice", [("v", V), ("lo", "Nat"), ("hi", "Nat")], V,
             f"(let k : Nat := (prim subtract hi lo : Nat); (stringNode k (btOf (k + 1) (valuesIn k (stringTree v) lo (nil {V})))))"))
# Strings compared by their units, read in one guest primitive (unitsIn) and
# walked as lists: equal when the units are; in code unit order, the first
# unit that differs, or else the shorter first
# (the guest runs codesEq as one primitive: app/host/program.mjs JETS codes_eq)
D(definition("codesEq", [("a", LN), ("b", LN)], "Bool",
             match("a", "List", {"nil": ([], match("b", "List", {"nil": ([], "true"), "cons": (["h", "t"], "false")})),
                                  "cons": (["h", "t"], match("b", "List", {"nil": ([], "false"),
                                                                           "cons": (["g", "u"], "(if (h =? g) then (codesEq t u) else false)")}))}),
             recursive="a"))
D(definition("stringsEqual", [("a", V), ("b", V)], "Bool",
             "(if ((stringLength a) =? (stringLength b)) then (codesEq (stringUnits a) (stringUnits b)) else false)"))
D(definition("codesBefore", [("a", LN), ("b", LN)], "Bool",
             match("b", "List", {"nil": ([], "false"),
                                  "cons": (["g", "u"], match("a", "List", {"nil": ([], "true"),
                                                                           "cons": (["h", "t"], "(if (h =? g) then (codesBefore t u) else (h <? g))")}))}),
             recursive="b"))
D(definition("stringLess", [("a", V), ("b", V)], "Bool", "(codesBefore (stringUnits a) (stringUnits b))"))
# a + b on the trees: the shorter one's units are added to the longer one's
# tree, so neither is flattened and rebuilt: O(min(|a|, |b|) log (|a| + |b|))
# (each string's length and tree read once, in place)
D(definition("stringConcat", [("a", V), ("b", V)], V,
             lets([("na", "Nat", string_length("a")), ("ta", V, string_tree("a")), ("nb", "Nat", string_length("b")), ("tb", V, string_tree("b"))],
                  f"(stringNode (na + nb) (if (nb <=? na) then (btAppend ta na (valuesIn nb tb 0 (nil {V}))) else (btPrepend ((na + nb) + 1) tb (valuesIn na ta 0 (nil {V})))))")))
D(definition("stringUnit", [("v", V), ("i", "Nat")], "(Option Nat)",
             f"(if (i <? (stringLength v)) then (unitAt (stringTree v) i) else {none('Nat')})"))

# UTF-16 code units: counted, compared, and to and from a LexLean String (UTF-8)
D(definition("countCodes", [("a", LN)], "Nat", match("a", "List", {"nil": ([], "0"), "cons": (["h", "t"], "((countCodes t) + 1)")}), recursive="a"))
# The Js.Constants a decoding of UTF-8 reads, in the order its table lists them
# (utf8Table): a decoding is given them as one value, read once a request
UTF8 = ["asciiLimit", "utf8TwoLead", "utf8ThreeLead", "utf8FourLead", "utf8TwoBytes", "utf8ThreeBytes", "utf8FourBytes",
        "supplementary", "highSurrogate", "lowSurrogate", "surrogateSpan"]
D(definition("utf8Table", [], LN, lst("Nat", [f"(Js.Constants::{n})" for n in UTF8])))
# the byte at i, or past (the ASCII limit, a continuation's floor) past the end
D(definition("utf8Byte", [("bytes", "Bytes"), ("i", "Nat"), ("past", "Nat")], "Nat",
             "(match (prim index bytes i : (Option UInt8))\n    | Option.none => past\n    | Option.some b => (prim to_nat b : Nat))"))


def utf8_decode():
    """utf8Units' step at byte i, with UTF8's constants bound by their names: a lead byte reads the three bytes after
    it, each continuation's payload a natural difference, and a supplementary code point gives its two surrogates"""
    again = lambda k: f"(utf8Units r table bytes (i + {k}))"
    times = lambda a, b: f"(prim multiply {a} {b} : Nat)"
    less = lambda a, b: f"(prim subtract {a} {b} : Nat)"
    payload = lambda c: less(c, "asciiLimit")
    reads = [(f"c{k}", "Nat", f"(utf8Byte bytes (i + {k}) asciiLimit)") for k in (1, 2, 3)]
    two = f"(cons ({times(less('c0', 'utf8TwoLead'), 'utf8TwoBytes')} + {payload('c1')}) {again(2)})"
    three = f"(cons (({times(less('c0', 'utf8ThreeLead'), 'utf8ThreeBytes')} + {times(payload('c1'), 'utf8TwoBytes')}) + {payload('c2')}) {again(3)})"
    four = lets([("cp", "Nat", f"((({times(less('c0', 'utf8FourLead'), 'utf8FourBytes')} + {times(payload('c1'), 'utf8ThreeBytes')}) + {times(payload('c2'), 'utf8TwoBytes')}) + {payload('c3')})"),
                 ("off", "Nat", less("cp", "supplementary"))],
                f"(cons (highSurrogate + (prim quotient off surrogateSpan 0 : Nat)) (cons (lowSurrogate + (prim remainder off surrogateSpan 0 : Nat)) {again(4)}))")
    return match("(prim index bytes i : (Option UInt8))", "Option", {
        "none": ([], "(nil Nat)"),
        "some": (["b0"], let("c0", "Nat", "(prim to_nat b0 : Nat)",
                              f"(if (c0 <? asciiLimit) then (cons c0 {again(1)}) else "
                              + lets(reads, f"(if (c0 <? utf8ThreeLead) then {two} else (if (c0 <? utf8FourLead) then {three} else {four}))") + ")"))})


# a LexLean String (UTF-8) as UTF-16 code units, at most fuel characters of
# it from byte i, with the constants of table (utf8Table)
D(definition("utf8Units", [("fuel", "Nat"), ("table", LN), ("bytes", "Bytes"), ("i", "Nat")], LN,
             "(match fuel\n    | Nat.zero => (nil Nat)\n    | Nat.succ r => " + fields("table", UTF8, utf8_decode(), "(nil Nat)") + ")",
             recursive="fuel"))
D(definition("textUnits", [("t", "String")], LN,
             "(let bytes : Bytes := (prim utf8_encode t : Bytes); (utf8Units (prim length bytes : Nat) (utf8Table) bytes 0))"))
D(definition("byteOf", [("n", "Nat")], "Bytes",
             "(match (prim slice 0x000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f606162636465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0c1c2c3c4c5c6c7c8c9cacbcccdcecfd0d1d2d3d4d5d6d7d8d9dadbdcdddedfe0e1e2e3e4e5e6e7e8e9eaebecedeeeff0f1f2f3f4f5f6f7f8f9fafbfcfdfeff n 1 : (Option Bytes))\n    | Option.none => 0x\n    | Option.some b => b)"))
D(definition("pointBytes", [("cp", "Nat")], "Bytes",
             "(if (cp <? (Js.Constants::asciiLimit)) then (byteOf cp) else (if (cp <? (Js.Constants::utf8TwoLimit)) then (prim append (byteOf ((Js.Constants::utf8TwoLead) + (prim quotient cp (Js.Constants::utf8TwoBytes) 0 : Nat))) (byteOf ((Js.Constants::asciiLimit) + (prim remainder cp (Js.Constants::utf8Continuation) 0 : Nat))) : Bytes) else "
             "(if (cp <? (Js.Constants::supplementary)) then (prim append (byteOf ((Js.Constants::utf8ThreeLead) + (prim quotient cp (Js.Constants::utf8ThreeBytes) 0 : Nat))) (prim append (byteOf ((Js.Constants::asciiLimit) + (prim remainder (prim quotient cp (Js.Constants::utf8TwoBytes) 0 : Nat) (Js.Constants::utf8Continuation) 0 : Nat))) (byteOf ((Js.Constants::asciiLimit) + (prim remainder cp (Js.Constants::utf8Continuation) 0 : Nat))) : Bytes) : Bytes) else "
             "(prim append (byteOf ((Js.Constants::utf8FourLead) + (prim quotient cp (Js.Constants::utf8FourBytes) 0 : Nat))) (prim append (byteOf ((Js.Constants::asciiLimit) + (prim remainder (prim quotient cp (Js.Constants::utf8ThreeBytes) 0 : Nat) (Js.Constants::utf8Continuation) 0 : Nat))) (prim append (byteOf ((Js.Constants::asciiLimit) + (prim remainder (prim quotient cp (Js.Constants::utf8TwoBytes) 0 : Nat) (Js.Constants::utf8Continuation) 0 : Nat))) (byteOf ((Js.Constants::asciiLimit) + (prim remainder cp (Js.Constants::utf8Continuation) 0 : Nat))) : Bytes) : Bytes) : Bytes))))"))
D(definition("unitsBytes", [("fuel", "Nat"), ("codes", LN)], "Bytes",
             "(match fuel\n    | Nat.zero => 0x\n    | Nat.succ r => " + match("codes", "List", {"nil": ([], "0x"),
                                      "cons": (["h", "t"], "(if (((Js.Constants::highSurrogate) <=? h) && (h <? (Js.Constants::lowSurrogate))) then (match t\n      | List.nil => (pointBytes (Js.Constants::replacementCharacter))\n      | List.cons l rest => (if (((Js.Constants::lowSurrogate) <=? l) && (l <? (Js.Constants::surrogateEnd))) then (prim append (pointBytes (((Js.Constants::supplementary) + (prim multiply (prim subtract h (Js.Constants::highSurrogate) : Nat) (Js.Constants::surrogateSpan) : Nat)) + (prim subtract l (Js.Constants::lowSurrogate) : Nat))) (unitsBytes r rest) : Bytes) else (prim append (pointBytes (Js.Constants::replacementCharacter)) (unitsBytes r t) : Bytes))) else (prim append (pointBytes (if (((Js.Constants::lowSurrogate) <=? h) && (h <? (Js.Constants::surrogateEnd))) then (Js.Constants::replacementCharacter) else h)) (unitsBytes r t) : Bytes))")}) + ")",
             recursive="fuel"))
# UTF-16 code units as a LexLean String (lone surrogates become U+FFFD); used for host-facing text only
D(definition("unitsText", [("codes", LN)], "String",
             "(match (prim utf8_decode (unitsBytes ((countCodes codes) + 1) codes) : (Option String))\n    | Option.none => \"\"\n    | Option.some t => t)"))

out = ROOT / "src/Js/Values.lex.tex"
out.write_text(module("Js.Values", ["Js.Constants", "UorXCore.Syntax", "UorXBase.Bits", "UorXCore.Eval"], decls))
print("wrote", out, len(decls), "definitions")
