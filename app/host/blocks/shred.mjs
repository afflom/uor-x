// Structured values as columns (docs/completeness.md B4, B6): a list of n values of one LexLean type is shredded into a
// tree of columns, struct of arrays, every leaf a content.mjs column; unshred gives the values back exactly. The
// leaves, named by their path joined with "/", are a channel set, so the values' κ is the channel manifest's κ
// (content.mjs manifestOf, putChannels), and nothing about lanes, widths or blocks enters it. Checkpoints and session
// state (lanes' `List Rule::State`, a channel of `Rule::Cell`s) are stored, laid into arenas and moved in this one form.
//
// Types come from LexLean's semantic snapshot (host/model.mjs `snapshot`), never from source text: `typeOf` reads a
// declaration there and compiles its shape once. Values are as prism-code's reference evaluator holds them
// (model-eval.mjs): Nat and Int and the fixed widths are BigInt, Bool a boolean, String a string, Bytes a Uint8Array,
// Unit null, a structure { fields }, every constructor { c, a } (a list is List.cons and List.nil, a pair Prod.mk).
//
// The form, by type:
// * Nat: a fixed column whose bits are the bit length of its largest element, derived from the data as a variable
//   column's `ends` are (0 bits when every element is 0). Int: `negative` (one bit) and `magnitude` (a Nat column);
//   zero is never negative. Bool: one bit. A fixed-width integer: its own bits, a signed one as its two's complement
//   pattern. String (UTF-8) and Bytes: a variable column (ends and data). Unit: no column.
// * A structure: one subtree per field, keyed by the field's name. A pair: `left` and `right`, LexLean's names.
// * A choice among constructors (an inductive, Option, Result, Ordering): `tag`, the constructor's position in
//   declaration order in bitLength(constructors - 1) bits, and one subtree per constructor argument, keyed
//   `<constructor>.<position>` (a snapshot's constructor fields are positional). Every such subtree holds an entry for
//   every value: a value of another constructor holds the type's zero there (every leaf zero or empty, every tag 0,
//   every list empty). This sparse form keeps each value's arguments at its own index, so a rule reads every column
//   whole with no gather, as lanes' `coproduct` runs each arm masked over its own columns. prism's
//   partition_coproduct overlay ("max + 1 sites", the arms sharing sites) is not used: a channel is one typed column,
//   one type per column, and an overlay would put two arms' types in one column.
// * A list: `ends`, each value's exclusive end in the concatenation (a Nat column, as a variable column's ends), and
//   `element`, the subtree of every value's elements in order.
// * A recursive type (one whose declaration reaches itself, directly or through lists, options or other types): the
//   values hold `node`, a Nat index into `nodes`, the subtree of every node of that type reached from them, in
//   post-order (children before parents, left to right, the values in order). Inside `nodes` each recursive occurrence
//   is a Nat index into the same table. The order is fixed and nothing is shared or deduplicated, so the form is
//   canonical. A type that recurses inside another recursive type's nodes gets its own table there.
import { canonicalJson } from "prism-code";
import { bitLength, column, elementsOf, manifestOf, textOf } from "./content.mjs";

// A column name is the path to its leaf, joined with this.
const SEPARATOR = "/";
// A truth value is one bit (content.mjs gives a 1-bit element one octet, as rustc lays out a bool).
const BOOL_BITS = 1;
// LexLean's fixed-width integers (its SemanticType: Int8..Int64, UInt8..UInt64), each its type's bits.
const FIXED = {
  int8: { bits: 8, signed: true },
  int16: { bits: 16, signed: true },
  int32: { bits: 32, signed: true },
  int64: { bits: 64, signed: true },
  uint8: { bits: 8, signed: false },
  uint16: { bits: 16, signed: false },
  uint32: { bits: 32, signed: false },
  uint64: { bits: 64, signed: false },
};
// The choices LexLean declares itself, each constructor as the evaluator names it and its argument types, in Lean's
// declaration order: Option (none, some), Ordering (lt, eq, gt), and Result, which LexLean lowers to Lean's Except
// (error, ok).
const BUILT_IN_CHOICES = {
  option: (t) => [["none", []], ["some", [t.value]]].map(([name, args]) => ({ c: `Option.${name}`, name, args })),
  result: (t) => [["error", [t.error]], ["ok", [t.ok]]].map(([name, args]) => ({ c: `Result.${name}`, name, args })),
  ordering: () => ["lt", "eq", "gt"].map((name) => ({ c: `Ordering.${name}`, name, args: [] })),
};
// Subtree and column keys of the form.
const KEY = {
  negative: "negative", magnitude: "magnitude", tag: "tag", ends: "ends", element: "element",
  left: "left", right: "right", node: "node", nodes: "nodes",
};
// A qualified name's separator, as a snapshot and the evaluator write Module::Type.
const QUALIFIER = "::";
const PAIR = "Prod.mk";
const CONS = "List.cons";
const NIL = "List.nil";

const isVariable = (leaf) => leaf.form === "variable";

/** The bits of the non-negative BigInt or number `n`: 0 for 0. */
function natBits(n) {
  if (typeof n === "number") return bitLength(n);
  let bits = 0;
  for (let left = n; left > 0n; left >>= 1n) bits++;
  return bits;
}

/** The largest of whole numbers given as numbers or BigInt, as a BigInt: 0 for none. */
function largestOf(elements) {
  let largest = 0n;
  for (const x of elements) if (BigInt(x) > largest) largest = BigInt(x);
  return largest;
}

// ---- Types from a snapshot.

function declarationOf(snapshot, member) {
  const module = snapshot.modules.find((m) => m.name === member.module);
  if (!module) throw new Error(`the snapshot has no module ${member.module}`);
  const found = module.linked_ir.semantic.declarations.find((d) => d.name === member.name && (d.kind === "structure" || d.kind === "inductive"));
  if (!found) throw new Error(`${member.module} declares no structure or inductive ${member.name}`);
  if (found.parameters.length) throw new Error(`${member.module}::${member.name} takes value parameters; a column holds closed data`);
  return found;
}

/** `t` as written in module `here`, closed: every named type names its module, every type parameter replaced. */
function close(t, here, parameters) {
  switch (t.kind) {
    case "parameter":
      if (!parameters.has(t.name)) throw new Error(`no type for the parameter ${t.name}`);
      return parameters.get(t.name);
    case "named": return { kind: "named", member: { module: t.member.module ?? here, name: t.member.name }, arguments: t.arguments.map((a) => close(a, here, parameters)) };
    case "list": return { kind: "list", element: close(t.element, here, parameters) };
    case "option": return { kind: "option", value: close(t.value, here, parameters) };
    case "result": return { kind: "result", ok: close(t.ok, here, parameters), error: close(t.error, here, parameters) };
    case "product": return { kind: "product", left: close(t.left, here, parameters), right: close(t.right, here, parameters) };
  }
  return t;
}

/** A named type's declaration and its structure's fields or its inductive's constructors, as closed types. */
function expand(snapshot, t) {
  const d = declarationOf(snapshot, t.member);
  if (d.type_parameters.length !== t.arguments.length) throw new Error(`${t.member.module}::${t.member.name} takes ${d.type_parameters.length} type arguments, not ${t.arguments.length}`);
  const parameters = new Map(d.type_parameters.map((p, i) => [p, t.arguments[i]]));
  const here = t.member.module;
  if (d.kind === "structure") return { fields: d.fields.map((f) => ({ name: f.name, type: close(f.type, here, parameters) })) };
  return {
    choices: d.constructors.map((c) => ({ c: `${here}${QUALIFIER}${d.name}.${c.name}`, name: c.name, args: c.fields.map((f) => close(f, here, parameters)) })),
  };
}

/** The types a closed type is made of, one level down. */
function partsOf(snapshot, t) {
  switch (t.kind) {
    case "named": {
      const { fields, choices } = expand(snapshot, t);
      return fields ? fields.map((f) => f.type) : choices.flatMap((c) => c.args);
    }
    case "list": return [t.element];
    case "option": return [t.value];
    case "result": return [t.ok, t.error];
    case "product": return [t.left, t.right];
  }
  return [];
}

// ---- The shape: a closed type compiled into a tree of nodes over numbered leaves.

function compile(snapshot, root) {
  const leaves = [];
  const names = new Set();
  const tables = [];
  let lists = 0;
  const keyOf = (t) => canonicalJson(t);
  const recursion = new Map();
  // Whether the named type `t` reaches itself through what it is made of.
  const recursive = (t) => {
    const key = keyOf(t);
    if (!recursion.has(key)) {
      const seen = new Set();
      const reaches = (u) => {
        if (u.kind === "named") {
          const k = keyOf(u);
          if (k === key) return true;
          if (seen.has(k)) return false;
          seen.add(k);
        }
        return partsOf(snapshot, u).some(reaches);
      };
      recursion.set(key, partsOf(snapshot, t).some(reaches));
    }
    return recursion.get(key);
  };
  const leaf = (path, form, bits) => {
    const name = path.join(SEPARATOR);
    if (names.has(name)) throw new Error(`two columns are named ${name}`);
    names.add(name);
    const made = { id: leaves.length, name, form, bits };
    leaves.push(made);
    return made;
  };
  const choice = (path, choices, within) => {
    const arms = choices.map(({ c, name, args }) => ({ c, args: args.map((a, i) => node(a, [...path, `${name}.${i}`], within)) }));
    return { kind: "sum", name: path.join(SEPARATOR), tag: leaf([...path, KEY.tag], "fixed", bitLength(arms.length - 1)), arms, byName: new Map(arms.map((arm, i) => [arm.c, i])) };
  };
  // `within` maps each recursive type whose nodes are being compiled to its table.
  const node = (t, path, within) => {
    const name = path.join(SEPARATOR);
    switch (t.kind) {
      case "nat": return { kind: "nat", name, leaf: leaf(path, "nat") };
      case "int": return { kind: "int", name, negative: leaf([...path, KEY.negative], "fixed", BOOL_BITS), magnitude: leaf([...path, KEY.magnitude], "nat") };
      case "bool": return { kind: "bool", name, leaf: leaf(path, "fixed", BOOL_BITS) };
      case "string": case "bytes": return { kind: t.kind, name, leaf: leaf(path, "variable") };
      case "unit": return { kind: "unit", name };
      case "list": return { kind: "list", name, id: lists++, ends: leaf([...path, KEY.ends], "nat"), element: node(t.element, [...path, KEY.element], within) };
      case "product": return { kind: "product", name, left: node(t.left, [...path, KEY.left], within), right: node(t.right, [...path, KEY.right], within) };
      case "named": {
        const key = keyOf(t);
        if (within.has(key)) return { kind: "ref", name, leaf: leaf(path, "nat"), table: within.get(key) };
        if (recursive(t)) {
          const table = { kind: "table", name, id: tables.length, leaf: leaf([...path, KEY.node], "nat") };
          tables.push(table);
          table.nodes = body(t, [...path, KEY.nodes], new Map(within).set(key, table));
          return table;
        }
        return body(t, path, within);
      }
    }
    if (FIXED[t.kind]) return { kind: "fixed", name, leaf: leaf(path, "fixed", FIXED[t.kind].bits), signed: FIXED[t.kind].signed };
    if (BUILT_IN_CHOICES[t.kind]) return choice(path, BUILT_IN_CHOICES[t.kind](t), within);
    throw new Error(`no column form for a ${t.kind} (at ${name || "the root"})`);
  };
  const body = (t, path, within) => {
    const { fields, choices } = expand(snapshot, t);
    if (choices) return choice(path, choices, within);
    return { kind: "record", name: path.join(SEPARATOR), fields: fields.map((f) => ({ field: f.name, node: node(f.type, [...path, f.name], within) })) };
  };
  const tree = node(root, [], new Map());
  // Whether a node holds an index into a table, so that its values are walked before they are written.
  const mark = (n) => {
    const below = { record: () => n.fields.map((f) => f.node), product: () => [n.left, n.right], sum: () => n.arms.flatMap((a) => a.args), list: () => [n.element], table: () => [n.nodes] }[n.kind];
    const children = below ? below().map(mark) : [];
    n.indexed = n.kind === "table" || n.kind === "ref" || children.some(Boolean);
    return n.indexed;
  };
  mark(tree);
  return { tree, leaves, lists, tables };
}

/**
 * The type `member` of `snapshot` (a LexLean semantic snapshot), its shape compiled: `member` is "Module::Type" (the
 * snapshot's module name) applied to `args`, or a type as the snapshot writes it ({kind: "list", element: ...},
 * {kind: "nat"}, ...) whose named types name their module. `args` are types in either form.
 */
export function typeOf(snapshot, member, args = []) {
  if (typeof member !== "string" && args.length) throw new Error("type arguments go with a named type");
  const closed = (t) => (typeof t === "string" ? named(t, []) : t.shape ? t.type : close(t, undefined, new Map()));
  const named = (text, given) => {
    const at = text.lastIndexOf(QUALIFIER);
    if (at < 0) throw new Error(`a type is named Module${QUALIFIER}Type, not ${text}`);
    return { kind: "named", member: { module: text.slice(0, at), name: text.slice(at + QUALIFIER.length) }, arguments: given.map(closed) };
  };
  const type = typeof member === "string" ? named(member, args) : closed(member);
  if (type.kind === "named" && !type.member.module) throw new Error(`the type ${type.member.name} names no module`);
  return Object.freeze({ snapshot, type, shape: compile(snapshot, type) });
}

// ---- Shredding.

/** A value named for a refusal: by its constructor, or its kind; never printed whole, as it can be a whole state. */
function describe(v) {
  if (v === null || typeof v !== "object") return `${typeof v} ${String(v)}`;
  return v.c ?? (v.fields ? "a structure" : `a ${v.constructor.name}`);
}

/** The values' columns by name: each leaf of the type's shape a content.mjs column (fixed or variable). */
export function shred(type, values) {
  const { tree, leaves, lists, tables } = type.shape;
  const out = leaves.map(() => []);
  const ends = new Array(lists).fill(0);
  const counts = new Array(tables.length).fill(0);
  const add = (leaf, x) => out[leaf.id].push(x);
  const refuse = (n, what, v) => { throw new Error(`${n.name || "the root"}: ${what}, not ${describe(v)}`); };
  const nat = (n, v) => (typeof v === "bigint" && v >= 0n ? v : refuse(n, "a Nat is a non-negative BigInt", v));
  const items = (n, v) => {
    const all = [];
    let at = v;
    for (; at?.c === CONS; at = at.a[1]) all.push(at.a[0]);
    return at?.c === NIL ? all : refuse(n, "a list ends in List.nil", at);
  };
  const arm = (n, v) => {
    const i = n.byName.get(v?.c);
    if (i === undefined) refuse(n, "one of its constructors", v);
    if (v.a.length !== n.arms[i].args.length) refuse(n, `${v.c} of ${n.arms[i].args.length} arguments`, v.a.length);
    return i;
  };
  const fieldsOf = (n, v) => {
    if (!v?.fields || Object.keys(v.fields).length !== n.fields.length) refuse(n, `a structure of ${n.fields.map((f) => f.field).join(", ")}`, v);
    return n.fields.map((f) => (f.field in v.fields ? v.fields[f.field] : refuse(n, `a structure with ${f.field}`, v)));
  };
  const pair = (n, v) => (v?.c === PAIR && v.a.length === 2 ? v.a : refuse(n, "a pair", v));

  // Before a value is written, every table entry it holds is written (children before parents), and its index queued
  // in the order `write` takes them.
  const resolve = (n, v, queue) => {
    if (!n.indexed) return;
    switch (n.kind) {
      case "record": return fieldsOf(n, v).forEach((x, i) => resolve(n.fields[i].node, x, queue));
      case "product": { const [l, r] = pair(n, v); resolve(n.left, l, queue); return resolve(n.right, r, queue); }
      case "sum": { const i = arm(n, v); return v.a.forEach((x, j) => resolve(n.arms[i].args[j], x, queue)); }
      case "list": return items(n, v).forEach((x) => resolve(n.element, x, queue));
      case "table": return queue.push(entry(n, v));
      case "ref": return queue.push(entry(n.table, v));
    }
  };
  const entry = (table, v) => {
    const queue = [];
    resolve(table.nodes, v, queue);
    write(table.nodes, v, { queue, at: 0 });
    return counts[table.id]++;
  };
  const write = (n, v, next) => {
    switch (n.kind) {
      case "nat": return add(n.leaf, nat(n, v));
      case "int":
        if (typeof v !== "bigint") refuse(n, "an Int is a BigInt", v);
        add(n.negative, v < 0n ? 1 : 0);
        return add(n.magnitude, v < 0n ? -v : v);
      case "bool": return add(n.leaf, typeof v === "boolean" ? Number(v) : refuse(n, "a Bool is a boolean", v));
      case "fixed": {
        const { bits } = n.leaf;
        const inRange = typeof v === "bigint" && (n.signed ? BigInt.asIntN(bits, v) : BigInt.asUintN(bits, v)) === v;
        return add(n.leaf, inRange ? BigInt.asUintN(bits, v) : refuse(n, `a ${n.signed ? "signed" : "unsigned"} ${bits}-bit BigInt`, v));
      }
      case "string": return add(n.leaf, typeof v === "string" ? v : refuse(n, "a String is a string", v));
      case "bytes": return add(n.leaf, v instanceof Uint8Array ? v : refuse(n, "Bytes are a Uint8Array", v));
      case "unit": return v === null ? undefined : refuse(n, "a Unit is null", v);
      case "record": return fieldsOf(n, v).forEach((x, i) => write(n.fields[i].node, x, next));
      case "product": { const [l, r] = pair(n, v); write(n.left, l, next); return write(n.right, r, next); }
      case "sum": {
        const i = arm(n, v);
        add(n.tag, i);
        return n.arms.forEach((a, j) => (j === i ? a.args.forEach((x, k) => write(x, v.a[k], next)) : a.args.forEach(zero)));
      }
      case "list": {
        const all = items(n, v);
        for (const x of all) write(n.element, x, next);
        ends[n.id] += all.length;
        return add(n.ends, ends[n.id]);
      }
      case "table": case "ref": return add(n.leaf, next.queue[next.at++]);
    }
  };
  // The type's zero, where a value of another constructor stands.
  const zero = (n) => {
    switch (n.kind) {
      case "nat": case "bool": case "fixed": case "table": case "ref": return add(n.leaf, 0);
      case "int": add(n.negative, 0); return add(n.magnitude, 0);
      case "string": case "bytes": return add(n.leaf, "");
      case "record": return n.fields.forEach((f) => zero(f.node));
      case "product": zero(n.left); return zero(n.right);
      case "sum": add(n.tag, 0); return n.arms.forEach((a) => a.args.forEach(zero));
      case "list": return add(n.ends, ends[n.id]);
    }
  };

  for (const v of values) {
    const queue = [];
    resolve(tree, v, queue);
    write(tree, v, { queue, at: 0 });
  }
  const columns = {};
  for (const leaf of leaves) {
    const elements = out[leaf.id];
    if (isVariable(leaf)) columns[leaf.name] = column({ variable: true }, elements);
    else if (leaf.form === "fixed") columns[leaf.name] = column({ bits: leaf.bits }, elements);
    else columns[leaf.name] = column({ bits: natBits(largestOf(elements)) }, elements);
  }
  return columns;
}

/** The κ of the values: the channel manifest's κ of their columns. */
export const kappaOf = (type, values) => manifestOf(shred(type, values)).kappa;

/** The bytes the values' columns hold (content only; the manifest is beside them). */
export function contentBytes(columns) {
  let total = 0;
  for (const c of Object.values(columns)) total += c.type.variable ? c.ends.content.length + c.data.content.length : c.content.length;
  return total;
}

// ---- Unshredding.

/**
 * The `n` values whose columns are `columns` (as shred gives them, or placed in an arena: channel.mjs Arena.lay, or
 * read from a κ store: content.mjs getChannels). Refuses columns that are missing, extra, of other bits than the
 * form gives, holding anything but zero where a value of another constructor stands, or a node that refers to itself
 * or a later node.
 */
export function unshred(type, columns, n) {
  const { tree, leaves, lists, tables } = type.shape;
  const extra = new Set(Object.keys(columns));
  const elements = leaves.map((leaf) => {
    const col = columns[leaf.name];
    if (!col) throw new Error(`no column ${leaf.name}`);
    extra.delete(leaf.name);
    if (isVariable(leaf) !== (col.type.variable === true)) throw new Error(`column ${leaf.name} is ${isVariable(leaf) ? "" : "not "}a variable column`);
    const all = elementsOf(col);
    if (leaf.form === "fixed" && col.type.bits !== leaf.bits) throw new Error(`column ${leaf.name} has ${col.type.bits} bits, not ${leaf.bits}`);
    if (leaf.form === "nat" && col.type.bits !== natBits(largestOf(all))) throw new Error(`column ${leaf.name} has ${col.type.bits} bits, more than its largest element takes`);
    return all;
  });
  if (extra.size) throw new Error(`columns the type has no place for: ${[...extra].join(", ")}`);
  const at = new Array(leaves.length).fill(0);
  const ends = new Array(lists).fill(0);
  const take = (leaf) => {
    if (at[leaf.id] >= elements[leaf.id].length) throw new Error(`column ${leaf.name} ends early`);
    return elements[leaf.id][at[leaf.id]++];
  };
  const fail = (node, what) => { throw new Error(`${node.name || "the root"}: ${what}`); };
  // The entries a node has: its first column that is not inside a list.
  const rows = (node) => {
    switch (node.kind) {
      case "unit": return undefined;
      case "int": return elements[node.negative.id].length;
      case "sum": return elements[node.tag.id].length;
      case "list": return elements[node.ends.id].length;
      case "record": return node.fields.map((f) => rows(f.node)).find((r) => r !== undefined);
      case "product": return rows(node.left) ?? rows(node.right);
    }
    return elements[node.leaf.id].length;
  };
  const nodeTables = tables.map((table) => {
    const count = rows(table.nodes);
    if (count === undefined) fail(table, "a recursive type with no column of its own");
    return { values: [], count, reading: false };
  });
  // Nodes are read in table order, on demand: a node's children come before it, so each is read when first named.
  const get = (table, index) => {
    const t = nodeTables[table.id];
    if (index >= t.count) fail(table, `node ${index} of ${t.count}`);
    while (t.values.length <= index) {
      if (t.reading) fail(table, `node ${t.values.length} refers to itself or a later node`);
      t.reading = true;
      t.values.push(read(table.nodes));
      t.reading = false;
    }
    return t.values[index];
  };
  const read = (node) => {
    switch (node.kind) {
      case "nat": return BigInt(take(node.leaf));
      case "int": {
        const negative = take(node.negative) === 1;
        const magnitude = BigInt(take(node.magnitude));
        if (negative && magnitude === 0n) fail(node, "a negative zero");
        return negative ? -magnitude : magnitude;
      }
      case "bool": return take(node.leaf) === 1;
      case "fixed": {
        const bits = BigInt(take(node.leaf));
        return node.signed ? BigInt.asIntN(node.leaf.bits, bits) : bits;
      }
      case "string": return textOf(take(node.leaf));
      case "bytes": return take(node.leaf).slice();
      case "unit": return null;
      case "record": return { fields: Object.fromEntries(node.fields.map((f) => [f.field, read(f.node)])) };
      case "product": return { c: PAIR, a: [read(node.left), read(node.right)] };
      case "sum": {
        const i = Number(take(node.tag));
        if (i >= node.arms.length) fail(node, `tag ${i} of ${node.arms.length} constructors`);
        let a = [];
        node.arms.forEach((arm, j) => (j === i ? (a = arm.args.map(read)) : arm.args.forEach(skip)));
        return { c: node.arms[i].c, a };
      }
      case "list": {
        const end = Number(take(node.ends));
        if (end < ends[node.id]) fail(node, `a list ending at ${end}, before ${ends[node.id]}`);
        const all = [];
        for (let i = ends[node.id]; i < end; i++) all.push(read(node.element));
        ends[node.id] = end;
        let list = { c: NIL, a: [] };
        for (let i = all.length - 1; i >= 0; i--) list = { c: CONS, a: [all[i], list] };
        return list;
      }
      case "table": return get(node, Number(take(node.leaf)));
      case "ref": return get(node.table, Number(take(node.leaf)));
    }
  };
  const zeroAt = (node, leaf) => {
    if (BigInt(take(leaf)) !== 0n) fail(node, "not zero where another constructor stands");
  };
  // A value of another constructor's place: the type's zero.
  const skip = (node) => {
    switch (node.kind) {
      case "nat": case "bool": case "fixed": case "table": case "ref": return zeroAt(node, node.leaf);
      case "int": zeroAt(node, node.negative); return zeroAt(node, node.magnitude);
      case "string": case "bytes":
        if (take(node.leaf).length !== 0) fail(node, "not empty where another constructor stands");
        return;
      case "record": return node.fields.forEach((f) => skip(f.node));
      case "product": skip(node.left); return skip(node.right);
      case "sum":
        if (Number(take(node.tag)) !== 0) fail(node, "a tag other than 0 where another constructor stands");
        return node.arms.forEach((arm) => arm.args.forEach(skip));
      case "list":
        if (Number(take(node.ends)) !== ends[node.id]) fail(node, "a list that is not empty where another constructor stands");
    }
  };

  const top = rows(tree);
  if (top !== undefined && top !== n) fail(tree, `${top} entries for ${n} values`);
  const values = Array.from({ length: n }, () => read(tree));
  leaves.forEach((leaf) => {
    if (at[leaf.id] !== elements[leaf.id].length) throw new Error(`column ${leaf.name} holds ${elements[leaf.id].length - at[leaf.id]} entries no value reads`);
  });
  tables.forEach((table) => {
    if (nodeTables[table.id].values.length !== nodeTables[table.id].count) fail(table, "nodes no value reaches");
  });
  return values;
}
