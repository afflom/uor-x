// A session's state split into fragments, each its own κ object, and joined again (app/guest/format.json `state`).
//
// A state (app/guest/src/state.rs) is the magic, the SHA-256 of the program it belongs to, the count of values, then
// each value, its kind first, its parts named by their positions; the value is the last. A fragment is a state of the
// same program whose value is a part of another state, and a state names a fragment by a `kappa` value, its κ's raw
// digest (format.json `skeleton.digest`, `skeleton.bytes` of them). The guest reads a `kappa` value as a value held
// elsewhere and asks the host for the fragment only when a run looks into it (holo_needs, host/kappa.mjs openRoot),
// so a session restored from a split checkpoint reads only the parts its runs look into.
//
// `splitState` cuts a state at every value a predicate picks (a boundary: never the state's own value, which is the
// root fragment's), each such value written as a fragment and named in its parents by κ. `joinState` puts the parts
// back, so a state the guest wrote with values still held elsewhere (those it was never given) can be compared with
// one written whole. Both write as state.rs writes: each distinct value once, children before parents, in the order a
// left-to-right walk first finishes them, a list as one value of its elements; so a state is a function of its
// content and the cut.
import { createHash } from "node:crypto";
import { BYTE_BITS } from "./octet.mjs";
import { DIGEST, FORMAT, labelOf, magicOf, numbered } from "./program.mjs";

const MAGIC = magicOf(FORMAT.state);
const KIND = numbered(FORMAT.state.numbers.kind);
const TAG = numbered(FORMAT.program.numbers.tag);
// The program's digest a state is bound to: SHA-256's (state.rs program_digest).
const PROGRAM_BYTES = createHash("sha256").digest().length;
const HEAD = MAGIC.length + PROGRAM_BYTES;
// LEB128: seven bits of a number to each byte, least significant first; the top bit says another byte follows.
const LEB_BITS = BYTE_BITS - 1;
const LEB_MORE = 1 << LEB_BITS;
const LEB_LOW = LEB_MORE - 1;

const leb = (n, out) => {
  for (;;) {
    const low = n % LEB_MORE;
    n = Math.floor(n / LEB_MORE);
    if (n === 0) return out.push(low);
    out.push(low | LEB_MORE);
  }
};

/**
 * The value of the state `bytes` as a graph of nodes, and its nodes in the order they are written. A node is
 * `{ scalar }` (a number, bytes, a string, a truth or the unit: the bytes it is written as), `{ kappa }` (a value held
 * elsewhere, its κ's raw digest), `{ tag, items }` (a constructor) or `{ fields }` (a record, [name, node] each). A
 * list is the List.cons and List.nil constructors it is, as the guest reads it. `held(digest)`, when given, is the
 * node a `kappa` value stands for.
 */
function readState(bytes, held = null) {
  if (MAGIC.some((b, i) => bytes[i] !== b)) throw new Error("not a uor-x state");
  let at = HEAD;
  const count = () => {
    let n = 0, scale = 1, b;
    do { b = bytes[at++]; n += (b & LEB_LOW) * scale; scale *= LEB_MORE; } while (b & LEB_MORE);
    return n;
  };
  // The bytes past a length, which is read first.
  const skip = () => { const n = count(); at += n; };
  const nodes = [];
  const node = () => { const p = count(); if (p >= nodes.length) throw new Error(`a state's value names a later one, ${p}`); return nodes[p]; };
  for (let i = 0, n = count(); i < n; i += 1) {
    const start = at;
    const kind = bytes[at++];
    switch (kind) {
      case KIND.number: at += 1; skip(); nodes.push({ scalar: bytes.subarray(start, at) }); break;
      case KIND.bytes: case KIND.string: skip(); nodes.push({ scalar: bytes.subarray(start, at) }); break;
      case KIND.truth: at += 1; nodes.push({ scalar: bytes.subarray(start, at) }); break;
      case KIND.unit: nodes.push({ scalar: bytes.subarray(start, at) }); break;
      case KIND.list: {
        const elements = Array.from({ length: count() }, node);
        nodes.push(elements.reduceRight((tail, e) => ({ tag: TAG["List.cons"], items: [e, tail] }), { tag: TAG["List.nil"], items: [] }));
        break;
      }
      case KIND.constructor: { const tag = count(); nodes.push({ tag, items: Array.from({ length: count() }, node) }); break; }
      case KIND.record: nodes.push({ fields: Array.from({ length: count() }, () => [count(), node()]) }); break;
      case KIND.kappa: {
        const kappa = bytes.slice(at, at + DIGEST.bytes);
        at += DIGEST.bytes;
        nodes.push(held ? held(kappa) : { kappa });
        break;
      }
      default: throw new Error(`a state holds a value of kind ${kind}`);
    }
  }
  if (at !== bytes.length || !nodes.length) throw new Error("a state's values do not fill it");
  return { value: nodes[nodes.length - 1], nodes };
}

/** The elements of `node` when it is a list (List.cons cells that end in List.nil), else null. */
function listed(node) {
  const elements = [];
  for (let at = node; ; at = at.items[1]) {
    if (at.tag === TAG["List.nil"] && at.items.length === 0) return elements;
    if (at.tag !== TAG["List.cons"] || at.items.length !== 2) return null;
    elements.push(at.items[0]);
  }
}

/**
 * The state of `value` for the program whose digest is `program`, written as state.rs writes it. A part `instead`
 * gives a node for (never `value` itself) is written as that node.
 */
function writeState(value, program, instead = () => null) {
  const keys = new Map();
  const written = new Map();
  const out = [];
  const keyed = (key) => {
    const text = Buffer.from(key).toString("latin1");
    if (!keys.has(text)) { keys.set(text, keys.size); out.push(key); }
    return keys.get(text);
  };
  // A walk with an explicit stack, as the guest's: each entry a node, its parts, and its parts' positions so far.
  const entry = (node) => ({ node, parts: listed(node) ?? node.items ?? node.fields?.map(([, v]) => v) ?? [], done: [] });
  const stack = [entry(value)];
  let last = null;
  while (stack.length) {
    const top = stack[stack.length - 1];
    if (top.done.length < top.parts.length) {
      const part = top.parts[top.done.length];
      const next = instead(part) ?? part;
      if (written.has(next)) top.done.push(written.get(next));
      else stack.push(entry(next));
      continue;
    }
    stack.pop();
    const { node, done } = top;
    const key = [];
    if (node.scalar) key.push(...node.scalar);
    else if (node.kappa) key.push(KIND.kappa, ...node.kappa);
    else if (node.fields) { key.push(KIND.record); leb(node.fields.length, key); node.fields.forEach(([name], i) => { leb(name, key); leb(done[i], key); }); }
    else if (listed(node)) { key.push(KIND.list); leb(done.length, key); done.forEach((p) => leb(p, key)); }
    else { key.push(KIND.constructor); leb(node.tag, key); leb(done.length, key); done.forEach((p) => leb(p, key)); }
    last = keyed(Uint8Array.from(key));
    written.set(node, last);
    if (stack.length) stack[stack.length - 1].done.push(last);
  }
  if (last !== keys.size - 1) throw new Error("a state's value is not the last it writes");
  const counted = [];
  leb(keys.size, counted);
  return new Uint8Array(Buffer.concat([MAGIC, program, Uint8Array.from(counted), ...out]));
}

/**
 * The state `state` split at every value `at(node)` picks (`readState`'s nodes), each written as a fragment and kept
 * by `put(bytes)`, which gives its κ label; every part that is one is written as its κ. Returns `{ root, fragments }`:
 * the root fragment's bytes, the state's own value with its parts so named, and how many fragments were put besides.
 */
export function splitState(state, { at, put }) {
  const program = state.subarray(MAGIC.length, HEAD);
  const { value, nodes } = readState(state);
  const named = new Map();
  const instead = (node) => named.get(node) ?? null;
  // The nodes in the order they are read, children before parents, so a fragment's parts are named before it is.
  for (const node of nodes) {
    if (node === value || !at(node)) continue;
    const fragment = writeState(node, program, instead);
    const kappa = DIGEST.of(fragment);
    if (put(fragment) !== labelOf(kappa)) throw new Error("the store names a fragment by another κ");
    named.set(node, { kappa });
  }
  return { root: writeState(value, program, instead), fragments: named.size };
}

/**
 * The state `state` whole: every value it holds elsewhere replaced by the fragment its κ names (`get(label)`, the
 * fragment's bytes), and theirs, as one state, written as state.rs writes it.
 */
export function joinState(state, get) {
  const program = state.subarray(MAGIC.length, HEAD);
  const joined = new Map();
  const held = (kappa) => {
    const label = labelOf(kappa);
    if (!joined.has(label)) {
      const bytes = get(label);
      if (!bytes) throw new Error(`no fragment ${label}`);
      joined.set(label, readState(bytes, held).value);
    }
    return joined.get(label);
  };
  return writeState(readState(state, held).value, program);
}

/** Whether `node` (`readState`'s) is a constructor of tag `tag`. */
export const constructorOf = (tag) => (node) => node.tag === tag && Boolean(node.items);
