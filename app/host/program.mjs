// The program uor-x's evaluator guest (app/guest) runs: a model's semantic snapshot as the table of nodes the
// guest reads in place. This is prism-code's `encodeProgram` (model-guest.mjs, at the version package.json pins) with the one change the
// guest makes: an integer constant takes as many bytes as its value needs, so no number is refused for its
// width, and it names the functions of a session (hologram:guest/core-wasm@3), which the guest keeps a state for.
// The program says which guest it is for with its magic, "UEV2".
//
// The layout, word by word: the magic, the number of functions, 0 (the entry, function 0), where the functions start,
// where the nodes start, where the auxiliary words start, where the byte pool starts, the total, and the session's
// step and initial state functions, each its index plus one, 0 when the model offers no session (`sessionOf`); then three words per function
// (parameters, slots, body node), the auxiliary words, four words per node (kind, x, y, z), and the pool. A
// constant is a NUM node whose x is its magnitude's offset in the pool, y its length in bytes (least significant
// first) and z 1 when it is negative. A VAR node's x is its slot, and its y 1 when it is the slot's last read on every
// path from it (`markLastReads`), so the guest moves the value out rather than sharing it.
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
import { kappa } from "prism-code";
import { journey } from "./prism.mjs";

const { closureDigest, JETS: PRISM_JETS, GUEST_PRIMITIVES: PRISM_PRIMITIVES } = await journey("model-guest.mjs");
const { modelProgram, ModelEvalRefused, PRIMITIVES, equal } = await journey("model-eval.mjs");

/** uor-x's evaluator guest: app/guest built by tools/guest.sh, admitted only with this κ. */
export const EVALUATOR = Object.freeze({
  file: new URL("../guest/evaluator.wasm", import.meta.url),
  kappa: "blake3:d8dca2006d6e2eaf62a95faf712cb81391079298139443646e8155e5969fb338",
});

/** The evaluator guest's bytes, admitted only when they have the pinned κ. */
export function evaluatorBytes() {
  const bytes = new Uint8Array(readFileSync(EVALUATOR.file));
  if (kappa(bytes) !== EVALUATOR.kappa) throw new Error(`${EVALUATOR.file.pathname} is not the pinned evaluator guest ${EVALUATOR.kappa}: run tools/guest.sh`);
  return bytes;
}

const MAGIC = 0x32564555; // "UEV2", as app/guest reads it
const KIND = Object.freeze({ var: 0, num: 1, bytes: 2, string: 3, bool: 4, unit: 5, constructor: 6, record: 7, project: 8, call: 9, if: 10, let: 11, match: 12, and: 13, or: 14, not: 15, add: 16, beq: 17, ble: 18, blt: 19, primitive: 20, first: 21, second: 22 });
const TAG = Object.freeze({ "Option.none": 0, "Option.some": 1, "List.nil": 2, "List.cons": 3, "Nat.zero": 4, "Nat.succ": 5, "Bool.false": 6, "Bool.true": 7, "Ordering.lt": 8, "Ordering.eq": 9, "Ordering.gt": 10, "Prod.mk": 11 });
// A model's own constructors are numbered after the ones the guest knows.
const FIRST_OWN_TAG = Object.keys(TAG).length;
const RESULT = Object.freeze({ nat: 0, int: 1, uint8: 2, uint16: 3, uint32: 4, uint64: 5, int8: 6, int16: 7, int32: 8, int64: 9 });
const FIXED_ONLY = new Set(["checked_add", "checked_subtract", "checked_multiply", "checked_negate", "checked_quotient", "checked_convert", "bit_and", "bit_or", "bit_xor", "bit_not", "shift_left", "shift_right"]);
const OPTIONAL = new Set(["checked_add", "checked_subtract", "checked_multiply", "checked_negate", "checked_quotient", "checked_convert", "shift_left", "shift_right"]);
const resultKind = (t) => {
  const kind = (OPTIONAL.has(t.operation) ? (t.result.element ?? t.result.value ?? t.result.argument) : t.result)?.kind;
  if (FIXED_ONLY.has(t.operation)) return RESULT[kind] >= 2 ? kind : null;
  if (t.operation === "quotient" || t.operation === "remainder") return kind === "nat" || kind === "int" ? kind : null;
  if (t.operation === "subtract" || t.operation === "multiply" || t.operation === "negate") return RESULT[kind] === undefined ? null : kind;
  return "nat";
};
const refuse = (code, message) => { throw new ModelEvalRefused(code, message); };

// The guest's primitives: prism-code's, then uor-x's own, numbered on from them.
const OWN_PRIMITIVES = ["power", "bits", "cells_get", "cells_set", "bt_get", "bt_set", "find_body", "float_add", "float_sub", "float_mul", "float_div", "float_round", "pow2", "float_sign", "float_emax", "float_inf", "float_mag", "float_field", "round_ratio", "utf8_units", "key_matches"];
const GUEST_PRIMITIVES = Object.freeze({ ...PRISM_PRIMITIVES, ...Object.fromEntries(OWN_PRIMITIVES.map((name, i) => [name, Object.keys(PRISM_PRIMITIVES).length + i])) });

/**
 * The widths core's IEEE rounding works in, as the model defines them (Float floatPrecision m, floatGuardRoundBits,
 * floatRoundingWidth m, floatQuotientShift m), passed after a float jet's arguments: `{ apply, to }` calls the
 * definition on the jetted call's arguments at `to` (its `m`), so the guest holds none of the model's widths.
 */
const floatWidths = (m) => [
  { apply: { module: "UorXCore.Float", name: "floatPrecision" }, to: [m] },
  { constant: { module: "UorXCore.Float", name: "floatGuardRoundBits" } },
  { apply: { module: "UorXCore.Float", name: "floatRoundingWidth" }, to: [m] },
  { apply: { module: "UorXCore.Float", name: "floatQuotientShift" }, to: [m] },
];
const FLOAT_WIDTHS = floatWidths(1);

/** `extra` entries `{ constant }` naming JavaScript's constants (Js.Constants), each by its name there. */
const jsConstants = (...names) => names.map((name) => ({ constant: { module: "UorXJs.Js.Constants", name } }));
/** The Js.Constants roundRatio reads, in the order the guest's `round_ratio` takes them. */
const BINARY64 = jsConstants("signBit", "infinityBits", "integralExponent", "fractionBits", "integerBits", "twoPow52", "twoPow53", "maxBiasedExponent");
/** The Js.Constants utf8Units reads, in the order the guest's `utf8_units` takes them. */
const UTF8 = jsConstants("asciiLimit", "utf8TwoLead", "utf8ThreeLead", "utf8FourLead", "utf8TwoBytes", "utf8ThreeBytes", "utf8FourBytes", "supplementary", "highSurrogate", "lowSurrogate", "surrogateSpan");

/**
 * The jets the guest runs, by the closure digest of the definition as a κ-root's objects hold it (its calls
 * qualified): prism-code's (one bytes argument, a bytes result), and uor-x's, each with the order its arguments take
 * as the primitive's and the definition it stands for. `power` takes (base, exponent, fuel) and gives base to the
 * low `fuel` bits of exponent, as floatPowBy and powBy do: one squaring per bit, each with one unit of fuel. `bits`
 * takes (value, fuel) and gives how many bits value takes, at most fuel, as floatBits does by halving.
 * `cells_get` and `cells_set` walk core's heap, a Braun tree of cells, as cellsGet and cellsSet do; `extra` names the
 * constructors whose tags the program passes after the arguments (a node, which an empty tree cannot say).
 * `bt_get` and `bt_set` walk JavaScript's arrays and strings, Braun trees of `Value.tuple [value, odd, even]` nodes,
 * as Js.Values btGet and btSet do, one unit of fuel a level; they take the tags of a tuple and of the unit.
 * `find_body` walks a program's bodies for the first with a path, as core's findBody does; it takes the number the
 * program gives the field `path` (an `extra` entry `{ field }`).
 * `float_add`, `float_sub`, `float_mul`, `float_div` and `float_round` are core's IEEE binary arithmetic on bit
 * patterns (Float floatAdd, floatSub, floatMul, floatDiv, floatRound), in the format their `e` and `m` arguments
 * name, read term for term (app/guest/src/float.rs). `pow2` is floatPow2 (and floatUnit, which is it), and
 * `float_sign`, `float_emax`, `float_inf`, `float_mag` and `float_field` the format's constants and fields of the
 * same names.
 * `round_ratio`, `utf8_units` and `key_matches` are JavaScript's pure leaves Js.Number roundRatio (the binary64
 * nearest a ratio), Js.Values utf8Units (UTF-8 bytes as UTF-16 units) and Js.Runtime keyMatches (a property key's
 * comparison with a tuple). The constants their definitions read are passed after the arguments as `extra` entries
 * `{ constant }`, each the model's own value, so the guest holds none of them.
 */
export const JETS = Object.freeze({
  ...Object.fromEntries(Object.entries(PRISM_JETS).map(([digest, op]) => [digest, { op, order: [0] }])),
  "blake3:b5682587d3fcce9a07983aa81a16921c69e118d1384b34d41d585cbedbad2740": { op: "power", order: [0, 2, 1], name: "UorXCore.Float::floatPowBy" },
  "blake3:caa44d2c9595dc24b5435ff4e7f9f07334c15c535c34608d67cc85c045ace64a": { op: "power", order: [1, 2, 0], name: "UorXJs.Js.Number::powBy" },
  "blake3:7fcdfbf5505e5dce69a44b79c08d04c4fad7cb97209a9e1cb3c3d947827fdc3b": { op: "bits", order: [1, 0], name: "UorXCore.Float::floatBits" },
  "blake3:fc2491374a7ba9649f1af97b5fab1b4f882234c796521cf97968425d16843f15": { op: "cells_get", order: [0, 1], name: "UorXCore.Eval::cellsGet" },
  "blake3:a24b9925637bcb10d647565d7c7f9d15b68fb15fb0c09ecdb98e6774370b65d8": { op: "cells_set", order: [0, 1, 2], extra: [{ module: "UorXCore.Syntax", name: "Cells.node" }], name: "UorXCore.Eval::cellsSet" },
  "blake3:e82cd0edbe6b3461f0ff54cf4be561bdd1f3aa8e871a85cf3486c77a9f10adc0": { op: "bt_get", order: [0, 1, 2], extra: [{ module: "UorXCore.Syntax", name: "Value.tuple" }, { module: "UorXCore.Syntax", name: "Value.unit" }], name: "UorXJs.Js.Values::btGet" },
  "blake3:263025126dc173b57fc95e7d975f71b4d64d70716b51f445d95142fad03391fe": { op: "bt_set", order: [0, 1, 2, 3], extra: [{ module: "UorXCore.Syntax", name: "Value.tuple" }, { module: "UorXCore.Syntax", name: "Value.unit" }], name: "UorXJs.Js.Values::btSet" },
  "blake3:2046a9546be5b6fd2572b724c5ef1bea17b65575236ec5c80c52b3044a52071b": { op: "find_body", order: [0, 1], extra: [{ field: "path" }], name: "UorXCore.Eval::findBody" },
  "blake3:3d879717b8e043af348c1eeb37e462c3f4ae6426deeb5f600e77afec9cd5aa0b": { op: "float_add", order: [0, 1, 2, 3], extra: FLOAT_WIDTHS, name: "UorXCore.Float::floatAdd" },
  "blake3:b662bf522b3c6cbf8303129eb4a718de70cb8210483e252cd9bfc263da60906b": { op: "float_sub", order: [0, 1, 2, 3], extra: FLOAT_WIDTHS, name: "UorXCore.Float::floatSub" },
  "blake3:8040de011aabbfdb01a9e9f9f6327e0256bf2ae994d537584d7179b1f0519b14": { op: "float_mul", order: [0, 1, 2, 3], extra: FLOAT_WIDTHS, name: "UorXCore.Float::floatMul" },
  "blake3:04d6f429a5e648e6b28ac5f7df2566abc44c2a94288442403b88aab40b704751": { op: "float_div", order: [0, 1, 2, 3], extra: FLOAT_WIDTHS, name: "UorXCore.Float::floatDiv" },
  "blake3:a758133adea35d94eed91d7941fb69e8b6aa06466262d83b5b7e6642e8e4c82b": { op: "float_round", order: [0, 1, 2, 3, 4, 5, 6], extra: FLOAT_WIDTHS, name: "UorXCore.Float::floatRound" },
  "blake3:d8fa14c84dea3a9754cdcb8906e5004ea78f6706636bfa69b354e449171e32cb": { op: "pow2", order: [0], name: "UorXCore.Float::floatPow2" },
  "blake3:fc55d0f0a6dda3ef65f42b477cf510b8222b06ad00f9472c5ea4c0f6da53fadd": { op: "pow2", order: [0], name: "UorXCore.Float::floatUnit" },
  "blake3:fb0f4b1a8de2a313fe09505a4412213c9819cd8fa4dd1017e4d37af0c58911c6": { op: "float_sign", order: [0, 1], name: "UorXCore.Float::floatSign" },
  "blake3:d75e48db15b3205c7bd46bbf8aaa4923b5e25209c18444fef2a25be6b36d6099": { op: "float_emax", order: [0], name: "UorXCore.Float::floatEmax" },
  "blake3:86b73a1c535b149ef6ae365a4e6d751027ef03876a2d5fc0bd40c232d0dca72b": { op: "float_inf", order: [0, 1], name: "UorXCore.Float::floatInf" },
  "blake3:f1db6f01ed379de126410059c7db8b48eb2fbd95f5b61ecfcc8b51f1e79421a2": { op: "float_mag", order: [0, 1, 2], name: "UorXCore.Float::floatMag" },
  "blake3:44105a46b2d38e195b0fe7f0ab76ef8bc05c347b996e0d620104094171b6f724": { op: "float_field", order: [0, 1, 2], name: "UorXCore.Float::floatField" },
  "blake3:e113efada5d5a4792e4dc4fd9a141080d4f06e34c7277120d1127eb85103de35": { op: "round_ratio", order: [0, 1, 2], extra: BINARY64, name: "UorXJs.Js.Number::roundRatio" },
  "blake3:6e33923291cbfa593384e0cc6a1b7aefa46f0010c928a62797b6e944958ad814": { op: "utf8_units", order: [0, 1, 2], extra: UTF8, name: "UorXJs.Js.Values::utf8Units" },
  "blake3:ff4bf7eed838501cfdfc17351196d7ce16386f72a14fdca5d5fc82834cf26312": { op: "key_matches", order: [0, 1], extra: [{ module: "UorXCore.Syntax", name: "Value.int" }], name: "UorXJs.Js.Runtime::keyMatches" },
});
// The definitions uor-x's own jets name: a program that calls one whose closure no longer has its pinned digest is
// refused, so a change to one is seen, held to `power`, and pinned again, never run slowly unnoticed.
const JETTED = new Set(Object.values(JETS).map((j) => j.name).filter(Boolean));
const BYTE = 8n;
const BYTE_MASK = (1n << BYTE) - 1n;
// The program's words (u32, little-endian, as app/guest reads them), a function's words (parameters, slots, body),
// a node's (kind, x, y, z), and the bits of a primitive node's x that hold the primitive: its low half, below the
// result type.
const WORD = Uint32Array.BYTES_PER_ELEMENT;
const FUNCTION_WORDS = 3;
const NODE_WORDS = 4;
// A record node's words per field (field id, value node) and a match's per branch (tag, body, binders, slot list).
const RECORD_PAIR_WORDS = 2;
const BRANCH_WORDS = 4;
const PRIMITIVE_BITS = 8 * Uint16Array.BYTES_PER_ELEMENT;

/**
 * The program of a model, as uor-x's guest reads it. Returns `{ bytes, functions, nodes, names, constructors, fields }`,
 * `names` the functions' in table order, `constructors` each constructor's qualified name by its tag and `fields` each
 * record field's name by its number: what a value the guest gives back (a session's state) names. `fold: false` folds
 * no call (`constantOf`), so every call runs on the guest: an equation's sides are evaluated there (host/equations.mjs).
 */
export function encodeProgram(snapshot, { jets = JETS, fold = true } = {}) {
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

  // The header's words: the magic, the number of functions, the entry, where each table starts, the total, and the
  // session's step and initial state.
  const HEADER = ["magic", "functions", "entry", "functionsAt", "nodesAt", "auxAt", "poolAt", "total", "step", "initial"].length;
  const auxBase = HEADER + FUNCTION_WORDS * order.length;
  const aux = [];
  const nodes = [];
  const pool = [];
  const pooled = new Map();
  const fields = new Map();
  const tags = new Map();
  const fieldId = (name) => { if (!fields.has(name)) fields.set(name, fields.size); return fields.get(name); };
  const tagOf = (name) => {
    if (TAG[name] !== undefined) return TAG[name];
    if (!tags.has(name)) tags.set(name, FIRST_OWN_TAG + tags.size);
    return tags.get(name);
  };
  const keep = (bytes) => {
    const key = bytes.join(",");
    if (!pooled.has(key)) { pooled.set(key, pool.length); pool.push(...bytes); }
    return pooled.get(key);
  };
  const list = (words) => { const at = auxBase + aux.length; aux.push(...words); return at; };
  const emit = (kind, x = 0, y = 0, z = 0) => { nodes.push([kind, x, y, z]); return nodes.length - 1; };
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
  const constantNamed = (definition, here) => {
    const value = valueOf({ kind: "call", function: definition, arguments: [] }, here);
    return value === undefined ? refuse("guest.program", `${definition.module}::${definition.name}, which a jet takes, is not a constant`) : constant(value);
  };

  const functions = order.map((name) => {
    const { d, module: here } = declared.get(name);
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
        case "record": { const pairs = t.fields.flatMap((f) => [fieldId(f.field), go(f.value)]); return emit(KIND.record, list(pairs), t.fields.length); }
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
            return emit(KIND.primitive, GUEST_PRIMITIVES[jet.op] | (RESULT.nat << PRIMITIVE_BITS), list(args), args.length);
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
          const slotLists = branches.map((b) => list(b.taken));
          return emit(KIND.match, scrutinee, list(branches.flatMap((b, i) => [b.tag, b.body, b.taken.length, slotLists[i]])), branches.length);
        }
        case "primitive": { const parts = t.arguments.map(go); return emit(KIND.primitive, GUEST_PRIMITIVES[t.operation] | (RESULT[resultKind(t)] << PRIMITIVE_BITS), list(parts), parts.length); }
        default: return refuse("guest.uncovered", `term ${t.kind} is not run by the evaluator guest`);
      }
    };
    const body = compile(d.body, new Map(d.parameters.map((p, i) => [p.name, i])));
    markLastReads(nodes, (at) => aux[at - auxBase], body);
    return [d.parameters.length, slots, body];
  });

  for (const [name, jet] of jetOf) {
    if (jet === undefined && JETTED.has(name)) refuse("guest.jet", `${name} is called, but its closure is not the one its jet pins (${closureDigest(program.reach, name)}): hold it to the guest's primitive and pin its digest in JETS`);
  }
  const nodesAt = auxBase + aux.length;
  const poolAt = WORD * (nodesAt + NODE_WORDS * nodes.length);
  const total = poolAt + pool.length;
  const sessionWords = session ? [indexOf.get(session.step) + 1, indexOf.get(session.initial) + 1] : [0, 0];
  const words = [MAGIC, order.length, 0, HEADER, nodesAt, auxBase, poolAt, total, ...sessionWords, ...functions.flat(), ...aux, ...nodes.flat()];
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  words.forEach((w, i) => view.setUint32(WORD * i, w >>> 0, true));
  bytes.set(pool, poolAt);
  const constructors = Object.fromEntries([...Object.entries(TAG), ...tags].map(([name, tag]) => [tag, name]));
  const fieldNames = Object.fromEntries([...fields].map(([name, id]) => [id, name]));
  return { bytes, functions: order.length, nodes: nodes.length, names: order, session, constructors, fields: fieldNames };
}

/** A VAR node's y when it is the last read of its slot on every path from it: the guest moves the value out. */
const LAST_READ = 1;

/**
 * Mark each VAR node of the body `body` that reads its slot last, on every path the guest's evaluation can take from
 * it, with `LAST_READ`: nothing reads the slot again before the call returns or a binder writes it. The guest
 * evaluates a node's parts left to right and a deciding node's first part before the rest, so a read is last when its
 * slot is not live after it, walking the body backwards. `nodes` are the program's `[kind, x, y, z]`, `auxWord` reads
 * an auxiliary word by its index in the program. Returns nothing; the nodes are marked in place.
 */
function markLastReads(nodes, auxWord, body) {
  const listed = (start, count, stride = 1) => Array.from({ length: count }, (_, i) => auxWord(start + i * stride));
  const without = (live, slots) => { const out = new Set(live); for (const s of slots) out.delete(s); return out; };
  const union = (sets) => { const out = new Set(); for (const set of sets) for (const s of set) out.add(s); return out; };
  // The slots live before node `i` is evaluated, given those live after it.
  const liveBefore = (i, after) => {
    const [kind, x, y, z] = nodes[i];
    const inOrder = (parts) => parts.reduceRight((live, part) => liveBefore(part, live), after);
    switch (kind) {
      case KIND.var:
        if (!after.has(x)) nodes[i][2] = LAST_READ;
        return union([after, [x]]);
      case KIND.constructor: case KIND.call: case KIND.primitive: return inOrder(listed(y, z));
      case KIND.record: return inOrder(listed(x + 1, y, RECORD_PAIR_WORDS));
      case KIND.project: return liveBefore(y, after);
      case KIND.not: case KIND.first: case KIND.second: return liveBefore(x, after);
      case KIND.add: case KIND.beq: case KIND.ble: case KIND.blt: return inOrder([x, y]);
      case KIND.and: case KIND.or: return liveBefore(x, union([after, liveBefore(y, after)]));
      case KIND.if: return liveBefore(x, union([liveBefore(y, after), liveBefore(z, after)]));
      case KIND.let: return liveBefore(y, without(liveBefore(z, after), [x]));
      case KIND.match: {
        const branches = Array.from({ length: z }, (_, b) => listed(y + b * BRANCH_WORDS, BRANCH_WORDS));
        return liveBefore(x, union(branches.map(([, branchBody, binders, slotsAt]) => without(liveBefore(branchBody, after), listed(slotsAt, binders)))));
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
