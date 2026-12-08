// The program uor-x's evaluator guest (app/guest) runs: a model's semantic snapshot as the table of nodes the
// guest reads in place. This is prism-code's `encodeProgram` (model-guest.mjs, at the version package.json pins) with the one change the
// guest makes: an integer constant takes as many bytes as its value needs, so no number is refused for its
// width, and it names the functions of a session (hologram:guest/core-wasm@3), which the guest keeps a state for.
// The program says which guest it is for with its magic. Its numbers, the magic's included, are app/guest/format.json's
// (`FORMAT`), which the guest is built from too.
//
// The layout, word by word: the header (the magic, the number of functions, the entry, function 0, where the
// functions start, where the nodes start, where the auxiliary words start, where the byte pool starts, the total, and
// the session's step and initial state functions, each its index plus one, 0 when the model offers no session
// (`sessionOf`)); then each function's words (parameters, slots, body node, and whether its code is linked), the
// auxiliary words, each node's words (kind, x, y, z), and the pool. A node is named by its position among the nodes,
// an auxiliary word by its position among the auxiliary words. A constant is a NUM node whose x is its magnitude's
// offset in the pool, y its length in bytes (least significant first) and z 1 when it is negative. A VAR node's x is
// its slot, and its y `last` when it is the slot's last read on every path from it (`markLastReads`), so the guest
// moves the value out rather than sharing it.
//
// Code on demand: each function compiles to a code object of its own (`compileProgram`), position independent, and a
// root's guests run a skeleton program (`skeletonProgram`) that links none of it but names each function's code by κ;
// a run links a function's code when it first calls it, by a link patch (`linkPatch`) that places the code at the ends
// of the guest's tables. A program with every function linked (`encodeProgram`) is the same code objects placed one
// after another.
//
// A call whose arguments are all constants, to a definition whose result is a number, bytes, a string or a
// truth value, is replaced by its value (`constantOf`): the language is pure and total, so the value is what
// every run of the call would compute. A glyph a parser names, `Text::code b"("`, is then one constant node,
// not a call per byte read.
//
// Jets (prism-code's, model-guest.mjs JETS): a definition whose closure has a pinned content digest runs as one
// guest primitive. uor-x adds its own (`JETS`): a power by squaring and a bit length, which core's floats and
// JavaScript's numbers call on every operation, run as the guest's `power` and `bits`. Keyed by digest, so a definition changed in one term is run
// as written; the model's definition stays the specification.
import { readFileSync } from "node:fs";
import { blake3, kappa } from "prism-code";
import { BYTE_BITS, BYTE_MASK } from "./octet.mjs";
import { journey } from "./prism.mjs";

const { closureDigest, JETS: PRISM_JETS, GUEST_PRIMITIVES: PRISM_PRIMITIVES } = await journey("model-guest.mjs");
const { modelProgram, ModelEvalRefused, PRIMITIVES, equal } = await journey("model-eval.mjs");

/** uor-x's evaluator guest: app/guest built by tools/guest.sh, admitted only with this κ. */
export const EVALUATOR = Object.freeze({
  file: new URL("../guest/evaluator.wasm", import.meta.url),
  kappa: "blake3:2b1c3e2a4a30061a6fa336be843d454dc4e911dd11a05df34b4979100f6e34ee",
});

let admitted = null;
/** The evaluator guest's bytes, admitted only when they have the pinned κ: read and checked once. */
export function evaluatorBytes() {
  if (!admitted) {
    const bytes = new Uint8Array(readFileSync(EVALUATOR.file));
    if (kappa(bytes) !== EVALUATOR.kappa) throw new Error(`${EVALUATOR.file.pathname} is not the pinned evaluator guest ${EVALUATOR.kappa}: run tools/guest.sh`);
    admitted = bytes;
  }
  return admitted;
}

/**
 * uor-x's program and state formats (app/guest/format.json), the one source of their numbers: app/guest/build.rs
 * makes the guest's constants of it. Every list numbers its names by position; a list of groups
 * (`{ group, names }`) numbers on across them, in order.
 */
export const FORMAT = Object.freeze(JSON.parse(readFileSync(new URL("../guest/format.json", import.meta.url), "utf8")));
/** The names of a format's list, or of its list of groups one after another. */
const namesOf = (list) => list.flatMap((item) => (typeof item === "string" ? [item] : item.names));
/** Each name of a format's list (`namesOf`) to its number, its position. */
export const numbered = (list) => Object.freeze(Object.fromEntries(namesOf(list).map((name, i) => [name, i])));
/** The names of the group `group` of a format's list of groups. */
const groupOf = (list, group) => {
  const found = list.find((g) => g.group === group);
  if (!found) throw new Error(`app/guest/format.json has no group ${group}`);
  return found.names;
};
/** A format's magic: its ASCII bytes. */
export const magicOf = (format) => new TextEncoder().encode(format.magic);

const BYTE = BigInt(BYTE_BITS);
// The program's words (u32, little-endian, as app/guest reads them), and where each part of a table's entry is among
// its words (`LAYOUT`, format.json `program.words`): the header's, a function's (parameters, slots, body), a node's
// (kind, x, y, z), a match branch's (tag, body, binders, slot list) and a record field's (field id, value node).
export const WORD = Uint32Array.BYTES_PER_ELEMENT;
export const LAYOUT = Object.freeze(Object.fromEntries(Object.entries(FORMAT.program.words).map(([table, parts]) => [table, numbered(parts)])));
/** How many words an entry of the table `table` takes. */
export const wordsOf = (table) => FORMAT.program.words[table].length;
/** An entry of the table `table` as its words, from its parts by name. */
const entryOf = (table, parts) => FORMAT.program.words[table].map((part) => {
  if (parts[part] === undefined) throw new Error(`a program's ${table} has no ${part}`);
  return parts[part];
});
// The program's magic, its first word, read as app/guest reads it.
const MAGIC = new DataView(magicOf(FORMAT.program).buffer).getUint32(0, true);
const KIND = numbered(FORMAT.program.numbers.kind);
// A function's `linked` word (format.json `program.words.function`): LINKED when its code is in the program, as every
// function's is in a program encodeProgram writes; UNLINKED when a link patch gives it on demand (format.json
// `program.link`), as in a skeleton program.
const LINKED = 1;
const UNLINKED = 0;
const TAG = numbered(FORMAT.program.numbers.tag);
// A model's own constructors are numbered after the ones the guest knows.
const FIRST_OWN_TAG = Object.keys(TAG).length;
const RESULT = numbered(FORMAT.program.numbers.result);
const FIXED = new Set(groupOf(FORMAT.program.numbers.result, "fixed"));
const FIXED_ONLY = new Set(["checked_add", "checked_subtract", "checked_multiply", "checked_negate", "checked_quotient", "checked_convert", "bit_and", "bit_or", "bit_xor", "bit_not", "shift_left", "shift_right"]);
const OPTIONAL = new Set(["checked_add", "checked_subtract", "checked_multiply", "checked_negate", "checked_quotient", "checked_convert", "shift_left", "shift_right"]);
const resultKind = (t) => {
  const kind = (OPTIONAL.has(t.operation) ? (t.result.element ?? t.result.value ?? t.result.argument) : t.result)?.kind;
  if (FIXED_ONLY.has(t.operation)) return FIXED.has(kind) ? kind : null;
  if (t.operation === "quotient" || t.operation === "remainder") return kind === "nat" || kind === "int" ? kind : null;
  if (t.operation === "subtract" || t.operation === "multiply" || t.operation === "negate") return RESULT[kind] === undefined ? null : kind;
  return "nat";
};
const refuse = (code, message) => { throw new ModelEvalRefused(code, message); };

// The guest's primitives (format.json `program.numbers.operation`): prism-code's, then uor-x's own, numbered on from
// them. prism-code's must be its GUEST_PRIMITIVES, each with its number there, or the guest's would not be its.
const GUEST_PRIMITIVES = numbered(FORMAT.program.numbers.operation);
const PRISM_GROUP = numbered(groupOf(FORMAT.program.numbers.operation, "prism-code"));
if (JSON.stringify(Object.entries(PRISM_GROUP)) !== JSON.stringify(Object.entries(PRISM_PRIMITIVES))) {
  throw new Error(`app/guest/format.json numbers prism-code's primitives ${JSON.stringify(PRISM_GROUP)}, but prism-code's GUEST_PRIMITIVES are ${JSON.stringify(PRISM_PRIMITIVES)}: make them agree`);
}
// A primitive node's x (format.json `program.primitive`): its operation and its result type, each an equal share of
// its bits, the first the least significant.
const PRIMITIVE = numbered(FORMAT.program.primitive);
const PRIMITIVE_BITS = (BYTE_BITS * WORD) / FORMAT.program.primitive.length;
const primitiveX = (operation, result) =>
  ((GUEST_PRIMITIVES[operation] << (PRIMITIVE_BITS * PRIMITIVE.operation)) | (RESULT[result] << (PRIMITIVE_BITS * PRIMITIVE.result))) >>> 0;

/**
 * What core's IEEE rounding works in, as the model defines it, passed after a float jet's arguments: Float
 * floatGuardRoundBits, the bits kept past the precision, and floatRoundingSpare, floatPrecision 0 and those bits. The
 * widths of a format of `m` fraction bits are the model's definitions of them, which the guest reads term for term
 * (app/guest/src/float.rs Widths): floatRoundingWidth m is m + floatRoundingSpare, floatQuotientShift m is
 * (m + m) + floatRoundingSpare, and floatPrecision m is m + floatPrecision 0. Both are constants, folded into the
 * program, so a float jet takes no step for them, whatever its format.
 */
const FLOAT_WIDTHS = ["floatGuardRoundBits", "floatRoundingSpare"].map((name) => ({ constant: { module: "UorXCore.Float", name } }));

/** `extra` entries `{ constant }` naming JavaScript's constants (Js.Constants), each by its name there. */
const jsConstants = (...names) => names.map((name) => ({ constant: { module: "UorXJs.Js.Constants", name } }));
/** `extra` entries `{ constant }` naming core's Bits constants, each by its name there. */
const bitsConstants = (...names) => names.map((name) => ({ constant: { module: "UorXCore.Bits", name } }));
/** The Js.Constants roundRatio reads, in the order the guest's `round_ratio` takes them. */
const BINARY64 = jsConstants("signBit", "infinityBits", "integralExponent", "fractionBits", "integerBits", "twoPow52", "twoPow53", "maxBiasedExponent");
/**
 * Where a jet finds a heap object (Js.Runtime walkChain, walkEntry and calleeOf): a store's heap and a heap's old
 * cells, base and young cells (core's heapGet), an object's cell and a pointer to one.
 */
const HEAP = [{ field: "heap" }, ...["old", "base", "young"].map((field) => ({ field })), ...["Value.adt", "Value.pointer", "Root.heap"].map((name) => ({ module: "UorXCore.Syntax", name }))];
/**
 * What a walk up a prototype chain reads after HEAP's, in the order the guest's `Chain` takes it: where an object keeps
 * its class, the least arrayish class, and the key `length`.
 */
const CHAIN = [...HEAP, { field: "magnitude" }, ...jsConstants("classArray"), { apply: { module: "UorXJs.Js.Runtime", name: "lengthKey" }, to: [] }];
/** What Js.Runtime elementish reads after CHAIN's: whether a key's first unit is a decimal digit. */
const DIGITS = jsConstants("codeZero", "codeNine");
/** The tags of what Js.Runtime walkEntry and walkEntryAt give. */
const FOUND = ["Found.entry", "Found.missing", "Found.arrayish"].map((name) => ({ module: "UorXJs.Js.Runtime", name }));
/** The tags of a Braun tree's node and leaf (Js.Values btNode's tuple, and the unit), which the `bt_` jets read. */
const BRAUN = ["Value.tuple", "Value.unit"].map((name) => ({ module: "UorXCore.Syntax", name }));
/** The tags of a tuple, of the unit and of `Value.int`, as a property store's walk reads them (`prop_entry`). */
const TUPLE_UNIT_INT = [...BRAUN, { module: "UorXCore.Syntax", name: "Value.int" }];
/** What `prop_entry` reads a property store with: TUPLE_UNIT_INT's tags, then that of `Value.adt` and the number of the field `magnitude`. */
const PROP_ENTRY = [...TUPLE_UNIT_INT, { module: "UorXCore.Syntax", name: "Value.adt" }, { field: "magnitude" }];
/** The Js.Constants shortestGo reads, in the order the guest's `shortest_go` takes them: its own, then roundRatio's. */
const DECIMAL = [...jsConstants("decimalOffset", "decimalBase"), ...BINARY64];
/** The Facets.Text constants lexString reads, in the order the guest's `lex_string` takes them. */
const LEXICAL = ["quote", "backslash", "percent", "deleteControl", "controlCount", "asciiCount", "c1Encoding", "shortEscape", "escapePrefix", "hexGlyphs"]
  .map((name) => ({ constant: { module: "UorXFacets.Facets.Text", name } }));

/** The record fields core's assignLocal and jumpLocal read and write (app/guest/src/local.rs `Names`). */
const LOCAL_FIELDS = ["block", "statement", "locals", "activation", "context", "base", "projection"].map((field) => ({ field }));

/**
 * The jets the guest runs, by the closure digest of the definition as a κ-root's objects hold it (its calls
 * qualified): prism-code's (one bytes argument, a bytes result), and uor-x's, each with the order its arguments take
 * as the primitive's and the definition it stands for. `power` takes (base, exponent, fuel) and gives base to the
 * low `fuel` bits of exponent, as Bits powBy and Js powBy do: one squaring per bit, each with one unit of fuel. `bits`
 * takes (value, fuel) and gives how many bits value takes, at most fuel, as floatBits does by halving.
 * `cells_get` and `cells_set` walk core's heap, a Braun tree of cells, as cellsGet and cellsSet do; `extra` names the
 * constructors whose tags the program passes after the arguments (a node, which an empty tree cannot say). Js.Lower's
 * trees of a script's nodes, functions and blocks are the same Braun trees (a leaf, or a branch of an item and its two
 * subtrees), read and written by treeNode, treeFunction, blockAt, setNode, setFunction and setBlock as cellsGet and
 * cellsSet do, so the guest runs them with the same primitives.
 * `cells_put` is cellsPut, a frame's write to a local it holds (none for one it does not), in one walk.
 * `assign_local` and `jump_local` are core's Eval assignLocal and jumpLocal: a step of the top frame within its own
 * locals (an assignment of a value or an aggregate; a switch, kind test or check), the frame after it or none, which
 * stepFrame and evalTerminator try before their general path. Each takes its arguments, then its `forms` (core's
 * localForms, one value of each constructor they read and build, which a request evaluates once) and the numbers of
 * the fields they read and write (`LOCAL_FIELDS`); `assign_local` then Store's `height`, `jump_local` Arm's `value` and
 * `target`.
 * `list_put` is Rust's Mir putValue (named Mir in the rust project's own scopes, UorXRust.Mir where the app imports
 * it), a list with one item replaced (none for an index the list does not hold), in one walk: any list's items.
 * `bt_get` and `bt_set` walk JavaScript's arrays and strings, Braun trees of `Value.tuple [value, odd, even]` nodes,
 * as Js.Values btGet and btSet do, one unit of fuel a level; they take the tags of a tuple and of the unit.
 * `find_body` walks a program's bodies for the first with a path, as core's findBody does, and Rust's Mir findBody
 * of a MIR program's bodies (named Mir in the rust project's own scopes, UorXRust.Mir where the app imports it); it
 * takes the number the program gives the field `path` (an `extra` entry `{ field }`).
 * `float_add`, `float_sub`, `float_mul`, `float_div` and `float_round` are core's IEEE binary arithmetic on bit
 * patterns (Float floatAdd, floatSub, floatMul, floatDiv, floatRound), in the format their `e` and `m` arguments
 * name, read term for term (app/guest/src/float.rs). `pow2` is Bits pow2 (and Float floatUnit, which is it), and
 * `float_sign`, `float_emax`, `float_inf`, `float_mag` and `float_field` the format's constants and fields of the
 * same names.
 * `round_ratio`, `utf8_units` and `key_matches` are JavaScript's pure leaves Js.Number roundRatio (the binary64
 * nearest a ratio), Js.Values utf8Units (UTF-8 bytes as UTF-16 units) and Js.Runtime keyMatches (a property key's
 * comparison with a tuple). The constants their definitions read are passed after the arguments as `extra` entries
 * `{ constant }`, each the model's own value, so the guest holds none of them; utf8Units is given its constants as
 * an argument, its table (Js.Values utf8Table), which the guest's `utf8_units` takes last.
 * `shortest_go` is Js.Number shortestGo, the fewest decimal digits of a ratio that read back as a binary64, with
 * the whole of what it calls (roundHalfEven, decimalRoundTrips, normalizeDigits, pow10, roundRatio), and
 * `decimal_codes` Js.Number decimalCodes (with decimalGo), a natural's decimal digits as code units (every index key
 * and integer written as a string), which takes Js.Constants codeZero and decimalBase; `units_in` is
 * Js.Values unitsIn, a string's code units over a range of its Braun tree, unitAt by unitAt, which takes the tags of
 * a tuple, the unit and `Value.int`. `crit_leaf` is Js.Runtime critLeaf, the walk of a property store's crit-bit trie
 * to the leaf a key leads to, which takes the tags of a tuple and of `Value.int`. `bt_of` is Js.Values btOf, the
 * Braun tree of a list (every string and array the model builds from its items), which takes the tags of a tuple and
 * of the unit. `lex_string` is Facets.Text lexString, a byte string as a LexLean string literal (every answer's
 * text), escapeFrom's escapes and all, which takes the Facets.Text constants it reads. `crit_insert` is Js.Runtime
 * critInsert, a new key's leaf hung off a property store's crit-bit trie (critSplit) below the nodes whose bit comes
 * first, which takes the tags of a tuple, of `Value.int` and of `Value.adt`, and the number of the field `magnitude`
 * (a node's mask, as natOf reads it). `crit_of` is Js.Runtime critOf, where a new key leaves the key of the leaf it
 * leads to, as a `Crit` record (critAt, critSpan, critUnit, bitsOf), which takes the tags of `Value.int` and of
 * `Value.boolean`, Js.Constants nanBits, and the numbers of the fields `place`, `mask` and `threshold`, in the order
 * the record is written. `unit_values` is Js.Values unitValues, a string's code units as values (every string the
 * model builds from its units), which takes the tag of `Value.int` and Js.Constants unitBits. `nat_at` is
 * App.Decode.Packed natAt (with natFrom), the unsigned LEB128 number at an offset of a unit's packed values and the
 * offset after it, which every decoder reads its numbers, positions and counts with; it takes the model's digitBase.
 * `glue` and `decimal` are core's Census glue (strings one after another) and decimal (a natural's decimal digits,
 * which takes Bits decimalBase and, a list no constant folds, decimalGlyphs called), which write every answer's values as text. `bits_and`, `bits_or`
 * and `bits_xor` are Bits bitsAnd, bitsOr and bitsXor, a bitwise operation over a width's places, which take Bits
 * binaryRadix. `float_lt`, `float_le`, `float_eq`, `float_is_nan`, `float_negative` and `float_key` are Float floatLt,
 * floatLe, floatEq (both ordered, and their keys so), floatIsNan, floatNegative and floatKey, which every comparison of
 * numbers calls. `pick` is Js.Runtime nativeOpOf and builtinOf, a dispatch's choice of the constructor at a name's place
 * in a list of names (every native call and built-in's), which takes the tag of the constructor `unlinked` it gives
 * when no name is the one asked for. `prop_entry` is Js.Runtime propEntry, the entry a property store keeps for a key
 * (critLeaf's walk of its trie, keyMatches at the leaf, btGet of the leaf's number), which every property read
 * makes; it takes the tags of a tuple, the unit, `Value.int` and `Value.adt`, and the number of the field `magnitude`.
 * `bt_list`, `bt_cons` and `values_in` are Js.Values btList (a Braun tree's items, interleaved as it lists them),
 * btCons (a new item at index 0, every string prepended to) and valuesIn (the items over a range of indices, every
 * string concatenated or sliced); like `bt_get`, they take the tags of a tuple and of the unit. `prop_got` is
 * Js.Runtime propGot, what a get finds in a property store (propEntry, then entryGot: a getter with its receiver, or
 * the value), which takes `prop_entry`'s tags and then those of `Got.value`, `Got.getter` and `Got.missing`.
 * `text_units` is Js.Values textUnits, a text's UTF-16 code units (every global's name, at each use), which takes the
 * table utf8Units is given, Js.Values utf8Table called (a definition with no parameters, whose value the guest keeps
 * once a request has it, so the table costs a call's one step, not a step for each constant). `string_of` is Js.Values stringOf, the string of a list of code units (unitValues,
 * btOf, stringNode), which takes the tag of `Value.int` and Js.Constants unitBits, the tags of a tuple, of the unit and
 * of `Value.adt`, Js.Values stringName, and the numbers of the fields `negative` and `magnitude`. `codes_eq` is
 * Js.Values codesEq, whether two lists of code units (a key's, a string's) are the same. `walk_chain` and `walk_entry`
 * are Js.Runtime walkChain and walkEntry, a walk up a prototype chain (every property read's and write's, every
 * global's) to what the first property store that holds the key gives (`prop_got`'s Got, `prop_entry`'s entry), which
 * stops at an arrayish object that may answer the key from its elements or length; they take CHAIN and DIGITS, the
 * tags of a tuple, the unit and `Value.int`, then those of what they give. `walk_entry_at` is Js.Runtime walkEntryAt,
 * walkEntry for a key that is an array index (every write of an index), which reads an arrayish object's elements
 * there; it takes CHAIN, those tags and that of `Value.uninit`, then those of what it gives. `callee_of` is Js.Runtime calleeOf, the closure an
 * object keeps to be called (every call of a global or a method), which takes HEAP, Js.Constants objectCallField and
 * the tag of `Value.closure`. `number_index` is Js.Runtime numberIndex, the array index a number's bits are, if any
 * (every element read or write), which takes the Js.Constants it reads. `props_put` is Js.Runtime propsPut, a property
 * store with an entry stored under a key (every property defined or written): in place at the key's leaf
 * (`prop_entry`'s walk, then `bt_set`), or at the next insertion number with the key's leaf hung off the trie
 * (critOf, critAdd, as `crit_of` and `crit_insert`); it takes PROP_ENTRY, the number of the field `negative`, the tag
 * of `Value.boolean` and Js.Constants nanBits (critOf's bitsOf), then the names of the Value.adts it builds, Js.Values
 * natName and Js.Runtime leafName, and Js.Constants unitBits (`unit_values`). `bt_append` and `bt_prepend` are
 * Js.Values btAppend and btPrepend, a list's items added at the end of a Braun tree (`bt_set` each) or in front of it
 * (`bt_cons` each), every string concatenated; like `bt_set` and `bt_cons`, they take the tags of a tuple and the unit.
 */
export const JETS = Object.freeze({
  ...Object.fromEntries(Object.entries(PRISM_JETS).map(([digest, op]) => [digest, { op, order: [0] }])),
  "blake3:8ce22afca0bb1d6818206f77db870158f27a2ef9236aa4715722559966b30a37": { op: "power", order: [0, 2, 1], name: "UorXCore.Bits::powBy" },
  "blake3:38e3ce67c1bf9873027a5e26930871a65058ce50b50318c55f3240d05ece209f": { op: "bits", order: [1, 0], name: "UorXCore.Float::floatBits" },
  "blake3:fe0f08e3708a56efae72d8eb7f18e08237a1d4f80db18f913b2ea14fc3795704": { op: "cells_get", order: [0, 1], name: "UorXCore.Eval::cellsGet" },
  "blake3:4fc79f165463d94c4ed3732cf73fb5d444f1eb2409a6fd11bd4fd7c49ad31be3": { op: "cells_set", order: [0, 1, 2], extra: [{ module: "UorXCore.Syntax", name: "Cells.node" }], name: "UorXCore.Eval::cellsSet" },
  "blake3:6b8332af03091e9adf6d93cca298b44897a0e9e23075ca388993089e91b77381": { op: "cells_get", order: [0, 1], name: "UorXJs.Js.Lower::treeNode" },
  "blake3:7484a6c126193dcba5f74b2b3346dbe34d72337178a919c325dc1c68dbc515ee": { op: "cells_get", order: [0, 1], name: "UorXJs.Js.Lower::treeFunction" },
  "blake3:d1adf0cdc0e3a3e09f0e057b37bb39fa34a6b19e01ff396b786ad27354dfb5f9": { op: "cells_get", order: [0, 1], name: "UorXJs.Js.Lower::blockAt" },
  "blake3:e839cd213675dcd06ffb1311a540671f682fc2f4fb3409b78495d12211e11b7c": { op: "cells_set", order: [0, 1, 2], extra: [{ module: "UorXJs.Js.Lower", name: "NodeTree.branch" }], name: "UorXJs.Js.Lower::setNode" },
  "blake3:1db411771d00017d5a32bbc939e7f4eb6b648910909b4b9f981c05b54fdfbe5b": { op: "cells_set", order: [0, 1, 2], extra: [{ module: "UorXJs.Js.Lower", name: "FunctionTree.branch" }], name: "UorXJs.Js.Lower::setFunction" },
  "blake3:925f5772b24d4a31b22e23785ce8dc7af0e1c8ae32c90567ab4f86fb514883a9": { op: "cells_set", order: [0, 1, 2], extra: [{ module: "UorXJs.Js.Lower", name: "BlockTree.branch" }], name: "UorXJs.Js.Lower::setBlock" },
  "blake3:238530dbcbc65d04529731d30d7f2dda5e8eef73370c8f87b621dded8f8995a9": { op: "cells_put", order: [0, 1, 2], name: "UorXCore.Eval::cellsPut" },
  "blake3:df6e4766b8ddcfbf5dd1dadf74fa8fc0fdec612be1c053bb63dc3764f3949132": { op: "assign_local", order: [1, 2, 3, 4, 0], extra: [...LOCAL_FIELDS, { field: "height" }], name: "UorXCore.Eval::assignLocal" },
  "blake3:a22aacda1b54a42a37dc2b146a22a1bf0b4b8c5e08d7ca024553e956800768d6": { op: "jump_local", order: [1, 2, 0], extra: [...LOCAL_FIELDS, { field: "value" }, { field: "target" }], name: "UorXCore.Eval::jumpLocal" },
  "blake3:c494afa9cc6519f61bdf6faab42d253a3a70182a26a90b9d77c1bc7dac78cf3a": { op: "list_put", order: [0, 1, 2], name: "Mir::putValue" },
  "blake3:1aed88b6171e30665841641b7059b9a5c5ca462283e999199f98e5889f7cabcc": { op: "list_put", order: [0, 1, 2], name: "UorXRust.Mir::putValue" },
  "blake3:e82cd0edbe6b3461f0ff54cf4be561bdd1f3aa8e871a85cf3486c77a9f10adc0": { op: "bt_get", order: [0, 1, 2], extra: BRAUN, name: "UorXJs.Js.Values::btGet" },
  "blake3:263025126dc173b57fc95e7d975f71b4d64d70716b51f445d95142fad03391fe": { op: "bt_set", order: [0, 1, 2, 3], extra: BRAUN, name: "UorXJs.Js.Values::btSet" },
  "blake3:2046a9546be5b6fd2572b724c5ef1bea17b65575236ec5c80c52b3044a52071b": { op: "find_body", order: [0, 1], extra: [{ field: "path" }], name: "UorXCore.Eval::findBody" },
  "blake3:fc766d5b9eec139cefc3de98040b0412b3ede8e77bea7ad91b823888ee5201e1": { op: "find_body", order: [0, 1], extra: [{ field: "path" }], name: "Mir::findBody" },
  "blake3:fe1733584c20fcb64b8cacb3f956d8c8cbb924fccf0807dea7691a324f1f2a03": { op: "find_body", order: [0, 1], extra: [{ field: "path" }], name: "UorXRust.Mir::findBody" },
  "blake3:6e5f8325aeb5e36f1785942f130652c86dd71bde799f21f398eec715548d21d6": { op: "float_add", order: [0, 1, 2, 3], extra: FLOAT_WIDTHS, name: "UorXCore.Float::floatAdd" },
  "blake3:dc1fb425f6bc594a7fde5357ef644cf265f6f772272e2ef92e3028d4ee5e789b": { op: "float_sub", order: [0, 1, 2, 3], extra: FLOAT_WIDTHS, name: "UorXCore.Float::floatSub" },
  "blake3:7c5e60dec7733f4b27b3364971fde3f253017805ad9e823fa657d18e865499b6": { op: "float_mul", order: [0, 1, 2, 3], extra: FLOAT_WIDTHS, name: "UorXCore.Float::floatMul" },
  "blake3:05716e945c56033705f4fef1323083d93270b5214b7e57685d4b1670667bdf93": { op: "float_div", order: [0, 1, 2, 3], extra: FLOAT_WIDTHS, name: "UorXCore.Float::floatDiv" },
  "blake3:dcc10e85c6ea1745e999c3594d7466a6ec557e3a9f0dce18602828127338fc7f": { op: "float_round", order: [0, 1, 2, 3, 4, 5, 6], extra: FLOAT_WIDTHS, name: "UorXCore.Float::floatRound" },
  "blake3:e7023bde46aafe4e248c4b878de2953eaf04f565b6b46f9f12d4bbaa1c994f33": { op: "pow2", order: [0], name: "UorXCore.Bits::pow2" },
  "blake3:1b78d04ec2b333d6441fbbf6f962fee7b7ce2fab60db4cb22b34037ff8b83f7e": { op: "pow2", order: [0], name: "UorXCore.Float::floatUnit" },
  "blake3:bef7c1a10ee351c9ff27cbff5fe00f8e4c20316a29fdb60db2a6ce07187d9cac": { op: "float_sign", order: [0, 1], name: "UorXCore.Float::floatSign" },
  "blake3:cef714c06e1f3671f12f24b0c1323f0cad6e51bde01c87927f2e9bc6f3faafc9": { op: "float_emax", order: [0], name: "UorXCore.Float::floatEmax" },
  "blake3:97c806afb1e8b130ec431acbd78fc51738149a5898c9e7fdbc4fc4ed4c591c20": { op: "float_inf", order: [0, 1], name: "UorXCore.Float::floatInf" },
  "blake3:1c7b004ed3032bf35390ddfd357af1801772b532886e64af420ca3f4d719c555": { op: "float_mag", order: [0, 1, 2], name: "UorXCore.Float::floatMag" },
  "blake3:b7c4bc5212451d75e7e50404318597d67e233561713aaacdf388b5d9f5bf21db": { op: "float_field", order: [0, 1, 2], name: "UorXCore.Float::floatField" },
  "blake3:d52c0a103cd4d50cd55a56864d71de4d854a1a7324d886cf5fb9c4f0a19bd0fe": { op: "round_ratio", order: [0, 1, 2], extra: BINARY64, name: "UorXJs.Js.Number::roundRatio" },
  "blake3:fe69d8682577b1721e89557037ebc233b51d21137e044f4cc2d17d0f92a913ba": { op: "utf8_units", order: [0, 2, 3, 1], name: "UorXJs.Js.Values::utf8Units" },
  "blake3:df94012221851efa820b357a89ac1dbd75a1e8151d23b49773c775faaf0e068c": { op: "key_matches", order: [0, 1], extra: [{ module: "UorXCore.Syntax", name: "Value.int" }], name: "UorXJs.Js.Runtime::keyMatches" },
  "blake3:b2b3be786123ce8e342191aba887f470eb34999e5bd36c55e8af0bf66cd71fb3": { op: "shortest_go", order: [0, 1, 2, 3, 4, 5], extra: DECIMAL, name: "UorXJs.Js.Number::shortestGo" },
  "blake3:e13601887da83b02c75736649047a09f7e44caeeba81081fba9bcf278fdc747f": { op: "decimal_codes", order: [0], extra: jsConstants("codeZero", "decimalBase"), name: "UorXJs.Js.Number::decimalCodes" },
  "blake3:f342c0941420e52ef7789e3551cebe6f8e983598dd93dae8f60f1444a835a973": { op: "units_in", order: [0, 1, 2, 3], extra: TUPLE_UNIT_INT, name: "UorXJs.Js.Values::unitsIn" },
  "blake3:7b4eafcde4feecd462c41a393e60b8dafd322581acd95a0fe932760991c3cd94": { op: "crit_leaf", order: [0, 1, 2], extra: [{ module: "UorXCore.Syntax", name: "Value.tuple" }, { module: "UorXCore.Syntax", name: "Value.int" }], name: "UorXJs.Js.Runtime::critLeaf" },
  "blake3:c8b526e06b9f3c727ea54f582320c0fec8f4052282b6ed44a8b0293f462cd4a0": { op: "bt_of", order: [0, 1], extra: BRAUN, name: "UorXJs.Js.Values::btOf" },
  "blake3:6b5fd44c0122affbd06918ddc8a38646cf359830c968a0fed43d0efa0ab26b9f": { op: "lex_string", order: [0], extra: LEXICAL, name: "UorXFacets.Facets.Text::lexString" },
  "blake3:1dee8619227f1861ac3059305b46f554c2259abd6026b493e0d042cf26bc24e9": { op: "crit_insert", order: [0, 1, 2, 3, 4, 5, 6, 7], extra: [{ module: "UorXCore.Syntax", name: "Value.tuple" }, { module: "UorXCore.Syntax", name: "Value.int" }, { module: "UorXCore.Syntax", name: "Value.adt" }, { field: "magnitude" }], name: "UorXJs.Js.Runtime::critInsert" },
  "blake3:14b93b07b3d8b3120672ad3c4ac06efb0d328d9398d4c260ff61b017e46ca330": { op: "crit_of", order: [0, 1, 2], extra: [{ module: "UorXCore.Syntax", name: "Value.int" }, { module: "UorXCore.Syntax", name: "Value.boolean" }, ...jsConstants("nanBits"), { field: "place" }, { field: "mask" }, { field: "threshold" }], name: "UorXJs.Js.Runtime::critOf" },
  "blake3:2d15af9d14b6366a6d51374bc2e96304779633cc051c134ba068fe2448133ec6": { op: "unit_values", order: [0], extra: [{ module: "UorXCore.Syntax", name: "Value.int" }, ...jsConstants("unitBits")], name: "UorXJs.Js.Values::unitValues" },
  "blake3:68187fecc491b662b2a4bfa9a611f160ee951af842d91dd8cc3858b22b6aaf45": { op: "nat_at", order: [0, 1], extra: [{ constant: { module: "App.Decode.Packed", name: "digitBase" } }], name: "App.Decode.Packed::natAt" },
  "blake3:4b61aa34ba3a177f74888aaa9d5550b16ad1f7587526f5ad488b93115206e890": { op: "glue", order: [0], name: "UorXCore.Census::glue" },
  "blake3:ce02fb015412b18088ef2726c69fc050c72b569945e3c58f3ef91e309d500e86": { op: "decimal", order: [0], extra: [...bitsConstants("decimalBase"), { apply: { module: "UorXCore.Bits", name: "decimalGlyphs" }, to: [] }], name: "UorXCore.Census::decimal" },
  "blake3:a948524f23c88ff9185d3ae0ae4300a7e73f8e4b6e0502f655b5958c08049615": { op: "bits_and", order: [0, 1, 2], extra: bitsConstants("binaryRadix"), name: "UorXCore.Bits::bitsAnd" },
  "blake3:61aad49c508bf9db16bdd612ec940fe5255c21f47b8b55653afee6d970ce38bd": { op: "bits_or", order: [0, 1, 2], extra: bitsConstants("binaryRadix"), name: "UorXCore.Bits::bitsOr" },
  "blake3:de8b0d35d73ca54fa918859d0aa13d5c472239271dfb55b86ac6d0f16f77f774": { op: "bits_xor", order: [0, 1, 2], extra: bitsConstants("binaryRadix"), name: "UorXCore.Bits::bitsXor" },
  "blake3:ea5553521fcd05aa8fcdd6dadd4d7ed93ba71741a0db443ae2c17a4a3978d928": { op: "float_lt", order: [0, 1, 2, 3], name: "UorXCore.Float::floatLt" },
  "blake3:e7c7f2686c291f32896e8a48fc9ef1ba445dca5ceca4b639602504d36b93eac1": { op: "float_le", order: [0, 1, 2, 3], name: "UorXCore.Float::floatLe" },
  "blake3:f4a8f8f56a5f276abe7028b59e62bb1f79a7e244d51581777c44ff70b581b26e": { op: "float_eq", order: [0, 1, 2, 3], name: "UorXCore.Float::floatEq" },
  "blake3:364179d89d1f4a6e05b5754e6ad04a190060d0d94493d4cd70d5edb40a0aaa35": { op: "float_is_nan", order: [0, 1, 2], name: "UorXCore.Float::floatIsNan" },
  "blake3:77778d519407ffe48886ac6bd0294c87e314173dbd17ebefa6d77b42ea05bc79": { op: "float_negative", order: [0, 1, 2], name: "UorXCore.Float::floatNegative" },
  "blake3:3e9c76b571e56ab24d618d5a15460b9599c69c33a8c3ea432c0ecf20d4daa4bc": { op: "float_key", order: [0, 1, 2], name: "UorXCore.Float::floatKey" },
  "blake3:85c3dc4a1d6c79d1fe33d934678d9ed2512814d7ce93b63251931d06f4c57a8b": { op: "pick", order: [0, 1, 2], extra: [{ module: "UorXJs.Js.Runtime", name: "NativeOp.unlinked" }], name: "UorXJs.Js.Runtime::nativeOpOf" },
  "blake3:cf3fec427456d6852b7907e3ff29ce0702e2ee480dad0e8b15fddba1063f42ac": { op: "pick", order: [0, 1, 2], extra: [{ module: "UorXJs.Js.Runtime", name: "Builtin.unlinked" }], name: "UorXJs.Js.Runtime::builtinOf" },
  "blake3:4eeb87cde9df6de5c6d96669838bd2cba50a170f387debea3dcb87298635cae2": { op: "prop_entry", order: [0, 1], extra: PROP_ENTRY, name: "UorXJs.Js.Runtime::propEntry" },
  "blake3:b429fb53302d48eecef0e3966c8f4fbea1cfe303449d60cf5b4d008714fe44ca": { op: "prop_got", order: [0, 1, 2], extra: [...PROP_ENTRY, { module: "UorXJs.Js.Runtime", name: "Got.value" }, { module: "UorXJs.Js.Runtime", name: "Got.getter" }, { module: "UorXJs.Js.Runtime", name: "Got.missing" }], name: "UorXJs.Js.Runtime::propGot" },
  "blake3:de44f14aec1174ae309cca079f7d769dc7bf07b0ff7be21f1c41efc7e0f98e13": { op: "text_units", order: [0], extra: [{ apply: { module: "UorXJs.Js.Values", name: "utf8Table" }, to: [] }], name: "UorXJs.Js.Values::textUnits" },
  "blake3:8550fdd4b853c3dd4ede607666c6879ce84254bd86057c9232d3d06b38e5001c": { op: "string_of", order: [0], extra: [{ module: "UorXCore.Syntax", name: "Value.int" }, ...jsConstants("unitBits"), ...BRAUN, { module: "UorXCore.Syntax", name: "Value.adt" }, { constant: { module: "UorXJs.Js.Values", name: "stringName" } }, { field: "negative" }, { field: "magnitude" }], name: "UorXJs.Js.Values::stringOf" },
  "blake3:dee83599ce621a4ead5b9944345fd0978aa6a84e3cd560870f789150535b1e8a": { op: "bt_list", order: [0, 1], extra: BRAUN, name: "UorXJs.Js.Values::btList" },
  "blake3:38571bf7c8d568c71b7e5ca3cc55242b91d1247b142cd317f79acd92516d363a": { op: "bt_cons", order: [0, 1, 2], extra: BRAUN, name: "UorXJs.Js.Values::btCons" },
  "blake3:0403eccb3eced397867869a8c3e637ae4179f32cffc2abf607de49478eb106ed": { op: "bt_append", order: [0, 1, 2], extra: BRAUN, name: "UorXJs.Js.Values::btAppend" },
  "blake3:c3287f5ed06c15120f07afd1414eb3f1dd4e09961f7e567e75d4db2bd07a4d17": { op: "bt_prepend", order: [0, 1, 2], extra: BRAUN, name: "UorXJs.Js.Values::btPrepend" },
  "blake3:0c2d3c2102c52d39dad8ccf071480b7190ef4dec6f86d4b1943a6eb5a1f33a39": { op: "values_in", order: [0, 1, 2, 3], extra: BRAUN, name: "UorXJs.Js.Values::valuesIn" },
  "blake3:3e54e42dc9363943c2d4d65600ced150313851bc97fe6ac99d0276736703d433": { op: "codes_eq", order: [0, 1], name: "UorXJs.Js.Values::codesEq" },
  "blake3:e1eea38237fd12953cd649cdf27aa99d23f3c86810b90799ed6d59827865a651": { op: "walk_chain", order: [0, 1, 2, 3, 4], extra: [...CHAIN, ...DIGITS, ...TUPLE_UNIT_INT, ...["Got.value", "Got.getter", "Got.missing", "Walk.got", "Walk.arrayish"].map((name) => ({ module: "UorXJs.Js.Runtime", name }))], name: "UorXJs.Js.Runtime::walkChain" },
  "blake3:2e94ab370079b061fc8d52a6a99e7f19af134ceb8576ae5adf280bc7fa56b509": { op: "walk_entry", order: [0, 1, 2, 3], extra: [...CHAIN, ...DIGITS, ...TUPLE_UNIT_INT, ...FOUND], name: "UorXJs.Js.Runtime::walkEntry" },
  "blake3:313848f494d07ae88eb61c33a18ae77f35e3965f3f8d43edea0b97a7cc3eba06": { op: "walk_entry_at", order: [0, 1, 2, 3, 4], extra: [...CHAIN, ...TUPLE_UNIT_INT, { module: "UorXCore.Syntax", name: "Value.uninit" }, ...FOUND], name: "UorXJs.Js.Runtime::walkEntryAt" },
  "blake3:d8efae03957a741b5262ae5cb459ec55f25854bfed322a2dd4141993a32e4ff5": { op: "callee_of", order: [0, 1], extra: [...HEAP, ...jsConstants("objectCallField"), { module: "UorXCore.Syntax", name: "Value.closure" }], name: "UorXJs.Js.Runtime::calleeOf" },
  "blake3:d4576c3c18d49b4270516de5b4f46d1eb495edcbfebb9d333fcbf5a7e8770d0b": { op: "number_index", order: [0], extra: jsConstants("signBit", "maxIndexBits", "twoPow52", "exponentBias", "integralExponent"), name: "UorXJs.Js.Runtime::numberIndex" },
  "blake3:057c10dfa27508cfb512f577ee0157460c8418be3df35796794dfc8c7b4c058b": { op: "props_put", order: [0, 1, 2], extra: [...PROP_ENTRY, { field: "negative" }, { module: "UorXCore.Syntax", name: "Value.boolean" }, ...jsConstants("nanBits"), { constant: { module: "UorXJs.Js.Values", name: "natName" } }, { constant: { module: "UorXJs.Js.Runtime", name: "leafName" } }, ...jsConstants("unitBits")], name: "UorXJs.Js.Runtime::propsPut" },
});
// The definitions uor-x's own jets name: a program that calls one whose closure no longer has its pinned digest is
// refused, so a change to one is seen, held to `power`, and pinned again, never run slowly unnoticed.
const JETTED = new Set(Object.values(JETS).map((j) => j.name).filter(Boolean));

/**
 * A model's functions compiled for uor-x's guest, each to a code object of its own (`codeObject`), with the numbering
 * the whole program shares fixed: the functions' order, the constructors' tags and the record fields' numbers. Each
 * function is compiled in its own node, auxiliary and pool spaces, each counted from 0, with every reference into them
 * listed by kind, so a code object is position independent: `relocate` places it at the ends of a guest's tables.
 * Returns `{ functions, entry, session, constructors, fields, records }`: `functions` each function's `{ name,
 * parameters, slots, code }` in table order, `entry` the entry's index, `session` the session's `{ step, initial }`
 * indices or null, `constructors` each constructor's qualified name by its tag, `fields` each record field's name by
 * its number and `records` the numbers of the fields of each structure the program builds, by its qualified name: what
 * a value the guest gives back (a session's state) names. A record value is written with its field numbers and no
 * type (format.json `state`), so its fields are what tell its structure. `fold: false` folds no call (`constantOf`), so
 * every call runs on the guest: an equation's sides are evaluated there (host/equations.mjs).
 */
export function compileProgram(snapshot, { jets = JETS, fold = true } = {}) {
  const program = modelProgram(snapshot);
  if (program.uncovered.length) refuse("guest.uncovered", `the model uses ${program.uncovered.join(", ")}, which is not run yet`);
  const { declared, resolve, constructorName } = program.reach;
  const jetOf = new Map();
  const jetted = (name) => {
    if (!jetOf.has(name)) {
      const { d } = declared.get(name);
      const kinds = [...(d.parameters ?? []).map((p) => p.type?.kind), d.result?.kind];
      const candidate = JETTED.has(name) || (Object.keys(jets).length > 0 && kinds.length > 1 && kinds.every((k) => k === kinds[0] && (k === "bytes" || k === "nat")));
      const jet = candidate ? jets[closureDigest(program.reach, name)] : undefined;
      if (jet !== undefined && (GUEST_PRIMITIVES[jet.op] === undefined || jet.order.length !== d.parameters.length)) refuse("guest.program", `the jet for ${name} names ${jet.op}, which the guest does not run as it is called`);
      jetOf.set(name, jet);
    }
    return jetOf.get(name);
  };

  // A jet's `extra` constants are the model's own values, which the guest's primitive takes, not a computation the
  // program asks for: they are folded even when `fold` is false.
  const valueOf = folding(program.reach);
  const constantOf = fold ? valueOf : () => undefined;
  const session = sessionOf(snapshot, program);
  const order = [program.entry, ...(session ? [session.step, session.initial] : [])];
  const indexOf = new Map(order.map((name, i) => [name, i]));
  const uncovered = new Set();
  const visit = (t, here) => {
    if (Array.isArray(t)) { for (const x of t) visit(x, here); return; }
    if (t === null || typeof t !== "object") return;
    if (t.kind === "call" && constantOf(t, here) !== undefined) return;
    if (t.kind === "call") {
      const name = resolve(here, t.function);
      const jet = jetted(name);
      if (jet !== undefined) {
        for (const a of t.arguments) visit(a, here);
        for (const c of jet.extra ?? []) if (c.apply !== undefined) {
          const applied = resolve(declared.get(name).module, c.apply);
          if (!indexOf.has(applied)) { indexOf.set(applied, order.length); order.push(applied); }
        }
        return;
      }
      if (!indexOf.has(name)) { indexOf.set(name, order.length); order.push(name); }
    }
    if (t.kind === "primitive") {
      if (GUEST_PRIMITIVES[t.operation] === undefined) uncovered.add(`primitive ${t.operation}`);
      else if (resultKind(t) === null) uncovered.add(`primitive ${t.operation} at ${t.result.kind}`);
    }
    for (const value of Object.values(t)) if (value && typeof value === "object") visit(value, here);
  };
  for (let i = 0; i < order.length; i += 1) { const at = declared.get(order[i]); visit(at.d.body, at.module); }
  if (uncovered.size) refuse("guest.uncovered", `the model uses ${[...uncovered].sort().join(", ")}, which the evaluator guest does not run yet`);

  // The numbering every function shares: a model's constructor tags and field numbers, each given when first used.
  const fields = new Map();
  const records = new Map();
  const tags = new Map();
  const fieldId = (name) => { if (!fields.has(name)) fields.set(name, fields.size); return fields.get(name); };
  const tagOf = (name) => {
    if (TAG[name] !== undefined) return TAG[name];
    if (!tags.has(name)) tags.set(name, FIRST_OWN_TAG + tags.size);
    return tags.get(name);
  };

  const functions = order.map((name) => {
    const { d, module: here } = declared.get(name);
    // The function's own spaces: its auxiliary words, each with the kind of reference it is (`REFERENCE`), its
    // nodes, and its pool, each byte string kept once.
    const aux = [];
    const auxRefers = [];
    const nodes = [];
    const pool = [];
    const pooled = new Map();
    const keep = (bytes) => {
      const key = bytes.join(",");
      if (!pooled.has(key)) { pooled.set(key, pool.length); pool.push(...bytes); }
      return pooled.get(key);
    };
    // Auxiliary words, each the kind of reference `refers` names: one for all of them, or one per word.
    const list = (words, refers = "node") => {
      const at = aux.length;
      aux.push(...words);
      auxRefers.push(...words.map((_, i) => (Array.isArray(refers) ? refers[i] : refers)));
      return at;
    };
    // Table entries as auxiliary words, each part the kind of reference `ENTRY_REFERS` gives it.
    const entries = (table, items) => {
      const words = items.flatMap((parts) => entryOf(table, parts));
      return list(words, words.map((_, i) => ENTRY_REFERS[table][i % wordsOf(table)]));
    };
    const emit = (kind, x = 0, y = 0, z = 0) => { nodes.push({ kind, x, y, z }); return nodes.length - 1; };
    // A constant's magnitude, least significant byte first, as many bytes as it has.
    const number = (text) => {
      const value = BigInt(text);
      const bytes = [];
      for (let m = value < 0n ? -value : value; m > 0n; m >>= BYTE) bytes.push(Number(m & BYTE_MASK));
      return emit(KIND.num, keep(bytes), bytes.length, value < 0n ? 1 : 0);
    };
    const constant = (value) => {
      if (typeof value === "bigint") return number(value.toString());
      if (typeof value === "boolean") return emit(KIND.bool, value ? 1 : 0);
      if (typeof value === "string") { const bytes = [...new TextEncoder().encode(value)]; return emit(KIND.string, keep(bytes), bytes.length); }
      const bytes = [...value];
      return emit(KIND.bytes, keep(bytes), bytes.length);
    };
    // A constant definition a jet's `extra` names, `{ module, name }`, as its value: the model's, folded here.
    const constantNamed = (definition, at) => {
      const value = valueOf({ kind: "call", function: definition, arguments: [] }, at);
      return value === undefined ? refuse("guest.program", `${definition.module}::${definition.name}, which a jet takes, is not a constant`) : constant(value);
    };

    // A binder's slot is the first not held by a binder in scope, so a let's body or a branch frees its slots when it
    // ends and the branches of a match share theirs; `slots` is the most any point of the body holds.
    let next = d.parameters.length, slots = next;
    const bind = () => { const slot = next; next += 1; slots = Math.max(slots, next); return slot; };
    const scoped = (compileIn) => { const before = next; const node = compileIn(); next = before; return node; };
    const compile = (t, env) => {
      const go = (x) => compile(x, env);
      switch (t.kind) {
        case "var": return env.has(t.name) ? emit(KIND.var, env.get(t.name)) : refuse("guest.program", `${name} uses ${t.name}, which it does not bind`);
        case "nat": case "integer": return number(t.value);
        case "bytes": { const bytes = [...Buffer.from(t.hex, "hex")]; return emit(KIND.bytes, keep(bytes), bytes.length); }
        case "string": { const bytes = [...new TextEncoder().encode(t.value)]; return emit(KIND.string, keep(bytes), bytes.length); }
        case "bool": return emit(KIND.bool, t.value ? 1 : 0);
        case "unit": return emit(KIND.unit);
        case "nil": return emit(KIND.constructor, TAG["List.nil"], list([]), 0);
        case "cons": { const parts = [go(t.head), go(t.tail)]; return emit(KIND.constructor, TAG["List.cons"], list(parts), 2); }
        case "pair": { const parts = [go(t.left), go(t.right)]; return emit(KIND.constructor, TAG["Prod.mk"], list(parts), 2); }
        case "first": return emit(KIND.first, go(t.value));
        case "second": return emit(KIND.second, go(t.value));
        case "constructor": { const parts = t.arguments.map(go); return emit(KIND.constructor, tagOf(constructorName(here, t.constructor)), list(parts), parts.length); }
        case "record": {
          const parts = t.fields.map((f) => ({ name: fieldId(f.field), value: go(f.value) }));
          records.set(t.type.module ? `${t.type.module}::${t.type.name}` : t.type.name, parts.map((f) => f.name).sort((a, b) => a - b));
          return emit(KIND.record, entries("field", parts), t.fields.length);
        }
        case "project": return emit(KIND.project, fieldId(t.field), go(t.value));
        case "call": {
          const folded = constantOf(t, here);
          if (folded !== undefined) return constant(folded);
          const parts = t.arguments.map(go);
          const callee = resolve(here, t.function), jet = jetted(callee);
          if (jet !== undefined) {
            const extra = (jet.extra ?? []).map((c) => {
              if (c.constant !== undefined) return constantNamed(c.constant, declared.get(callee).module);
              if (c.apply !== undefined) {
                // The arguments compiled again, as nodes of their own: a node read twice would be its slot's last read twice.
                const applied = c.to.map((i) => go(t.arguments[i]));
                return emit(KIND.call, indexOf.get(resolve(declared.get(callee).module, c.apply)), list(applied), applied.length);
              }
              return number(String(c.field !== undefined ? fieldId(c.field) : tagOf(constructorName(declared.get(callee).module, c))));
            });
            const args = [...jet.order.map((i) => parts[i]), ...extra];
            return emit(KIND.primitive, primitiveX(jet.op, "nat"), list(args), args.length);
          }
          return emit(KIND.call, indexOf.get(callee), list(parts), parts.length);
        }
        case "if": return emit(KIND.if, go(t.condition), go(t.then_value), go(t.else_value));
        case "and": case "or": case "add": case "beq": case "ble": case "blt": return emit(KIND[t.kind], go(t.left), go(t.right));
        case "not": return emit(KIND.not, go(t.value));
        case "let": { const value = go(t.value); return scoped(() => { const slot = bind(); return emit(KIND.let, slot, value, compile(t.body, new Map(env).set(t.binder.name, slot))); }); }
        case "match": {
          const scrutinee = go(t.scrutinee);
          const branches = t.branches.map((b) => scoped(() => {
            const scope = new Map(env);
            const taken = b.binders.map((binder) => { const slot = bind(); scope.set(binder, slot); return slot; });
            return { tag: tagOf(constructorName(here, b.constructor)), taken, body: compile(b.body, scope) };
          }));
          const slotLists = branches.map((b) => list(b.taken, "none"));
          return emit(KIND.match, scrutinee, entries("branch", branches.map((b, i) => ({ tag: b.tag, body: b.body, binders: b.taken.length, slots: slotLists[i] }))), branches.length);
        }
        case "primitive": { const parts = t.arguments.map(go); return emit(KIND.primitive, primitiveX(t.operation, resultKind(t)), list(parts), parts.length); }
        default: return refuse("guest.uncovered", `term ${t.kind} is not run by the evaluator guest`);
      }
    };
    const body = compile(d.body, new Map(d.parameters.map((p, i) => [p.name, i])));
    markLastReads(nodes, (at) => aux[at], body);
    return { name, parameters: d.parameters.length, slots, code: codeObject({ parameters: d.parameters.length, slots, body }, { aux, auxRefers, nodes, pool }) };
  });

  for (const [name, jet] of jetOf) {
    if (jet === undefined && JETTED.has(name)) refuse("guest.jet", `${name} is called, but its closure is not the one its jet pins (${closureDigest(program.reach, name)}): hold it to the guest's primitive and pin its digest in JETS`);
  }
  return {
    functions,
    entry: indexOf.get(program.entry),
    session: session ? { step: indexOf.get(session.step), initial: indexOf.get(session.initial) } : null,
    constructors: Object.fromEntries([...Object.entries(TAG), ...tags].map(([n, tag]) => [tag, n])),
    fields: Object.fromEntries([...fields].map(([n, id]) => [id, n])),
    records: Object.fromEntries([...records].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  };
}

// Which of a table entry's words refer into a table (format.json `code.numbers.reference`), by the entry's parts:
// a node's operands by its kind (the rest are slots, tags, field numbers, functions, counts or flags), a match
// branch's body and slot list, and a record field's value.
const NODE_REFERS = Object.freeze({
  num: { x: "pool" }, bytes: { x: "pool" }, string: { x: "pool" },
  constructor: { y: "aux" }, record: { x: "aux" }, project: { y: "node" }, call: { y: "aux" }, primitive: { y: "aux" },
  if: { x: "node", y: "node", z: "node" }, let: { y: "node", z: "node" }, match: { x: "node", y: "aux" },
  and: { x: "node", y: "node" }, or: { x: "node", y: "node" }, add: { x: "node", y: "node" },
  beq: { x: "node", y: "node" }, ble: { x: "node", y: "node" }, blt: { x: "node", y: "node" },
  not: { x: "node" }, first: { x: "node" }, second: { x: "node" },
});
const KIND_NAME = Object.freeze(Object.fromEntries(Object.entries(KIND).map(([name, n]) => [n, name])));
const refersOf = (table, parts) => FORMAT.program.words[table].map((part) => parts[part] ?? "none");
const ENTRY_REFERS = Object.freeze({ branch: refersOf("branch", { body: "node", slots: "aux" }), field: refersOf("field", { value: "node" }) });
for (const kind of Object.keys(NODE_REFERS)) if (KIND[kind] === undefined) throw new Error(`app/guest/format.json has no node kind ${kind}`);

// A code object (format.json `code`): its header's words (the magic, the function's parameters, slots and body node,
// and how many auxiliary words, nodes and pool bytes it has), its auxiliary words, its nodes' words, the reference
// map, then its pool. The map gives each word before it the kind of reference it is (`REFERENCE`, `none` for a word
// that refers to nothing), in as few bits as tell the kinds apart, packed into words from the least significant bit.
const CODE = Object.freeze({ magic: new DataView(magicOf(FORMAT.code).buffer).getUint32(0, true), header: numbered(FORMAT.code.words.header) });
const CODE_HEADER = FORMAT.code.words.header.length;
const REFERENCE = numbered(FORMAT.code.numbers.reference);
const REFERENCE_BITS = Math.ceil(Math.log2(Object.keys(REFERENCE).length));
const REFERENCES_PER_WORD = (BYTE_BITS * WORD) / REFERENCE_BITS;
const REFERENCE_MASK = (1 << REFERENCE_BITS) - 1;
const mapWords = (words) => Math.ceil(words / REFERENCES_PER_WORD);

/** A function's code object, from its entry's parts and its own spaces (`compileProgram`). */
function codeObject({ parameters, slots, body }, { aux, auxRefers, nodes, pool }) {
  const header = FORMAT.code.words.header.map((part) => ({
    magic: CODE.magic, parameters, slots, body, aux: aux.length, nodes: nodes.length, pool: pool.length,
  })[part]);
  const headerRefers = FORMAT.code.words.header.map((part) => (part === "body" ? "node" : "none"));
  const nodeWords = nodes.flatMap((n) => entryOf("node", n));
  const nodeRefers = nodes.flatMap((n) => refersOf("node", NODE_REFERS[KIND_NAME[n.kind]] ?? {}));
  const words = [...header, ...aux, ...nodeWords];
  const refers = [...headerRefers, ...auxRefers, ...nodeRefers];
  const map = new Uint32Array(mapWords(words.length));
  refers.forEach((r, i) => { map[Math.floor(i / REFERENCES_PER_WORD)] |= REFERENCE[r] << (REFERENCE_BITS * (i % REFERENCES_PER_WORD)); });
  const bytes = new Uint8Array(WORD * (words.length + map.length) + pool.length);
  const view = new DataView(bytes.buffer);
  [...words, ...map].forEach((w, i) => view.setUint32(WORD * i, w >>> 0, true));
  bytes.set(pool, WORD * (words.length + map.length));
  return bytes;
}

/**
 * A code object placed in a guest's tables: its words with every reference made absolute, the node references counted
 * from `at.nodes` (the node the code's first node becomes), the auxiliary ones from `at.aux` and the pool ones from
 * `at.pool`. Returns `{ parameters, slots, body, aux, nodes, pool }`: `aux` its auxiliary words, `nodes` its nodes'
 * words (Uint32Arrays) and `pool` its bytes. A code object that is not one is refused.
 */
export function relocate(code, at) {
  const view = new DataView(code.buffer, code.byteOffset, code.byteLength);
  const read = (i) => view.getUint32(WORD * i, true);
  const part = (name) => read(CODE.header[name]);
  if (code.byteLength < WORD * CODE_HEADER || part("magic") !== CODE.magic) refuse("guest.program", "a function's code is not a uor-x code object");
  const counts = { aux: part("aux"), nodes: part("nodes"), pool: part("pool") };
  const words = CODE_HEADER + counts.aux + wordsOf("node") * counts.nodes;
  if (code.byteLength !== WORD * (words + mapWords(words)) + counts.pool) refuse("guest.program", "a function's code object is not as long as its header says");
  const base = { [REFERENCE.none]: 0, [REFERENCE.node]: at.nodes, [REFERENCE.aux]: at.aux, [REFERENCE.pool]: at.pool };
  const out = new Uint32Array(words);
  for (let i = 0; i < words; i += 1) {
    const refers = (read(words + Math.floor(i / REFERENCES_PER_WORD)) >>> (REFERENCE_BITS * (i % REFERENCES_PER_WORD))) & REFERENCE_MASK;
    out[i] = read(i) + base[refers];
  }
  const auxAt = CODE_HEADER;
  const nodesAt = auxAt + counts.aux;
  return {
    parameters: out[CODE.header.parameters], slots: out[CODE.header.slots], body: out[CODE.header.body],
    aux: out.subarray(auxAt, nodesAt), nodes: out.subarray(nodesAt, words),
    pool: code.subarray(WORD * (words + mapWords(words))),
  };
}

/** The sizes of a code object's spaces: `{ aux, nodes, pool }`, its auxiliary words, nodes and pool bytes. */
function codeSizes(code) {
  const view = new DataView(code.buffer, code.byteOffset, code.byteLength);
  const part = (name) => view.getUint32(WORD * CODE.header[name], true);
  return { aux: part("aux"), nodes: part("nodes"), pool: part("pool") };
}

// The header's words: the magic, the number of functions, the entry, where each table starts, the total, and the
// session's step and initial state.
const HEADER = wordsOf("header");

/**
 * A program's bytes: `functions` its function entries' parts (`{ parameters, slots, body, linked }`), `entry` and
 * `session` (`compileProgram`'s), `aux` its auxiliary words, `nodes` its nodes' words and `pool` its bytes.
 */
function programBytes({ functions, entry, session, aux, nodes, pool }) {
  const auxAt = HEADER + wordsOf("function") * functions.length;
  const nodesAt = auxAt + aux.length;
  const poolAt = WORD * (nodesAt + nodes.length);
  const total = poolAt + pool.length;
  // A session's functions, each its index plus one; 0 when the model offers none.
  const sessionWord = (name) => (session ? session[name] + 1 : 0);
  const header = entryOf("header", {
    magic: MAGIC, functions: functions.length, entry, functions_at: HEADER, nodes_at: nodesAt,
    aux_at: auxAt, pool_at: poolAt, total, step: sessionWord("step"), initial: sessionWord("initial"),
  });
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  [...header, ...functions.flatMap((f) => entryOf("function", f)), ...aux, ...nodes].forEach((w, i) => view.setUint32(WORD * i, w >>> 0, true));
  bytes.set(pool, poolAt);
  return bytes;
}

/**
 * The ends of the tables of the program `bytes`, where a guest that runs it puts the next code it links: `{ aux,
 * nodes, pool }`, how many auxiliary words, nodes and pool bytes it holds. The guest names an auxiliary word by its
 * position in the auxiliary table, a node by its position in the node table and a constant's bytes by their offset
 * in the pool, as this program's code does, so a reference into a table is a count of what precedes it there.
 */
export function endsOf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const part = (name) => view.getUint32(WORD * LAYOUT.header[name], true);
  return { aux: part("nodes_at") - part("aux_at"), nodes: (part("pool_at") / WORD - part("nodes_at")) / wordsOf("node"), pool: part("total") - part("pool_at") };
}

/** The ends `at` (`endsOf`) after a code object of `sizes` (`codeSizes`) is placed there. */
const after = (at, sizes) => ({ aux: at.aux + sizes.aux, nodes: at.nodes + sizes.nodes, pool: at.pool + sizes.pool });

/** `codes` placed one after another from the ends `at` (`relocate`): `{ placed, at }`, `at` the ends after them. */
function placeAll(codes, at) {
  const placed = codes.map((code) => { const p = relocate(code, at); at = after(at, codeSizes(code)); return p; });
  return { placed, at };
}
const concat = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

/**
 * A program with every function linked: the code objects `codes` placed one after another, function by function, with
 * the entry `entry` and the session `session` (`compileProgram`'s), as a stock world's guest runs it (every function's
 * `linked` 1). Returns its bytes.
 */
export function encodeProgram({ codes, entry, session }) {
  // Where the tables of a program of as many functions begin: what precedes them is the header and the functions' entries.
  const empty = programBytes({ functions: codes.map(() => ({ parameters: 0, slots: 0, body: 0, linked: LINKED })), entry, session, aux: [], nodes: [], pool: [] });
  const { placed } = placeAll(codes, endsOf(empty));
  return programBytes({
    functions: placed.map((p) => ({ parameters: p.parameters, slots: p.slots, body: p.body, linked: LINKED })), entry, session,
    aux: placed.flatMap((p) => [...p.aux]), nodes: placed.flatMap((p) => [...p.nodes]), pool: concat(placed.map((p) => p.pool)),
  });
}

// A skeleton's pool (format.json `skeleton`): each function's code κ, the raw digest of the hash a κ label names, as
// many bytes as that hash gives. prism-code's `kappa` writes a label as the hash's name, a colon and the digest in hex;
// a label made here from a digest (`labelOf`) is checked to be the one it writes, and the hash's digest to be as many
// bytes as format.json `skeleton.bytes` says, which the guest reads a state's κ by (app/guest/src/state.rs). A trie
// node (host/trie.mjs) and a state's values held elsewhere name κ objects the same way.
export const DIGEST = Object.freeze({ hash: FORMAT.skeleton.digest, of: blake3, bytes: FORMAT.skeleton.bytes });
/** The κ label of the bytes whose raw digest (format.json `skeleton.digest`) is `digest`. */
export const labelOf = (digest) => `${DIGEST.hash}:${Buffer.from(digest.buffer, digest.byteOffset, digest.byteLength).toString("hex")}`;
{
  const probe = new Uint8Array();
  if (labelOf(DIGEST.of(probe)) !== kappa(probe)) throw new Error(`prism-code's κ label is not one of app/guest/format.json skeleton.digest ${DIGEST.hash}`);
  if (DIGEST.of(probe).length !== DIGEST.bytes) throw new Error(`app/guest/format.json skeleton.bytes is ${DIGEST.bytes}, and ${DIGEST.hash} gives ${DIGEST.of(probe).length}`);
}

/**
 * The skeleton program of `compiled` (`compileProgram`), the one an on-demand guest is linked with (format.json
 * `skeleton`): every function's parameters and slots, none of its code (`linked` 0), no auxiliary words or nodes, and as
 * its pool each function's code κ as a raw digest, in function order, so the program, and the digest the guest's state
 * binds to, names all the code, and the host links a function's code by it (`skeletonOf`).
 */
export function skeletonProgram(compiled) {
  const { functions, entry, session } = compiled;
  return programBytes({
    functions: functions.map((f) => ({ parameters: f.parameters, slots: f.slots, body: 0, linked: UNLINKED })), entry, session,
    aux: [], nodes: [], pool: concat(functions.map((f) => DIGEST.of(f.code))),
  });
}

/**
 * What the skeleton program `bytes` (`skeletonProgram`) names: `{ entry, session, codes, ends }`, `entry` and `session`
 * as compileProgram gives them, `codes` each function's code κ label in function order, and `ends` the ends of its
 * tables (`endsOf`), where a guest that runs it links the first code. A program that is not a skeleton is refused.
 */
export function skeletonOf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const part = (name) => view.getUint32(WORD * LAYOUT.header[name], true);
  if (bytes.byteLength < WORD * HEADER || part("magic") !== MAGIC) refuse("guest.program", "a skeleton is not a uor-x program");
  const functions = part("functions");
  const ends = endsOf(bytes);
  if (ends.aux || ends.nodes || ends.pool !== functions * DIGEST.bytes || part("total") !== bytes.byteLength) refuse("guest.program", "a program is not a skeleton of its functions' code");
  const pool = bytes.subarray(part("pool_at"), part("total"));
  // A session's functions are written each as its index plus one, 0 when the model offers none (`programBytes`).
  const session = part("step") ? { step: part("step") - 1, initial: part("initial") - 1 } : null;
  return {
    entry: part("entry"), session, ends,
    codes: Array.from({ length: functions }, (_, i) => labelOf(pool.subarray(i * DIGEST.bytes, (i + 1) * DIGEST.bytes))),
  };
}

// A link patch (format.json `program.link`): its header, its functions' entries, then its auxiliary words, nodes and pool.
const LINK = Object.freeze({ magic: new DataView(magicOf(FORMAT.program.link).buffer).getUint32(0, true), words: FORMAT.program.link.words });
const linkEntry = (table, parts) => LINK.words[table].map((part) => {
  if (parts[part] === undefined) throw new Error(`a link patch's ${table} has no ${part}`);
  return parts[part];
});

/**
 * The link patch that links `functions` (`{ index, code }`, each code object `compileProgram` made) into a guest whose
 * tables end at `at` (`endsOf`): each placed there one after another (`relocate`). Returns `{ bytes, at }`, `at` the
 * ends after it.
 */
export function linkPatch(functions, at) {
  const { placed, at: ends } = placeAll(functions.map((f) => f.code), at);
  const aux = placed.flatMap((p) => [...p.aux]);
  const nodes = placed.flatMap((p) => [...p.nodes]);
  const pool = concat(placed.map((p) => p.pool));
  const words = [
    ...linkEntry("header", { magic: LINK.magic, functions: functions.length, aux: aux.length, nodes: nodes.length / wordsOf("node"), pool: pool.length }),
    ...placed.flatMap((p, i) => linkEntry("function", { index: functions[i].index, parameters: p.parameters, slots: p.slots, body: p.body })),
    ...aux, ...nodes,
  ];
  const bytes = new Uint8Array(WORD * words.length + pool.length);
  const view = new DataView(bytes.buffer);
  words.forEach((w, i) => view.setUint32(WORD * i, w >>> 0, true));
  bytes.set(pool, WORD * words.length);
  return { bytes, at: ends };
}

/**
 * A VAR node's y (format.json `program.numbers.read`): `last` when it is the last read of its slot on every path from
 * it, so the guest moves the value out.
 */
const READ = numbered(FORMAT.program.numbers.read);

/**
 * Mark each VAR node of the body `body` that reads its slot last, on every path the guest's evaluation can take from
 * it, with `READ.last`: nothing reads the slot again before the call returns or a binder writes it. The guest
 * evaluates a node's parts left to right and a deciding node's first part before the rest, so a read is last when its
 * slot is not live after it, walking the body backwards. `nodes` are the program's `{ kind, x, y, z }`, `auxWord` reads
 * an auxiliary word by its position among the auxiliary words. Returns nothing; the nodes are marked in place.
 */
function markLastReads(nodes, auxWord, body) {
  const listed = (start, count, stride = 1) => Array.from({ length: count }, (_, i) => auxWord(start + i * stride));
  const without = (live, slots) => { const out = new Set(live); for (const s of slots) out.delete(s); return out; };
  const union = (sets) => { const out = new Set(); for (const set of sets) for (const s of set) out.add(s); return out; };
  // The slots live before node `i` is evaluated, given those live after it.
  const liveBefore = (i, after) => {
    const { kind, x, y, z } = nodes[i];
    const inOrder = (parts) => parts.reduceRight((live, part) => liveBefore(part, live), after);
    switch (kind) {
      case KIND.var:
        if (!after.has(x)) nodes[i].y = READ.last;
        return union([after, [x]]);
      case KIND.constructor: case KIND.call: case KIND.primitive: return inOrder(listed(y, z));
      case KIND.record: return inOrder(listed(x + LAYOUT.field.value, y, wordsOf("field")));
      case KIND.project: return liveBefore(y, after);
      case KIND.not: case KIND.first: case KIND.second: return liveBefore(x, after);
      case KIND.add: case KIND.beq: case KIND.ble: case KIND.blt: return inOrder([x, y]);
      case KIND.and: case KIND.or: return liveBefore(x, union([after, liveBefore(y, after)]));
      case KIND.if: return liveBefore(x, union([liveBefore(y, after), liveBefore(z, after)]));
      case KIND.let: return liveBefore(y, without(liveBefore(z, after), [x]));
      case KIND.match: {
        const branches = Array.from({ length: z }, (_, b) => {
          const at = y + b * wordsOf("branch");
          const part = (name) => auxWord(at + LAYOUT.branch[name]);
          return without(liveBefore(part("body"), after), listed(part("slots"), part("binders")));
        });
        return liveBefore(x, union(branches));
      }
      default: return after;
    }
  };
  liveBefore(body, new Set());
}

/**
 * The session a model offers (hologram:guest/core-wasm@3), read from its structure: among its application's library
 * roots, the step is a definition from a state and a request (bytes) to the next state and the answer (a pair of the
 * state's type and bytes), and the initial state a definition of no parameters whose result is the step's state type.
 * Returns `{ step, initial }`, qualified names, or null when the model offers no session.
 */
export function sessionOf(snapshot, program) {
  const { declared } = program.reach;
  const definition = (name) => (declared.get(name)?.d?.kind === "definition" ? declared.get(name).d : null);
  // A library root is a Lean name: the Lean name of a module, a dot, the definition's name (the longest module that leads it).
  const named = (lean) => {
    const owners = snapshot.modules.filter((m) => lean.startsWith(`${m.lean_module}.`)).sort((a, b) => b.lean_module.length - a.lean_module.length);
    return owners.length ? `${owners[0].name}::${lean.slice(owners[0].lean_module.length + 1)}` : null;
  };
  const roots = (program.application.libraryRoots ?? []).map(named).filter((n) => n && definition(n));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const step = roots.find((n) => {
    const d = definition(n);
    return d.parameters.length === 2 && d.parameters[1].type.kind === "bytes" && d.result.kind === "product" && same(d.result.left, d.parameters[0].type) && d.result.right.kind === "bytes";
  });
  if (!step) return null;
  const state = definition(step).parameters[0].type;
  const initial = roots.find((n) => definition(n).parameters.length === 0 && same(definition(n).result, state));
  return initial ? { step, initial } : null;
}

// The results a call is folded to: what a NUM, BYTES, STR or BOOL node holds.
const SCALAR = new Set(["nat", "integer", "int", "bytes", "string", "bool", "uint8", "uint16", "uint32", "uint64", "int8", "int16", "int32", "int64"]);
const scalar = (v) => typeof v === "bigint" || typeof v === "boolean" || typeof v === "string" || v instanceof Uint8Array;
const NOT_CONSTANT = Symbol("not constant");

/**
 * `constantOf(call, module)`: the value of a call whose arguments are constants and whose definition's result is
 * a scalar, or undefined. It evaluates as the reference evaluator does (model-eval.mjs: its primitives, its
 * values), on the terms themselves; a term it does not fold (a variable it was not given) leaves the call as it
 * is. Values are kept per call site, so a definition is evaluated once for each argument list it is called with.
 */
function folding({ declared, resolve, constructorName }) {
  const kept = new Map();
  const value = (t, env, here) => {
    const v = (x, e = env) => value(x, e, here);
    switch (t.kind) {
      case "nat": case "integer": return BigInt(t.value);
      case "bytes": return new Uint8Array(Buffer.from(t.hex, "hex"));
      case "string": case "bool": return t.value;
      case "unit": return null;
      case "var": if (!env.has(t.name)) throw NOT_CONSTANT; return env.get(t.name);
      case "nil": return { c: "List.nil", a: [] };
      case "cons": return { c: "List.cons", a: [v(t.head), v(t.tail)] };
      case "pair": return { c: "Prod.mk", a: [v(t.left), v(t.right)] };
      case "first": return v(t.value).a[0];
      case "second": return v(t.value).a[1];
      case "constructor": return { c: constructorName(here, t.constructor), a: t.arguments.map((x) => v(x)) };
      case "record": return { fields: Object.fromEntries(t.fields.map((f) => [f.field, v(f.value)])) };
      case "project": return v(t.value).fields[t.field];
      case "add": return v(t.left) + v(t.right);
      case "beq": return equal(v(t.left), v(t.right));
      case "ble": return v(t.left) <= v(t.right);
      case "blt": return v(t.left) < v(t.right);
      case "not": return !v(t.value);
      case "and": return v(t.left) && v(t.right);
      case "or": return v(t.left) || v(t.right);
      case "if": return v(t.condition) ? v(t.then_value) : v(t.else_value);
      case "let": return v(t.body, new Map(env).set(t.binder.name, v(t.value)));
      case "primitive": return PRIMITIVES[t.operation](t.arguments.map((x) => v(x)), t.result);
      case "call": {
        const target = declared.get(resolve(here, t.function));
        const args = t.arguments.map((x) => v(x));
        return value(target.d.body, new Map(target.d.parameters.map((p, i) => [p.name, args[i]])), target.module);
      }
      case "match": {
        const it = v(t.scrutinee);
        for (const b of t.branches) {
          const name = constructorName(here, b.constructor);
          const bind = (values) => b.binders.reduce((scope, binder, i) => scope.set(binder, values[i]), new Map(env));
          if (typeof it === "bigint") {
            if (name === "Nat.zero" && it === 0n) return v(b.body);
            if (name === "Nat.succ" && it > 0n) return v(b.body, bind([it - 1n]));
          } else if (typeof it === "boolean") {
            if (name === (it ? "Bool.true" : "Bool.false")) return v(b.body);
          } else if (it?.c === name) return v(b.body, bind(it.a));
        }
        throw NOT_CONSTANT;
      }
      default: throw NOT_CONSTANT;
    }
  };
  return (call, here) => {
    if (!kept.has(call)) {
      let found;
      const target = declared.get(resolve(here, call.function));
      if (SCALAR.has(target?.d?.result?.kind)) {
        try {
          const result = value(call, new Map(), here);
          if (scalar(result)) found = result;
        } catch (error) {
          // A call that is not constant here, or deeper than the host's stack can follow, runs on the guest.
          if (error !== NOT_CONSTANT && !(error instanceof RangeError) && !(error instanceof ModelEvalRefused)) throw error;
        }
      }
      kept.set(call, found);
    }
    return kept.get(call);
  };
}
