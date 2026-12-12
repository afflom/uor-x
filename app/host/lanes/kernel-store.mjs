// A compiled package's kernel stored as a graph of κ objects, never as one value or one string (lanes/INTERFACE.md:
// "each Function and each Static is its own κ object"). Boa's kernel is hundreds of thousands of blocks; as one JSON
// text it is past the largest string V8 holds, so no step here holds it whole, and no object grows with the package
// except the two tables, which are read a slice at a time.
//
// * Each `Rule::Function` and each `Rule::Static` is stored in the one content form (host/blocks/shred.mjs, one value
//   of its type as columns, put with blocks/content.mjs putChannels): its κ is its channel manifest's, a function of
//   its content alone, so the same function has the same κ in every kernel and whatever order it was stored in.
// * Each table (functions, statics) is a channel set whose B1 column `digest` holds the 256-bit digests of its
//   objects' κ in table order, each element's content bytes exactly the digest's bytes. Entry i is the bytes
//   [i * 32, (i + 1) * 32) of that column, read through blocks/slice.mjs (B7), so a reader fetches and checks only the
//   BLAKE3 subtrees over the entries it reaches. The functions table has a second column, `base`: each function's
//   first block in Run::linked's numbering (the prefix sums of the block counts), then the total, each in the bits of
//   the total, so a function's base is one slice read too.
// * `entries`, `host` and `coverage` (uorx-lower's, rust/intake/src/bin/uorx-lower.rs) are each one canonical JSON
//   object, since each grows with the package (its entry points, its imports, the register rows it reached).
// * The root is one κ object, canonical JSON, of a size independent of the package:
//     { schema: "uor-x/kernel/2", functions: { kappa, count }, statics: { kappa, count }, entry, entries, host,
//       coverage }
//   `functions` and `statics` name each table's manifest and its entry count; `entry` is the entry function's index
//   as a natural number's canonical JSON (its decimal digits, value.mjs); `entries`, `host` and `coverage` are κ.
//
// `storeKernel` reads uorx-lower's `--functions` lines (Kernel::write_lines in rust/intake/src/rule.rs) one at a time;
// `openKernel` gives the kernel back lazily, each table entry, function and static read on first use and checked.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { canonicalJson, kappa } from "prism-code";
import { bitLength, byteWidth, column, decodeColumn, getChannels, putChannels } from "../blocks/content.mjs";
import { IPFS, digestOf, labelOf } from "../blocks/publish.mjs";
import { shred, unshred } from "../blocks/shred.mjs";
import { openContent, sourceOf } from "../blocks/slice.mjs";
import { OUT_LEN } from "../blocks/tree.mjs";
import { laneTypes } from "./types.mjs";
import { fromJson, items, list, nat, record } from "./value.mjs";

export const KERNEL_SCHEMA = "uor-x/kernel/2";

// The kinds of object a kernel holds: the tag of its lines (Kernel::write_lines), its table in the root, and its type
// in laneTypes. Functions come first in the lines, then statics, then the root.
const FUNCTION = "function";
const FUNCTIONS = "functions";
const KINDS = [
  { tag: FUNCTION, table: FUNCTIONS },
  { tag: "static", table: "statics" },
];
const ROOT_TAG = "root";
// The root line's fields kept as objects of their own, named by κ in the root.
const OBJECTS = ["entries", "host", "coverage"];
// The column a table is, and its element: a κ's digest (BLAKE3's 32-byte output), as bits.
const DIGEST = "digest";
// The functions table's second column: each function's first block, then the total block count.
const BASE = "base";
const BITS_PER_BYTE = 8;
const DIGEST_TYPE = { bits: OUT_LEN * BITS_PER_BYTE };
const BYTE_SHIFT = BigInt(BITS_PER_BYTE);
// One value of a type is stored per object.
const ONE = 1;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Store one value of the kernel's kind `tag` ("function" or "static") as its own κ object; give its κ. */
export const putPart = (store, tag, value) => putChannels(store, shred(laneTypes()[tag], [value]));

/** A κ's digest as a column element: the number whose little-endian bytes are the digest's bytes. */
const digestElement = (label) => digestOf(label).reduceRight((n, byte) => (n << BYTE_SHIFT) | BigInt(byte), 0n);

/** Store a table (κ labels in table order) as its digest column; give { kappa, count }. */
/**
 * Store a table as its channel set; give { kappa, count }. `rows` are { label, blocks } in table order: the `digest`
 * column holds each row's κ digest and, for functions (`blocks` given), the `base` column holds each function's first
 * block in Run::linked's numbering (the sum of the block counts before it) and, as its last element, the total, in
 * the bits of the total.
 */
function putTable(store, rows, withBases) {
  const columns = { [DIGEST]: column(DIGEST_TYPE, rows.map((row) => digestElement(row.label))) };
  if (withBases) {
    const bases = [0];
    for (const { blocks } of rows) bases.push(bases[bases.length - 1] + blocks);
    columns[BASE] = column({ bits: bitLength(bases[bases.length - 1]) }, bases);
  }
  return { kappa: putChannels(store, columns), count: rows.length };
}

/** A table row of the object `value` of kind `tag`, stored: its κ and, for a function, its block count. */
const rowOf = (store, tag, value) => ({ label: putPart(store, tag, value), blocks: tag === FUNCTION ? items(value.fields.blocks).length : null });

const putJson = (store, value) => store.put(encoder.encode(canonicalJson(value)));

/** Store a kernel's root: `tables` { functions, statics } of rows (rowOf), and `fields` { entry, entries, host, coverage }. */
function putRoot(store, tables, fields) {
  for (const name of ["entry", ...OBJECTS]) if (fields[name] === undefined) throw new Error(`a kernel's root needs ${name}`);
  const root = {
    schema: KERNEL_SCHEMA,
    ...Object.fromEntries(KINDS.map(({ table }) => [table, putTable(store, tables[table], table === FUNCTIONS)])),
    entry: fields.entry,
    ...Object.fromEntries(OBJECTS.map((name) => [name, putJson(store, fields[name])])),
  };
  return putJson(store, root);
}

/**
 * Store the kernel whose lines (uorx-lower --functions) are at `linesPath`, one line at a time: each function and each
 * static as its own κ object, then the tables, the root's objects and the root. Gives the root's κ.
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
    tables[KINDS[at].table].push(rowOf(store, tag, fromJson(object[tag])));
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
  const tables = Object.fromEntries(KINDS.map(({ tag, table }) => [table, items(kernel.fields[table]).map((v) => rowOf(store, tag, v))]));
  return putRoot(store, tables, { ...fields, entry: entry.toString() });
}

/** The bytes `store` holds as `label`, checked against it. */
function held(store, label, what) {
  const bytes = store.get(label);
  if (!bytes) throw new Error(`the κ store holds no ${what} ${label}`);
  if (kappa(bytes) !== label) throw new Error(`the κ store's ${what} ${label} hashes to ${kappa(bytes)}`);
  return bytes;
}
const readJson = (store, label, what) => JSON.parse(decoder.decode(held(store, label, what)));

/**
 * A slice.mjs source for the content `store` holds as `label`, in the frames IPFS carries (publish.mjs IPFS): the
 * default where a kernel's tables are read from. A host whose tables lie with a peer gives its own (publish.mjs
 * openPublished's), so only the frames a read reaches are fetched.
 */
export const storeSource = (store) => (label) => {
  const bytes = store.get(label);
  if (!bytes) throw new Error(`the κ store holds no table column ${label}`);
  return sourceOf(bytes, IPFS);
};

/**
 * Open the kernel whose root `store` holds as `rootKappa`. Gives { root, entry, entries, host, coverage, counts,
 * function(i), static(i), functionKappa(i), staticKappa(i), base(i), blockCount(i), materialize() }, each resolving
 * asynchronously. `function(i)` and `static(i)` resolve to the object at index i of its table, and `functionKappa(i)`
 * and `staticKappa(i)` to its κ: the table's entry read as a slice (`source(label)` gives the column's slice.mjs
 * source, `storeSource` by default) and checked against the column's κ, then the object read by κ (each column and
 * manifest checked against its κ, and the columns held to the canonical form by unshred), each the first time it is
 * asked for; a function's blocks are held to its block count. `base(i)` is function i's first block in Run::linked's
 * numbering (`base(count)` the total) and `blockCount(i)` is `base(i + 1) - base(i)`, each one slice of the base
 * column, so a reader numbers every function's blocks without loading any.
 * `materialize()` resolves to the whole kernel as a model-eval `Rule::Kernel`, for the reference runner on small
 * kernels.
 */
export function openKernel(store, rootKappa, { source = storeSource(store) } = {}) {
  const root = readJson(store, rootKappa, "kernel root");
  if (root.schema !== KERNEL_SCHEMA) throw new Error(`${rootKappa} is a ${root.schema}, not a ${KERNEL_SCHEMA}`);
  const [entries, host, coverage] = OBJECTS.map((name) => readJson(store, root[name], `kernel ${name}`));
  const loaded = new Map();
  const reader = ({ tag, table }) => {
    const { kappa: manifest, count } = root[table];
    const columns = readJson(store, manifest, `${table} table`).columns;
    const inRange = (index, end) => {
      if (!(Number.isInteger(index) && index >= 0 && index < end)) throw new Error(`the kernel ${rootKappa} has no ${tag} ${index} (it has ${count})`);
    };
    const digests = columns[DIGEST];
    if (count > 0 && !(digests && digests.bits === DIGEST_TYPE.bits && digests.count === count)) {
      throw new Error(`the ${table} table ${manifest} is not ${count} digests`);
    }
    const content = count > 0 ? openContent(digestOf(digests.kappa), source(digests.kappa)) : null;
    const labelAt = async (index) => {
      inRange(index, count);
      return labelOf(await content.read(index * OUT_LEN, (index + 1) * OUT_LEN));
    };
    const at = async (index) => {
      const label = await labelAt(index);
      // Keyed by kind as well: an empty function and an empty static are the same columns (none), so the same κ.
      const key = `${tag} ${label}`;
      if (!loaded.has(key)) loaded.set(key, unshred(laneTypes()[tag], getChannels(store, label), ONE)[0]);
      return loaded.get(key);
    };
    if (table !== FUNCTIONS) return { labelAt, at };
    // A function's first block: a slice of the base column, count + 1 entries of `bits` (absent when every entry is 0
    // in 0 bits, which is the total being 0).
    const bases = columns[BASE] ?? { bits: 0, count: count + 1 };
    if (bases.count !== count + 1) throw new Error(`the ${table} table ${manifest} has ${bases.count} bases for ${count} functions`);
    const width = byteWidth(bases.bits);
    const baseContent = width > 0 ? openContent(digestOf(bases.kappa), source(bases.kappa)) : null;
    const base = async (index) => {
      inRange(index, count + 1);
      if (!baseContent) return 0n;
      return BigInt(decodeColumn({ bits: bases.bits }, ONE, await baseContent.read(index * width, (index + 1) * width))[0]);
    };
    const blockCount = async (index) => {
      inRange(index, count);
      return Number((await base(index + 1)) - (await base(index)));
    };
    const checkedAt = async (index) => {
      const fn = await at(index);
      const blocks = items(fn.fields.blocks).length;
      const counted = await blockCount(index);
      if (blocks !== counted) throw new Error(`function ${index} of the kernel ${rootKappa} has ${blocks} blocks, its table ${counted}`);
      return fn;
    };
    return { labelAt, at: checkedAt, base, blockCount };
  };
  const [functions, statics] = KINDS.map(reader);
  const functionAt = functions.at;
  const staticAt = statics.at;
  // In table order, one after another, so each frame of a table is fetched and checked once.
  const all = async (at, { table }) => {
    const out = [];
    for (let i = 0; i < root[table].count; i++) out.push(await at(i));
    return out;
  };
  return {
    root,
    entry: BigInt(root.entry),
    entries,
    host,
    coverage,
    counts: Object.fromEntries(KINDS.map(({ table }) => [table, root[table].count])),
    function: functionAt,
    static: staticAt,
    functionKappa: functions.labelAt,
    staticKappa: statics.labelAt,
    base: functions.base,
    blockCount: functions.blockCount,
    materialize: async () => record({
      entry: nat(root.entry),
      functions: list(await all(functionAt, KINDS[0])),
      statics: list(await all(staticAt, KINDS[1])),
    }),
  };
}
