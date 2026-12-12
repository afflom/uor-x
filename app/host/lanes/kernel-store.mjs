// A compiled package's kernel stored as a graph of κ objects, never as one value or one string (lanes/INTERFACE.md:
// "each Function and each Static is its own κ object"). Boa's kernel is hundreds of thousands of blocks; as one JSON
// text it is past the largest string V8 holds, so no step here holds it whole.
//
// * Each `Rule::Function` and each `Rule::Static` is stored in the one content form (host/blocks/shred.mjs, one value
//   of its type as columns, put with blocks/content.mjs putChannels): its κ is its channel manifest's, a function of
//   its content alone, so the same function has the same κ in every kernel and whatever order it was stored in.
// * The root is one κ object, canonical JSON:
//     { schema: "uor-x/kernel/1", functions: [κ in table order], statics: [κ in table order], entry, entries, host,
//       coverage }
//   `entry` is the entry function's index as a natural number's canonical JSON (its decimal digits, value.mjs);
//   `entries`, `host` and `coverage` are uorx-lower's (rust/intake/src/bin/uorx-lower.rs).
//
// `storeKernel` reads uorx-lower's `--functions` lines (Kernel::write_lines in rust/intake/src/rule.rs) one at a time;
// `openKernel` gives the kernel back lazily, each function and static read by κ on first use and checked against it.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { canonicalJson, kappa } from "prism-code";
import { getChannels, putChannels } from "../blocks/content.mjs";
import { shred, unshred } from "../blocks/shred.mjs";
import { laneTypes } from "./types.mjs";
import { fromJson, items, list, nat, record } from "./value.mjs";

export const KERNEL_SCHEMA = "uor-x/kernel/1";

// The kinds of object a kernel holds: the tag of its lines (Kernel::write_lines), its table in the root, and its type
// in laneTypes. Functions come first in the lines, then statics, then the root.
const KINDS = [
  { tag: "function", table: "functions" },
  { tag: "static", table: "statics" },
];
const ROOT_TAG = "root";
// The root's fields besides the tables, as the root line gives them.
const ROOT_FIELDS = ["entry", "entries", "host", "coverage"];
// One value of a type is stored per object.
const ONE = 1;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Store one value of the kernel's kind `tag` ("function" or "static") as its own κ object; give its κ. */
export const putPart = (store, tag, value) => putChannels(store, shred(laneTypes()[tag], [value]));

/** Store a kernel's root: `tables` { functions, statics } of κ, and `fields` { entry, entries, host, coverage }. */
function putRoot(store, tables, fields) {
  for (const name of ROOT_FIELDS) if (fields[name] === undefined) throw new Error(`a kernel's root needs ${name}`);
  const root = { schema: KERNEL_SCHEMA, ...tables, ...Object.fromEntries(ROOT_FIELDS.map((name) => [name, fields[name]])) };
  return store.put(encoder.encode(canonicalJson(root)));
}

/**
 * Store the kernel whose lines (uorx-lower --functions) are at `linesPath`, one line at a time: each function and each
 * static as its own κ object, then the root. Gives the root's κ.
 */
export async function storeKernel(store, linesPath) {
  const tables = Object.fromEntries(KINDS.map(({ table }) => [table, []]));
  let kind = 0;
  let root = null;
  const lines = createInterface({ input: createReadStream(linesPath), crlfDelay: Infinity });
  for await (const line of lines) {
    if (root) throw new Error(`${linesPath}: a line after the root`);
    const object = JSON.parse(line);
    const tags = Object.keys(object);
    if (tags.length !== 1) throw new Error(`${linesPath}: a line of ${tags.length} fields, not one tagged value`);
    const [tag] = tags;
    if (tag === ROOT_TAG) {
      root = object[tag];
      continue;
    }
    const at = KINDS.findIndex((k) => k.tag === tag);
    if (at < 0) throw new Error(`${linesPath}: a line tagged ${tag}, not ${[...KINDS.map((k) => k.tag), ROOT_TAG].join(", ")}`);
    if (at < kind) throw new Error(`${linesPath}: a ${tag} after a ${KINDS[kind].tag}`);
    kind = at;
    tables[KINDS[at].table].push(putPart(store, tag, fromJson(object[tag])));
  }
  if (!root) throw new Error(`${linesPath}: no root line (the lines end early)`);
  return putRoot(store, tables, root);
}

/**
 * Store a kernel given as a model-eval value (`Rule::Kernel`) with `fields` { entries, host, coverage }: the same
 * objects and root storeKernel gives for its lines. For small kernels, tools and tests.
 */
export function putKernel(store, kernel, fields) {
  const { entry } = kernel.fields;
  const tables = Object.fromEntries(KINDS.map(({ tag, table }) => [table, items(kernel.fields[table]).map((v) => putPart(store, tag, v))]));
  return putRoot(store, tables, { ...fields, entry: entry.toString() });
}

// The column that holds one entry per block of a stored function: its blocks' terminator tags (a tag has bits, so the
// column is left out only when the function has no block).
let terminatorTags = null;
function terminatorTagColumn() {
  if (!terminatorTags) {
    const part = (node, name) => node.fields.find((f) => f.field === name).node;
    terminatorTags = part(part(laneTypes().function.shape.tree, "blocks").element, "terminator").tag.name;
  }
  return terminatorTags;
}

/**
 * Open the kernel whose root `store` holds as `rootKappa`. Gives { root, entry, entries, host, coverage, counts,
 * function(i), static(i), blockCount(i), materialize() }: `function(i)` and `static(i)` read the object at index i of
 * its table by κ the first time it is asked for (each column and manifest checked against its κ, and the columns held
 * to the canonical form by unshred); `blockCount(i)` is how many blocks function i has, read from its manifest alone
 * (checked against its κ), so a reader can number every function's blocks without reading their columns;
 * `materialize()` is the whole kernel as a model-eval `Rule::Kernel`, for the reference runner on small kernels.
 */
export function openKernel(store, rootKappa) {
  const bytes = store.get(rootKappa);
  if (!bytes) throw new Error(`the κ store holds no kernel root ${rootKappa}`);
  if (kappa(bytes) !== rootKappa) throw new Error(`the κ store's kernel root ${rootKappa} hashes to ${kappa(bytes)}`);
  const root = JSON.parse(decoder.decode(bytes));
  if (root.schema !== KERNEL_SCHEMA) throw new Error(`${rootKappa} is a ${root.schema}, not a ${KERNEL_SCHEMA}`);
  const loaded = new Map();
  const reader = ({ tag, table }) => (index) => {
    const label = root[table][index];
    if (label === undefined) throw new Error(`the kernel ${rootKappa} has no ${tag} ${index} (it has ${root[table].length})`);
    // Keyed by kind as well: an empty function and an empty static are the same columns (none), so the same κ.
    const key = `${tag} ${label}`;
    if (!loaded.has(key)) loaded.set(key, unshred(laneTypes()[tag], getChannels(store, label), ONE)[0]);
    return loaded.get(key);
  };
  const [functionAt, staticAt] = KINDS.map(reader);
  const blockCounts = new Map();
  const blockCount = (index) => {
    const label = root.functions[index];
    if (label === undefined) throw new Error(`the kernel ${rootKappa} has no function ${index} (it has ${root.functions.length})`);
    if (!blockCounts.has(label)) {
      const manifest = store.get(label);
      if (!manifest || kappa(manifest) !== label) throw new Error(`the κ store lacks the function manifest ${label}`);
      blockCounts.set(label, JSON.parse(decoder.decode(manifest)).columns[terminatorTagColumn()]?.count ?? 0);
    }
    return blockCounts.get(label);
  };
  return {
    root,
    entry: BigInt(root.entry),
    entries: root.entries,
    host: root.host,
    coverage: root.coverage,
    counts: Object.fromEntries(KINDS.map(({ table }) => [table, root[table].length])),
    function: functionAt,
    static: staticAt,
    blockCount,
    materialize: () => record({
      entry: nat(root.entry),
      functions: list(root.functions.map((_, i) => functionAt(i))),
      statics: list(root.statics.map((_, i) => staticAt(i))),
    }),
  };
}
