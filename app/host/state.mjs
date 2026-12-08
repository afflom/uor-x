// A session's state as κ objects: the realm heap, and the bodies a session keeps, read on first touch.
//
// A state is the guest's bytes of one value (app/guest/src/state.rs, its layout app/guest/format.json `state`): the
// magic, the digest of the program it belongs to, the number of values, then each distinct value once, children before
// parents, the value itself last. The host splits it into fragments (`splitState`): a fragment is a state of its own
// whose last value is a part of the whole, and the values that hold that part hold a `kappa` value instead, the raw
// digest (format.json `skeleton.digest`) of the fragment's bytes. A checkpoint is its root fragment, and the guest reads
// a fragment only when a run first looks into a value it holds (host/kappa.mjs openRoot answers `holo_needs`).
//
// What is a fragment is a function of the value alone, by its own type, never by size nor by what holds it or where:
// the state's own value and every value of a constructor or structure `BOUNDARY` names. A value with no parts (a
// number, bytes, a string, a truth value, unit, a constructor of no fields, an empty list or record) is written in
// place: its reference would be no smaller than it is. A value two fragments hold is written in each: a reference costs
// a digest, and cutting every shared value apart made both the fragments a run reads and the store larger (measured,
// docs/kappa-root.md). Each fragment is written as state.rs writes a state, so the same content always gives the same
// fragments and the same κs. The guest writes a value it never read as the reference it was and one it read as the
// value it is, and the host splits every state it is given again (`splitState`): a reference names a fragment of the
// boundary, split by the same rule, and the value it names, written in place, is cut to the same fragment, so a
// state's κ and fragments are a function of its content, however much of it is held elsewhere
// (host/fragments-test.mjs checks it). `joinState` writes the value again with every reference read, or those it is
// told to, for tools and tests.
import { createHash } from "node:crypto";
import { BYTE_BITS } from "./octet.mjs";
import { DIGEST, FORMAT, labelOf, magicOf, numbered } from "./program.mjs";

/**
 * What a state is split at, by name: the nodes of the realm heap (core's Syntax::Cells, a Braun tree of cells), so a
 * run that walks the heap to a cell reads the nodes on the way; each core data value (Syntax::Value.adt), what a cell
 * holds for an object, so the walk reads the one object it looks at and not the nodes' objects; each core tuple
 * (Syntax::Value.tuple), the nodes of an object's property store (a crit-bit trie of them), so a property lookup reads
 * its path and not the whole store; the nodes of the shelf a session keeps its lowered library bodies on
 * (App.Bodies::Shelf, a search tree by path); and each lowered body (core's Syntax::Body), so a run reads the bodies it
 * calls and no other. A constructor is told by its tag; a record is written with its field numbers and no type, so a
 * structure is told by its fields' numbers (the root's names `records`), the set of field names its type declares.
 */
export const BOUNDARY = Object.freeze({
  constructors: Object.freeze([
    "UorXCore.Syntax::Cells.node", "UorXCore.Syntax::Value.adt", "UorXCore.Syntax::Value.tuple", "App.Bodies::Shelf.node",
  ]),
  structures: Object.freeze(["UorXCore.Syntax::Body"]),
});

const MAGIC = magicOf(FORMAT.state);
/** A value's kinds (format.json `state.numbers.kind`), by name. */
export const KIND = numbered(FORMAT.state.numbers.kind);
// A state names its program by SHA-256 (state.rs program_digest).
const PROGRAM_BYTES = createHash("sha256").digest().length;
// Unsigned LEB128: seven bits a byte, least significant first, the top bit saying another byte follows.
const LEB_BITS = BYTE_BITS - 1;
const LEB_MORE = 1 << LEB_BITS;
const LEB_LOW = LEB_MORE - 1;

const leb = (out, n) => { do { out.push((n & LEB_LOW) | (n >= LEB_MORE ? LEB_MORE : 0)); n = Math.floor(n / LEB_MORE); } while (n > 0); };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** A record's fields, as a key: their numbers, in order. */
const fieldsKey = (fields) => [...fields].sort((a, b) => a - b).join(" ");

/**
 * The cut of a program whose names are `names` (a root's, host/kappa.mjs namesOf): whether a value (`readState`'s) is
 * of one of `BOUNDARY`'s constructors or structures. A structure of the boundary whose fields another structure of the
 * program has too is refused: its records would not be told apart.
 */
export function boundaryOf(names) {
  const records = new Set();
  for (const structure of BOUNDARY.structures.filter((s) => Object.hasOwn(names.records, s))) {
    const key = fieldsKey(names.records[structure]);
    const alike = Object.keys(names.records).filter((other) => other !== structure && fieldsKey(names.records[other]) === key);
    if (alike.length) throw new Error(`the records of ${structure} are not told apart from those of ${alike.join(", ")}: they have the same fields`);
    records.add(key);
  }
  const tags = new Set(Object.entries(names.constructors).filter(([, c]) => BOUNDARY.constructors.includes(c)).map(([tag]) => Number(tag)));
  return (v) => (v.kind === KIND.constructor && tags.has(v.tag)) || (v.kind === KIND.record && records.has(fieldsKey(v.fields)));
}

/**
 * The values `bytes` hold (a state or a fragment), by their layout: `{ program, values }`, `program` the program's
 * digest, each value `{ kind, leaf }` (a number, bytes, a string, a truth value, unit or a `kappa` reference: `leaf` its
 * bytes as written, its kind's included; a number's `negative` and `payload`, its magnitude's bytes, least significant
 * first; the `payload` of bytes or a string; a truth value's `truth`; a reference's `digest`) or `{ kind, tag, fields,
 * children }` (a list, a constructor or a record: `children` its parts' positions, `fields` a record's field numbers,
 * `tag` a constructor's).
 * `what` names the bytes in a refusal.
 */
export function readState(bytes, what = "a state") {
  if (!same(bytes.subarray(0, MAGIC.length), MAGIC)) throw new Error(`${what} is not a uor-x state`);
  let at = MAGIC.length;
  const take = (n) => { const part = bytes.subarray(at, at + n); at += n; if (part.length !== n) throw new Error(`${what} ends early`); return part; };
  const count = () => { let n = 0, scale = 1, b; do { [b] = take(1); n += (b & LEB_LOW) * scale; scale *= LEB_MORE; } while (b & LEB_MORE); return n; };
  const program = take(PROGRAM_BYTES);
  const total = count();
  const values = [];
  const earlier = () => { const p = count(); if (p >= values.length) throw new Error(`${what} names value ${p} before it is written`); return p; };
  for (let i = 0; i < total; i += 1) {
    const start = at;
    const [kind] = take(1);
    const leaf = () => ({ kind, leaf: bytes.subarray(start, at) });
    switch (kind) {
      case KIND.number: { const [sign] = take(1); const payload = take(count()); values.push({ ...leaf(), negative: sign !== 0, payload }); break; }
      case KIND.bytes: case KIND.string: { const payload = take(count()); values.push({ ...leaf(), payload }); break; }
      case KIND.truth: { const [truth] = take(1); values.push({ ...leaf(), truth: truth !== 0 }); break; }
      case KIND.unit: values.push(leaf()); break;
      case KIND.kappa: { const digest = take(DIGEST.bytes); values.push({ ...leaf(), digest }); break; }
      case KIND.list: values.push({ kind, children: Array.from({ length: count() }, earlier) }); break;
      case KIND.constructor: { const tag = count(); values.push({ kind, tag, children: Array.from({ length: count() }, earlier) }); break; }
      case KIND.record: {
        const fields = [], children = [];
        for (let n = count(); n > 0; n -= 1) { fields.push(count()); children.push(earlier()); }
        values.push({ kind, fields, children });
        break;
      }
      default: throw new Error(`${what} holds a value of kind ${kind}`);
    }
  }
  if (at !== bytes.length) throw new Error(`${what} has bytes past its last value`);
  if (!values.length) throw new Error(`${what} holds no value`);
  return { program, values };
}

/** The bytes of a value of parts `children` (their positions), as state.rs writes it. */
function partsOf({ kind, tag, fields }, children) {
  const out = [kind];
  if (kind === KIND.constructor) leb(out, tag);
  leb(out, children.length);
  children.forEach((p, i) => { if (kind === KIND.record) leb(out, fields[i]); leb(out, p); });
  return Uint8Array.from(out);
}

/** A `kappa` value naming the fragment whose raw digest is `digest`. */
const reference = (digest) => Uint8Array.from([KIND.kappa, ...digest]);

/**
 * The canonical bytes of the value `top`, for the program `program`, as state.rs writes a value: each distinct value
 * once, in the order a left-to-right walk first finishes it, the value last. A node is `{ id, leaf }` or `{ id, value }`
 * (a value of `readState` whose children are read by `child(node, position)`); nodes of one id are one value.
 */
function canonical(top, child, program) {
  const keys = new Map();
  const written = [];
  const placed = new Map();
  const place = (key) => {
    const text = Buffer.from(key).toString("latin1");
    if (!keys.has(text)) { keys.set(text, keys.size); written.push(key); }
    return keys.get(text);
  };
  const stack = [{ node: top, done: [] }];
  let last = null;
  while (stack.length) {
    const frame = stack[stack.length - 1];
    const parts = frame.node.value?.children ?? [];
    if (frame.done.length < parts.length) {
      const next = child(frame.node, parts[frame.done.length]);
      if (placed.has(next.id)) frame.done.push(placed.get(next.id));
      else stack.push({ node: next, done: [] });
      continue;
    }
    stack.pop();
    const position = place(frame.node.leaf ?? partsOf(frame.node.value, frame.done));
    placed.set(frame.node.id, position);
    if (stack.length) stack[stack.length - 1].done.push(position);
    else last = position;
  }
  if (last !== written.length - 1) throw new Error("a state's value is not the last one it writes");
  const head = [];
  leb(head, written.length);
  return new Uint8Array(Buffer.concat([MAGIC, program, Uint8Array.from(head), ...written]));
}

/**
 * Split the state `bytes` at the values `at(v)` admits (`boundaryOf`) and put each fragment in `store`: gives `{ label,
 * fragments }`, `label` the root fragment's κ and `fragments` the κ of each fragment it wrote, the root's last. A
 * reference `bytes` holds stays one.
 */
export function splitState(bytes, at, store) {
  const { program, values } = readState(bytes);
  const last = values.length - 1;
  // Which values are fragments: the state's own, and each value with parts that is at the boundary.
  const isFragment = values.map((v, p) => p === last || (Boolean(v.children?.length) && at(v)));
  // Each fragment's digest, by position, its parts' fragments first.
  const digests = new Map();
  const fragments = [];
  values.forEach((_, top) => {
    if (!isFragment[top]) return;
    const node = (p) => (values[p].leaf ? { id: p, leaf: values[p].leaf } : p !== top && digests.has(p) ? { id: p, leaf: reference(digests.get(p)) } : { id: p, value: values[p] });
    const written = canonical(node(top), (_, p) => node(p), program);
    fragments.push(store.put(written));
    digests.set(top, DIGEST.of(written));
  });
  return { label: fragments[fragments.length - 1], fragments };
}

/**
 * The fragment `label` from `fetch(label)` (its bytes, checked against `label`), read (`readState`), each once: a
 * reader of the fragments a state reaches. Every fragment must belong to the program whose digest is `program`.
 */
function fragmentReader(fetch, program) {
  const read = new Map();
  return (label) => {
    if (!read.has(label)) {
      const state = readState(fetch(label), `the state fragment ${label}`);
      if (!same(state.program, program)) throw new Error(`the state fragment ${label} belongs to another program`);
      read.set(label, state);
    }
    return read.get(label);
  };
}

/**
 * The whole state `bytes` (a state or a root fragment), every reference read: the bytes the guest writes for the value
 * when it holds it whole. `fetch(label)` gives a fragment's bytes, checked against its κ. `reads(label)`, when given,
 * says at each reference met whether it is read: one it declines is written as the reference it is, as the guest
 * writes a value a run never looked into, so the state is the same content held partly elsewhere.
 */
export function joinState(bytes, fetch, reads = () => true) {
  const given = readState(bytes);
  const read = fragmentReader(fetch, given.program);
  const at = (where) => (where === null ? given : read(where));
  const node = (where, p) => {
    const v = at(where).values[p];
    if (v.kind === KIND.kappa && reads(labelOf(v.digest))) { const into = labelOf(v.digest); return node(into, read(into).values.length - 1); }
    return v.leaf ? { id: `${where} ${p}`, leaf: v.leaf } : { id: `${where} ${p}`, where, value: v };
  };
  return canonical(node(null, given.values.length - 1), (parent, p) => node(parent.where, p), given.program);
}

/** Every fragment the root fragment `label` reaches, its own included: its κ to its bytes' length. */
export function fragmentsOf(label, fetch) {
  const sizes = new Map();
  const pending = [label];
  while (pending.length) {
    const next = pending.pop();
    if (sizes.has(next)) continue;
    const bytes = fetch(next);
    sizes.set(next, bytes.length);
    for (const v of readState(bytes, `the state fragment ${next}`).values) if (v.kind === KIND.kappa) pending.push(labelOf(v.digest));
  }
  return sizes;
}
