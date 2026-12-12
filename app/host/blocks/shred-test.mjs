#!/usr/bin/env node
// Structured values as columns (host/blocks/shred.mjs) checked, types read from LexLean's snapshots of lanes and of
// facets (which takes in core and base): round trips of every kind of type, lanes' Rule::Cell, Rule::State and Rule::Rule, a recursive type's
// node table in post-order with dense arguments, empty lists and no values, values a million deep; the same κ laid
// into arenas at three units and kept in a κ store; refusals of columns that are not the canonical form (permuted,
// shared and forward nodes among them); entries linear in the values; and the size beside host/packed.mjs's LEB128
// packing for the values it can pack.
//
//   node app/host/blocks/shred-test.mjs
//
// Needs LexLean (tools/lx.sh); elan's toolchains are put on PATH when they are installed where elan puts them.
// Exits 1 when any check fails.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { kappa } from "prism-code";
import { snapshot } from "../model.mjs";
import { packer } from "../packed.mjs";
import { journey } from "../prism.mjs";
import { column, elementsOf, getChannels, manifestOf, putChannels } from "./content.mjs";
import { Arena } from "./channel.mjs";
import { contentBytes, kappaOf, shred, typeOf, unshred } from "./shred.mjs";

const { equal } = await journey("model-eval.mjs");

let failures = 0;
function check(ok, what) {
  if (!ok) {
    failures++;
    console.log(`FAIL ${what}`);
  }
}
const refuses = (f) => {
  try {
    f();
    return false;
  } catch {
    return true;
  }
};

// elan's own default home (ELAN_HOME unset): its bin holds the lean and lake that LexLean runs.
const ELAN_BIN = join(process.env.ELAN_HOME ?? join(homedir(), ".elan"), "bin");
if (existsSync(ELAN_BIN)) process.env.PATH = `${ELAN_BIN}${delimiter}${process.env.PATH}`;
const lanes = snapshot("lanes");
const type = (member, args) => typeOf(lanes, member, args);
// core's types (and base's) from the snapshot of facets, which imports both as packages: lanes imports base alone.
const facets = snapshot("facets");
const coreType = (member, args) => typeOf(facets, member, args);

// Values as the reference evaluator holds them.
const NIL = { c: "List.nil", a: [] };
const list = (...items) => items.reduceRight((tail, head) => ({ c: "List.cons", a: [head, tail] }), NIL);
const none = { c: "Option.none", a: [] };
const some = (v) => ({ c: "Option.some", a: [v] });
const record = (fields) => ({ fields });
const ctor = (module) => (name, ...a) => ({ c: `${module}::${name}`, a });
const R = ctor("Rule");
const S = ctor("UorXCore.Syntax");
const nats = (...xs) => list(...xs.map(BigInt));

// lanes' types grow fields as the rule language does; a hand-written value states the fields its checks read, and
// `fill` gives every other field the type's zero, so these values follow the type as the snapshot gives it.
function zeroOf(n) {
  switch (n.kind) {
    case "nat": case "int": case "fixed": return 0n;
    case "bool": return false;
    case "string": return "";
    case "bytes": return new Uint8Array(0);
    case "unit": return null;
    case "record": return { fields: Object.fromEntries(n.fields.map((f) => [f.field, zeroOf(f.node)])) };
    case "product": return { c: "Prod.mk", a: [zeroOf(n.left), zeroOf(n.right)] };
    case "sum": { const arm = n.arms.find((a) => !a.args.some((x) => x.refs)) ?? n.arms[0]; return { c: arm.c, a: arm.args.map(zeroOf) }; }
    case "list": return NIL;
    case "table": return zeroOf(n.nodes);
    case "ref": return zeroOf(n.table.nodes);
  }
  throw new Error(`no zero for a ${n.kind}`);
}
function fillNode(n, v) {
  switch (n.kind) {
    case "record": return { fields: Object.fromEntries(n.fields.map((f) => [f.field, f.field in v.fields ? fillNode(f.node, v.fields[f.field]) : zeroOf(f.node)])) };
    case "product": return { c: v.c, a: [fillNode(n.left, v.a[0]), fillNode(n.right, v.a[1])] };
    case "sum": { const arm = n.arms[n.byName.get(v.c)]; return arm ? { c: v.c, a: v.a.map((x, i) => fillNode(arm.args[i], x)) } : v; }
    case "list": {
      const items = [];
      for (let at = v; at.c === "List.cons"; at = at.a[1]) items.push(fillNode(n.element, at.a[0]));
      return list(...items);
    }
    case "table": return fillNode(n.nodes, v);
    case "ref": return fillNode(n.table.nodes, v);
    default: return v;
  }
}
const fill = (member, v) => fillNode(type(member).shape.tree, v);

// The units: 16 (wasm v128), 64 (a cache line), 8192 (larger than any channel here).
const UNITS = [16, 64, 8192];
const held = new Map();
const store = {
  put(bytes) {
    const label = kappa(bytes);
    held.set(label, bytes.slice());
    return label;
  },
  get: (label) => held.get(label),
};

/** Shred, unshred and compare; the same κ and values from arenas at every unit and from a κ store. */
function roundTrip(what, t, values) {
  const columns = shred(t, values);
  const same = (back) => back.length === values.length && back.every((v, i) => equal(v, values[i]));
  check(same(unshred(t, columns, values.length)), `${what}: round trip`);
  const k = manifestOf(columns).kappa;
  check(kappaOf(t, values) === k, `${what}: kappaOf is the manifest's κ`);
  for (const unit of UNITS) {
    const { channels } = Arena.lay(columns, unit);
    check(manifestOf(channels).kappa === k, `${what}: the same κ at unit ${unit}`);
    check(same(unshred(t, channels, values.length)), `${what}: round trip from an arena at unit ${unit}`);
  }
  const label = putChannels(store, columns);
  check(label === k && same(unshred(t, getChannels(store, label), values.length)), `${what}: round trip through a κ store`);
  // No values: every column empty.
  const empty = shred(t, []);
  check(Object.keys(empty).length === 0 && unshred(t, empty, 0).length === 0, `${what}: no values, no columns`);
  // Every column it gives has content; one with none is left out, and given is refused.
  check(Object.values(columns).every((c) => contentBytes({ c }) > 0), `${what}: no column without content`);
  return columns;
}
const bitsOf = (columns, name) => columns[name].type.bits;
const read = (columns, name) => Array.from(elementsOf(columns[name]), Number);
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---- Scalars.

const NAT = { kind: "nat" };
const STRING = { kind: "string" };
const nat = roundTrip("Nat", type(NAT), [0n, 1n, 255n, 256n, 2n ** 70n]);
check(bitsOf(nat, "value") === 71, "Nat: bits are the largest element's bit length");
const zeros = roundTrip("Nat all zero", type(NAT), [0n, 0n, 0n]);
check(Object.keys(zeros).length === 0, "Nat: all zero takes 0 bits, so its column is left out");
check(refuses(() => unshred(type(NAT), { value: column({ bits: 0 }, [0n, 0n, 0n]) }, 3)), "a column with no content is refused when given");
const ints = roundTrip("Int", type({ kind: "int" }), [0n, -1n, 5n, -(2n ** 64n), 2n ** 64n]);
check(sameList(read(ints, "negative"), [0, 1, 0, 1, 0]) && bitsOf(ints, "magnitude") === 65, "Int: negative and magnitude");
roundTrip("Bool", type({ kind: "bool" }), [true, false, true]);
roundTrip("String", type(STRING), ["", "lane", "", "κ"]);
roundTrip("Bytes", type({ kind: "bytes" }), [new Uint8Array([0, 255]), new Uint8Array(0)]);
roundTrip("Unit", type({ kind: "unit" }), [null, null]);
const int8 = roundTrip("Int8", type({ kind: "int8" }), [-128n, 127n, 0n, -1n]);
check(Object.keys(int8).join() === "value" && bitsOf(int8, "value") === 8 && sameList(read(int8, "value"), [128, 127, 0, 255]), "Int8: two's complement bytes");
roundTrip("UInt64", type({ kind: "uint64" }), [2n ** 64n - 1n, 0n]);
check(refuses(() => shred(type({ kind: "uint8" }), [256n])), "UInt8 refuses 256");
check(refuses(() => shred(type(NAT), [-1n])), "Nat refuses -1");
check(refuses(() => shred(type(NAT), [1])), "Nat refuses a number");

// ---- Structures, choices, pairs, lists.

roundTrip("Rule::Arm", type("Rule::Arm"), [record({ value: 3n, target: 1n }), record({ value: 0n, target: 9n })]);
roundTrip("UorXBase.Bits::Signed", coreType("UorXBase.Bits::Signed"), [record({ negative: true, magnitude: 7n })]);
roundTrip("UorXCore.Syntax::Span", coreType("UorXCore.Syntax::Span"), [record({ file: "a.rs", line: 1n, column: 2n }), record({ file: "", line: 0n, column: 0n })]);
const options = roundTrip("Option String", type({ kind: "option", value: STRING }), [none, some("a"), some(""), none]);
check(sameList(read(options, "tag"), [0, 1, 1, 0]) && bitsOf(options, "tag") === 1, "Option: tag in declaration order");
check(sameList(elementsOf(options["some.0"]).map((b) => b.length), [0, 1, 0, 0]), "Option: none holds the empty string");
roundTrip("Result", type({ kind: "result", ok: NAT, error: STRING }), [{ c: "Result.ok", a: [4n] }, { c: "Result.error", a: ["no"] }]);
const orders = roundTrip("Ordering", type({ kind: "ordering" }), ["lt", "eq", "gt"].map((c) => ({ c: `Ordering.${c}`, a: [] })));
check(bitsOf(orders, "tag") === 2, "Ordering: 3 constructors take 2 bits");
roundTrip("Pair", type({ kind: "product", left: NAT, right: STRING }), [{ c: "Prod.mk", a: [1n, "x"] }]);
const lists = roundTrip("List Nat", type({ kind: "list", element: NAT }), [nats(), nats(1, 2), nats(), nats(3)]);
check(sameList(read(lists, "ends"), [0, 2, 2, 3]) && sameList(read(lists, "element"), [1, 2, 3]), "List: ends and elements concatenated");
roundTrip("List Nat all empty", type({ kind: "list", element: NAT }), [nats(), nats()]);
const nested = roundTrip("List (List Nat)", type({ kind: "list", element: { kind: "list", element: NAT } }), [list(nats(1), nats(), nats(2, 3)), list(), list(nats())]);
check(sameList(read(nested, "ends"), [3, 3, 4]) && sameList(read(nested, "element/ends"), [1, 1, 3, 3]), "nested lists: each level's ends");
roundTrip("List (Option Nat)", type({ kind: "list", element: { kind: "option", value: NAT } }), [list(some(1n), none), list(none)]);
const ty = roundTrip("Rule::Ty", type("Rule::Ty"), [R("Ty.integer", 32n, true), R("Ty.boolean"), R("Ty.float", 8n, 23n), R("Ty.address", 64n)]);
check(sameList(read(ty, "integer.0"), [32, 0, 0, 0]) && sameList(read(ty, "float.1"), [0, 0, 23, 0]), "a choice: other constructors' lanes hold zero");
check(refuses(() => shred(type("Rule::Ty"), [R("Ty.nothing")])), "a choice refuses a constructor it lacks");
check(refuses(() => shred(type("Rule::Arm"), [record({ value: 1n })])), "a structure refuses a missing field");
check(refuses(() => typeOf(lanes, "Rule::Nothing")), "typeOf refuses a type the snapshot lacks");

// ---- A recursive type: core's Value (through List Value and Value itself) and its heap's Braun tree, Cells.

const VALUES = [
  S("Value.int", 32n, true, 5n),
  S("Value.tuple", list(S("Value.boolean", true), S("Value.reference", S("Value.unit")))),
  S("Value.text", "κ"),
  S("Value.adt", "Some", record({ negative: false, magnitude: 1n }), list(S("Value.tuple", list()))),
];
const values = roundTrip("UorXCore.Syntax::Value", coreType("UorXCore.Syntax::Value"), VALUES);
// Post-order, left to right, values in order: 0 int; 1 boolean, 2 unit, 3 reference, 4 tuple; 5 text; 6 tuple, 7 adt.
check(sameList(read(values, "node"), [0, 4, 5, 7]), "recursive: values hold their node's index");
check(sameList(read(values, "nodes/tag"), [0, 1, 3, 7, 4, 10, 4, 5]), "recursive: nodes in post-order");
check(sameList(read(values, "nodes/reference.0"), [2]) && sameList(read(values, "nodes/tuple.0/ends"), [2, 2]) && sameList(read(values, "nodes/tuple.0/element"), [1, 3]), "recursive: nodes' arguments are dense, occurrences index the table");
const leafCell = (v) => S("Cells.node", v, S("Cells.empty"), S("Cells.empty"));
roundTrip("UorXCore.Syntax::Cells", coreType("UorXCore.Syntax::Cells"), [S("Cells.empty"), S("Cells.node", S("Value.unit"), leafCell(S("Value.character", 97n)), S("Cells.empty"))]);

// Non-canonical tables are refused: a forward reference, a shared node, a permuted table that would read back the
// same values.
const valueType = coreType("UorXCore.Syntax::Value");
const altered = (vs, changes) => () => unshred(valueType, { ...shred(valueType, vs), ...changes }, vs.length);
check(refuses(altered(VALUES, { "nodes/reference.0": column({ bits: 3 }, [4]) })), "recursive: a node that refers to a later node is refused");
const twoUnits = [S("Value.tuple", list(S("Value.unit"), S("Value.unit")))];
check(!refuses(altered(twoUnits, {})) && refuses(altered(twoUnits, { "nodes/tuple.0/element": column({ bits: 1 }, [1, 1]) })), "recursive: a shared node is refused");
const twoInts = [S("Value.int", 8n, false, 1n), S("Value.int", 16n, true, 2n)];
const ints2 = shred(valueType, twoInts);
const swapped = Object.fromEntries(["node", "nodes/int.0", "nodes/int.1", "nodes/int.2"].map((name) => [name, column(ints2[name].type, Array.from(elementsOf(ints2[name])).reverse())]));
check(sameList(read(swapped, "node"), [1, 0]) && refuses(altered(twoInts, swapped)), "recursive: a permuted node table is refused, though it reads back the same values");
check(refuses(() => unshred(type(STRING), { value: column({ variable: true }, [new Uint8Array([0xff])]) }, 1)), "a String column that is not UTF-8 is refused");

// Depth is not recursion: a Cells spine and a Rule chain a million deep (shred and unshred keep their own stacks).
const DEPTH = 1_000_000;
const deep = (what, t, build, below) => {
  let v = build.leaf;
  for (let i = 0; i < DEPTH; i++) v = build.wrap(v);
  const columns = shred(t, [v]);
  const back = unshred(t, columns, 1)[0];
  let depth = 0;
  for (let at = back; below(at); at = below(at)) depth++;
  check(depth === DEPTH && kappaOf(t, [back]) === manifestOf(columns).kappa, `${what}: ${DEPTH} deep round trip`);
};
deep("UorXCore.Syntax::Cells", coreType("UorXCore.Syntax::Cells"), { leaf: S("Cells.empty"), wrap: (c) => S("Cells.node", S("Value.unit"), c, S("Cells.empty")) }, (c) => (c.a.length ? c.a[1] : null));

// ---- lanes: a channel of cells, session state, and a rule.

const W = (n) => R("Value.word", BigInt(n));
const U32 = R("Ty.integer", 32n, false);
const reg = (n) => R("Operand.register", BigInt(n));
const kernel = fill("Rule::Kernel", record({
  functions: list(record({ blocks: list(
    record({
      statements: list(
        R("Stmt.binary", 2n, R("Op2.add"), U32, reg(0), R("Operand.constant", W(1))),
        R("Stmt.lookup", 3n, list(W(10), W(20)), R("Operand.lane")),
        R("Stmt.store", U32, reg(3), reg(2)),
      ),
      terminator: R("Term.switch", reg(2), list(record({ value: 0n, target: 1n })), 1n),
    }),
    record({ statements: list(), terminator: R("Term.effect", "uor.load", list(reg(2)), 4n, 0n) }),
  ) })),
  entry: 0n,
}));
const frame = record({ registers: list(W(7)), result: 1n, next: 2n, unwind: R("Unwind.cleanup", 3n) });
const states = [
  record({ index: 0n, block: 0n, registers: list(W(1), R("Value.pointer", 0n, 8n)), stack: list(), memory: list(record({ bytes: list(R("Byte.plain", 255n)) })), top: 0n, raising: none, status: R("Status.running") }),
  record({ index: 1n, block: 1n, registers: list(), stack: list(frame, frame), memory: list(record({ bytes: list(R("Byte.piece", 0n, 4n, 1n)) }), record({})), top: 2n, raising: some(W(9)), status: R("Status.waiting", "uor.load", list(W(5)), 2n, 0n) }),
  record({ index: 2n, block: 0n, registers: list(W(0)), stack: list(), memory: list(), top: 0n, raising: none, status: R("Status.done", R("Outcome.faulted", R("Fault.outOfBounds"))) }),
].map((v) => fill("Rule::State", v));
roundTrip("Rule::State", type("Rule::State"), states);
const cells = [R("Cell.outcome", R("Outcome.ok", W(42))), ...states.map((s) => R("Cell.lane", s)), R("Cell.outcome", R("Outcome.raised", W(0)))].map((v) => fill("Rule::Cell", v));
const channel = roundTrip("Rule::Cell", type("Rule::Cell"), cells);
check(sameList(read(channel, "lane.0/index"), [0, 0, 1, 2, 0]), "Rule::Cell: a state's index stands at its own lane");
const rules = [
  R("Rule.compose", R("Rule.start", kernel, nats(0, 1)), R("Rule.foldN", 4n, kernel, 0n)),
  R("Rule.coproduct", 0n, R("Rule.settle", 0n), R("Rule.product", R("Rule.columns", nats(2)), R("Rule.firstAdmit", R("Rule.permute", 0n, R("IndexMap.affine", 3n, 1n))))),
  R("Rule.treeFold", R("Op2.add"), U32, 1n),
].map((v) => fill("Rule::Rule", v));
const rule = roundTrip("Rule::Rule", type("Rule::Rule"), rules);
check(rule["node"].count === 3 && rule["nodes/tag"].count === 10, "Rule::Rule: one node per rule term");
check(rule["nodes/start.0/functions/ends"].count === 1 && rule["nodes/foldN.1/functions/element/blocks/ends"].count === 1, "Rule::Rule: a kernel argument costs nothing for other constructors");
check(!("nodes/start.0/entry" in rule), "Rule::Rule: a kernel entry of 0 has no column");
const COMPOSE = "Rule::Rule.compose";
deep("Rule::Rule", type("Rule::Rule"), { leaf: R("Rule.settle", 0n), wrap: (r) => R("Rule.compose", r, R("Rule.settle", 1n)) }, (r) => (r.c === COMPOSE ? r.a[0] : null));
roundTrip("List Rule::Cell", type({ kind: "list", element: type("Rule::Cell").type }), [list(...cells), list(), list(cells[0])]);

// ---- Refusals of columns that are not the form.

const cellType = type("Rule::Cell");
const cellColumns = () => shred(cellType, cells);
check(refuses(() => { const c = cellColumns(); delete c.tag; unshred(cellType, c, cells.length); }), "refuses a missing column of bits (it holds no entries)");
check(refuses(() => unshred(cellType, { ...cellColumns(), more: column({ bits: 1 }, []) }, cells.length)), "refuses an extra column");
check(refuses(() => unshred(cellType, { ...cellColumns(), "lane.0/index": column({ bits: 8 }, [0, 0, 1, 2, 0]) }, cells.length)), "refuses a Nat column wider than its largest element");
check(refuses(() => unshred(cellType, { ...cellColumns(), "lane.0/index": column({ bits: 2 }, [3, 0, 1, 2, 0]) }, cells.length)), "refuses a non-zero entry where another constructor stands");
check(refuses(() => unshred(cellType, cellColumns(), cells.length + 1)), "refuses another count of values");

// ---- Size beside host/packed.mjs's LEB128 packing, for the values it packs (core's types and primitives).

const termNames = new Map();
for (const m of [...lanes.modules, ...facets.modules])
  for (const d of m.linked_ir.semantic.declarations)
    if (d.kind === "inductive") for (const c of d.constructors) termNames.set(`${m.name}::${d.name}.${c.name}`, `${d.name}.${c.name}`);
for (const c of [none, some(null)]) termNames.set(c.c, c.c);
const term = (v) => {
  if (typeof v === "bigint") return { kind: "nat", value: String(v) };
  if (typeof v === "boolean") return { kind: "bool", value: v };
  if (typeof v === "string") return { kind: "string", value: v };
  if (v.fields) return { kind: "record", fields: Object.entries(v.fields).map(([field, x]) => ({ field, value: term(x) })) };
  if (v.c === "List.nil") return { kind: "nil" };
  if (v.c === "List.cons") return { kind: "cons", head: term(v.a[0]), tail: term(v.a[1]) };
  return { kind: "constructor", constructor: { name: termNames.get(v.c) }, arguments: v.a.map(term) };
};
const { pack } = packer();
const sizes = (what, t, vs) => {
  const columns = shred(t, vs);
  // packed.json lays out app's types only: lanes' own types have no packing.
  let packed = 0;
  try {
    for (const v of vs) packed += pack(term(v), t.type).length;
  } catch {
    packed = "-";
  }
  const manifest = manifestOf(columns).bytes.length;
  console.log(`${what.padEnd(34)} n=${String(vs.length).padStart(5)}  packed ${String(packed).padStart(7)} B   columns ${String(contentBytes(columns)).padStart(7)} B in ${String(Object.keys(columns).length).padStart(3)} columns + manifest ${manifest} B`);
};
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const LANES = 1000;
console.log("size beside packed.mjs (content bytes; the manifest is one κ object beside them):");
sizes("List Nat, small", type({ kind: "list", element: NAT }), many(LANES, (i) => nats(i % 7, i % 3)));
sizes("Nat, up to 2^40", type(NAT), many(LANES, (i) => BigInt(i) ** 4n));
sizes("String", type(STRING), many(LANES, (i) => `lane ${i}`));
sizes("Option Nat", type({ kind: "option", value: NAT }), many(LANES, (i) => (i % 2 ? some(BigInt(i)) : none)));
sizes("UorXCore.Syntax::Span", coreType("UorXCore.Syntax::Span"), many(LANES, (i) => record({ file: "src/lib.rs", line: BigInt(i), column: BigInt(i % 80) })));
sizes("UorXCore.Syntax::Value (mixed)", coreType("UorXCore.Syntax::Value"), many(LANES, (i) => VALUES[i % VALUES.length]));
sizes("UorXCore.Syntax::Value (int)", coreType("UorXCore.Syntax::Value"), many(LANES, (i) => S("Value.int", 32n, true, BigInt(i))));
sizes("UorXCore.Syntax::Cells", coreType("UorXCore.Syntax::Cells"), many(LANES, (i) => leafCell(S("Value.int", 64n, false, BigInt(i)))));
sizes("Rule::Cell", cellType, many(LANES, (i) => cells[i % cells.length]));
sizes("Rule::Rule", type("Rule::Rule"), many(LANES, (i) => rules[i % rules.length]));

// ---- Cost: the entries written are linear in the values (checked: four times the values, four times the entries,
// in Rule::Rule's node table too); the time is printed, not checked, since a timing is not a fact about the code.

const entries = (columns) => Object.values(columns).reduce((sum, c) => sum + (c.type.variable ? c.count + c.data.count : c.count), 0);
for (const [what, t, base] of [["Rule::Cell", cellType, cells], ["Rule::Rule", type("Rule::Rule"), rules]]) {
  const counted = [LANES, 4 * LANES].map((n) => {
    const vs = many(n * base.length, (i) => base[i % base.length]);
    const t0 = performance.now();
    const columns = shred(t, vs);
    const t1 = performance.now();
    unshred(t, columns, vs.length);
    const t2 = performance.now();
    console.log(`${what} n=${vs.length}: shred ${(t1 - t0).toFixed(1)} ms, unshred ${(t2 - t1).toFixed(1)} ms, ${entries(columns)} entries`);
    return entries(columns);
  });
  check(counted[1] === 4 * counted[0], `${what}: four times the values write four times the entries`);
}

console.log(failures === 0 ? "shred: all checks pass" : `shred: ${failures} checks fail`);
process.exit(failures === 0 ? 0 : 1);
