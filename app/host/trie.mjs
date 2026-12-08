// A path trie as κ objects: a path-compressed trie over the UTF-8 bytes of paths in which every node is its own κ
// object and names its children by κ, so a store holds it as a Merkle tree and a lookup reads only the nodes on its
// path's way down. The node's layout is app/guest/format.json's `trie`: binary, every κ a raw digest (format.json
// `skeleton.digest`), as many bytes as the hash gives, every count unsigned LEB128.
//
// A path ending at a node carries its value: the κ of the object the path names (a library body, a module) and the
// paths it names in turn (the paths a body reaches). Branching is by byte: a node's children are the bytes a path
// continues with after its prefix, so a node has as many children as its paths have distinct next bytes, and the
// trie's shape is a function of its paths alone. The same entries always give the same nodes, and so the same root κ.
import { kappa } from "prism-code";
import { BYTE_BITS } from "./octet.mjs";
import { DIGEST, FORMAT, labelOf, magicOf, numbered } from "./program.mjs";

const MAGIC = magicOf(FORMAT.trie);
const VALUE = numbered(FORMAT.trie.numbers.value);
// Unsigned LEB128: seven bits a byte, least significant first, the top bit saying another byte follows.
const LEB_BITS = BYTE_BITS - 1;
const LEB_MORE = 1 << LEB_BITS;
const LEB_LOW = LEB_MORE - 1;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const byBytes = (a, b) => Buffer.compare(a, b);

/** The raw digest that names `bytes` in a trie node (format.json `skeleton.digest`). */
export const digestOf = (bytes) => DIGEST.of(bytes);

/** Whether `bytes` are a trie node's: they begin with its magic. */
export const isTrieNode = (bytes) => MAGIC.every((b, i) => bytes[i] === b);

/** A trie node's bytes: { prefix, value: { digest, names } | null, children: [[byte, digest]] in byte order }. */
function encodeNode({ prefix, value, children }) {
  const out = [...MAGIC];
  const count = (n) => { do { out.push((n & LEB_LOW) | (n >= LEB_MORE ? LEB_MORE : 0)); n = Math.floor(n / LEB_MORE); } while (n > 0); };
  const run = (bytes) => { count(bytes.length); out.push(...bytes); };
  run(prefix);
  out.push(value ? VALUE.present : VALUE.absent);
  if (value) {
    out.push(...value.digest);
    count(value.names.length);
    for (const name of value.names) run(name);
  }
  count(children.length);
  for (const [byte, digest] of children) out.push(byte, ...digest);
  return Uint8Array.from(out);
}

/** The node `bytes` hold: { prefix, value: { label, names } | null, children: Map(byte → label) }. */
function decodeNode(bytes, label) {
  if (!isTrieNode(bytes)) throw new Error(`${label} is not a trie node`);
  let at = MAGIC.length;
  const take = (n) => { const part = bytes.subarray(at, at + n); at += n; if (part.length !== n) throw new Error(`the trie node ${label} ends early`); return part; };
  const count = () => { let n = 0, scale = 1, b; do { [b] = take(1); n += (b & LEB_LOW) * scale; scale *= LEB_MORE; } while (b & LEB_MORE); return n; };
  const prefix = take(count());
  const [present] = take(1);
  let value = null;
  if (present === VALUE.present) {
    const object = labelOf(take(DIGEST.bytes));
    const names = Array.from({ length: count() }, () => decoder.decode(take(count())));
    value = { label: object, names };
  } else if (present !== VALUE.absent) throw new Error(`the trie node ${label} has no value mark`);
  const children = new Map(Array.from({ length: count() }, () => { const [byte] = take(1); return [byte, labelOf(take(DIGEST.bytes))]; }));
  if (at !== bytes.length) throw new Error(`the trie node ${label} has bytes past its children`);
  return { prefix, value, children };
}

/**
 * Store the trie of `entries` ({ path, digest, names }: a path, the raw digest (`digestOf`) of the object it names, the
 * paths that object names) in `store`, a node at a time; give its root κ. Refuses a path given twice. Canonical: the
 * names of an entry are kept once each, in byte order, and the nodes are a function of the entries' set alone.
 */
export function buildTrie(entries, store) {
  const items = entries.map(({ path, digest, names = [] }) => ({
    key: encoder.encode(path),
    value: { digest, names: [...new Map(names.map((n) => [n, encoder.encode(n)])).values()].sort(byBytes) },
  })).sort((a, b) => byBytes(a.key, b.key));
  items.forEach((item, i) => { if (i && byBytes(items[i - 1].key, item.key) === 0) throw new Error(`the trie is given ${decoder.decode(item.key)} twice`); });
  // The node of `items` (sorted, sharing their first `depth` bytes), stored; gives its bytes. Sorted, the bytes all
  // share are the bytes the first and the last share, and a path that ends where they part is the first.
  const node = (items, depth) => {
    const first = items[0].key, last = items.at(-1).key;
    let end = depth;
    while (end < first.length && end < last.length && first[end] === last[end]) end += 1;
    const value = first.length === end ? items[0].value : null;
    const groups = new Map();
    for (const item of value ? items.slice(1) : items) {
      const byte = item.key[end];
      if (!groups.has(byte)) groups.set(byte, []);
      groups.get(byte).push(item);
    }
    const children = [...groups].map(([byte, group]) => [byte, digestOf(node(group, end + 1))]);
    const bytes = encodeNode({ prefix: first.subarray(depth, end), value, children });
    store.put(bytes);
    return bytes;
  };
  // No entries: one node with no prefix, value or children.
  if (!items.length) return store.put(encodeNode({ prefix: new Uint8Array(), value: null, children: [] }));
  return kappa(node(items, 0));
}

/**
 * Open the trie `root` in `store`: `{ root, lookup(path), entries(), paths() }`. `lookup` gives a path's value,
 * { label, names } (the κ of the object it names, the paths it names), or null, reading only the nodes on its way
 * down; `entries` walks every path in byte order as { path, label, names }, and `paths` gives every path, for tools.
 * Each node is read once, checked against its κ.
 */
export function openTrie(root, store) {
  const nodes = new Map();
  const nodeAt = (label) => {
    if (!nodes.has(label)) {
      const bytes = store.get(label);
      if (!bytes) throw new Error(`the κ store lacks the trie node ${label}`);
      if (kappa(bytes) !== label) throw new Error(`the trie node stored as ${label} is not what it names`);
      nodes.set(label, decodeNode(bytes, label));
    }
    return nodes.get(label);
  };
  const lookup = (path) => {
    const key = encoder.encode(path);
    let at = 0;
    for (let node = nodeAt(root); ;) {
      const { prefix, value, children } = node;
      if (key.length - at < prefix.length || prefix.some((b, i) => key[at + i] !== b)) return null;
      at += prefix.length;
      if (at === key.length) return value;
      if (!children.has(key[at])) return null;
      node = nodeAt(children.get(key[at]));
      at += 1;
    }
  };
  function* walk(label, above) {
    const { prefix, value, children } = nodeAt(label);
    const key = [...above, ...prefix];
    if (value) yield { path: decoder.decode(Uint8Array.from(key)), ...value };
    for (const [byte, child] of [...children].sort(([a], [b]) => a - b)) yield* walk(child, [...key, byte]);
  }
  const entries = () => [...walk(root, [])];
  return { root, lookup, entries, paths: () => entries().map((e) => e.path) };
}
