#!/usr/bin/env node
// Code on demand, the guest's half, checked on its own: a guest that starts with no function's code and is given each
// function's code only when a run first calls it answers exactly as the guest linked with the whole program does.
//
//   node app/host/ondemand-test.mjs CATALOG STORE
//
// CATALOG and STORE are what tools/roots.sh writes. For each root of the catalog, its eager program (host/kappa.mjs
// programOf, every function linked) is cut into what an on-demand guest is given (format.json `program.link`):
//   the skeleton: the same header and function table, every function's `linked` 0 and body 0, with no auxiliary
//     words, nodes or pool;
//   the patches: the skeleton's tables are empty, so the eager program's auxiliary words, nodes and pool are already
//     where a patch appending them all puts them, with every reference in them as it is. The first function a run
//     wants comes in the patch that carries them; each later one in a patch of its function entry alone.
// The evaluator guest is instantiated with the skeleton at `__heap_base`, where host/link.mjs linkGuest puts a
// program's data segment: the stock worlds linkGuest serves export no holo_link, holo_wants or holo_resume, and the
// on-demand worlds are not link.mjs's yet. A run is driven as a host linking on demand drives it: holo_run or
// holo_step, then while holo_wants() names a function, holo_link of its patch and holo_resume.
//
// Each answer must be byte-identical to the eager guest's (the root's own, host/kappa.mjs openRoot): the root's
// acceptance vectors (stateless), the units of examples/checks.json the root reads (as host/profile.mjs runs them,
// with library bodies as they ask: in a session from the catalog's checkpoint when the root has one), and a fresh
// session's state and first step, whose initial state is worked out on demand too. A session's state is bound to the SHA-256 of
// the program it belongs to (app/guest/src/state.rs), so the checkpoint is bound to the skeleton for the on-demand
// guest, and their states after a step are compared past that binding. Prints how many functions each run linked of
// the program's total; exits 1 when any answer differs.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { checkpointBytes, decodeResponses, restoreState } from "prism-code";
import { openRoot, programOf, snapshotOf } from "./kappa.mjs";
import { FORMAT, LAYOUT, WORD, evaluatorBytes, magicOf, numbered, wordsOf } from "./program.mjs";
import { PAGE } from "./link.mjs";
import { openLibrary, withLibrary } from "./library.mjs";
import { folderStore, rootOf } from "./verdant.mjs";
import { CHECKS, requestOf } from "./check.mjs";

// A link patch's layout (format.json `program.link`): its header's words and a function entry's, by name and in order.
const LINK = FORMAT.program.link.words;
const LINK_MAGIC = new DataView(magicOf(FORMAT.program.link).buffer).getUint32(0, true);
// A function's `linked` word when its code is not in the program: a patch gives it.
const NOT_LINKED = 0;
// The body word of a function not linked: no node is its body until a patch gives it one.
const NO_BODY = 0;
// What holo_run, holo_step and holo_resume return when the run stops for code, and holo_wants when it has not.
const STOPPED_FOR_CODE = 0n;
const NOTHING_WANTED = 0;
// A returned place, `offset << 32 | length` (the hologram:guest/core-wasm ABI): two u32 halves of a u64.
const HALF = 32n;
const LOW_HALF = (1n << HALF) - 1n;
// The state codec's head (app/guest/src/state.rs): its magic, then the SHA-256 of the program the state belongs to.
const STATE_MAGIC = magicOf(FORMAT.state);
const digestOf = (bytes) => new Uint8Array(createHash("sha256").update(bytes).digest());

const concat = (parts) => new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength))));
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));
/** Words as the program's bytes: u32, little-endian. */
const wordBytes = (words) => {
  const out = new Uint8Array(WORD * words.length);
  const view = new DataView(out.buffer);
  words.forEach((w, i) => view.setUint32(WORD * i, w >>> 0, true));
  return out;
};
/** An entry of a table whose parts are `names`, in order, as its words. */
const entryWords = (names, parts) => names.map((name) => {
  if (parts[name] === undefined) throw new Error(`an entry has no ${name}`);
  return parts[name];
});

/**
 * The eager program `bytes` read into its parts (format.json `program.words`): its header and function entries by
 * name, and its auxiliary words, nodes and pool as the bytes they are.
 */
function partsOf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (i) => view.getUint32(WORD * i, true);
  const header = Object.fromEntries(Object.entries(LAYOUT.header).map(([name, at]) => [name, word(at)]));
  const functions = Array.from({ length: header.functions }, (_, f) => Object.fromEntries(
    Object.entries(LAYOUT.function).map(([name, at]) => [name, word(header.functions_at + wordsOf("function") * f + at)])));
  return {
    header, functions,
    aux: bytes.subarray(WORD * header.aux_at, WORD * header.nodes_at),
    nodes: bytes.subarray(WORD * header.nodes_at, header.pool_at),
    pool: bytes.subarray(header.pool_at, header.total),
  };
}

/** The skeleton of the eager program `parts`: its header and function table, no function linked, no code. */
function skeletonOf({ header, functions }) {
  const tablesAt = header.functions_at + wordsOf("function") * functions.length;
  const head = { ...header, aux_at: tablesAt, nodes_at: tablesAt, pool_at: WORD * tablesAt, total: WORD * tablesAt };
  return wordBytes([
    ...entryWords(FORMAT.program.words.header, head),
    ...functions.flatMap((f) => entryWords(FORMAT.program.words.function, { ...f, body: NO_BODY, linked: NOT_LINKED })),
  ]);
}

/**
 * The patch that links function `f` of the eager program `parts`, carrying the program's code when `withCode` (the
 * first patch an instance is given) and its function entry alone otherwise.
 */
function patchOf(parts, f, withCode) {
  const code = withCode ? parts : { aux: new Uint8Array(), nodes: new Uint8Array(), pool: new Uint8Array() };
  const header = { magic: LINK_MAGIC, functions: 1, aux: code.aux.length / WORD, nodes: code.nodes.length / WORD / wordsOf("node"), pool: code.pool.length };
  const entry = { index: f, ...parts.functions[f] };
  return concat([wordBytes([...entryWords(LINK.header, header), ...entryWords(LINK.function, entry)]), code.aux, code.nodes, code.pool]);
}

/**
 * An instance of the evaluator guest given the skeleton of `parts` at `__heap_base`, as a data segment would put it.
 * Returns `{ instance, linked, drive(packed) }`: `linked` the functions given so far, and `drive` takes what a run
 * returned and links what it wants and resumes it until it has its result, which it returns.
 */
function onDemand(module, parts, skeleton) {
  const instance = new WebAssembly.Instance(module, {});
  const { memory, __heap_base: heapBase, holo_alloc, holo_link, holo_resume, holo_wants } = instance.exports;
  const short = heapBase.value + skeleton.length - memory.buffer.byteLength;
  if (short > 0) memory.grow(Math.ceil(short / PAGE));
  new Uint8Array(memory.buffer, heapBase.value, skeleton.length).set(skeleton);
  const linked = new Set();
  const drive = (packed) => {
    for (let wanted = holo_wants(); wanted !== NOTHING_WANTED; wanted = holo_wants()) {
      if (packed !== STOPPED_FOR_CODE) throw new Error(`a run returned a result while it wants function ${wanted - 1}`);
      const f = wanted - 1;
      if (linked.has(f)) throw new Error(`a run wants function ${f} again after it was linked`);
      const patch = patchOf(parts, f, linked.size === 0);
      const at = holo_alloc(patch.length) >>> 0;
      new Uint8Array(memory.buffer, at, patch.length).set(patch);
      holo_link(at, patch.length);
      linked.add(f);
      packed = BigInt.asUintN(Number(2n * HALF), holo_resume());
    }
    return packed;
  };
  return { instance, linked, drive };
}

/** Write `bytes` into the instance's memory where holo_alloc puts them; returns `[offset, length]`. */
function written(instance, bytes) {
  const at = instance.exports.holo_alloc(bytes.length) >>> 0;
  new Uint8Array(instance.exports.memory.buffer, at, bytes.length).set(bytes);
  return [at, bytes.length];
}

const placeOf = (packed) => [Number(packed >> HALF), Number(packed & LOW_HALF)];

/** One stateless request on a fresh on-demand instance: `{ answer, linked }`. */
function runOnDemand(module, parts, skeleton, request) {
  const run = onDemand(module, parts, skeleton);
  const packed = run.drive(BigInt.asUintN(Number(2n * HALF), run.instance.exports.holo_run(...written(run.instance, request))));
  const [at, length] = placeOf(packed);
  return { answer: new Uint8Array(run.instance.exports.memory.buffer.slice(at, at + length)), linked: run.linked.size };
}

/** A session on an on-demand instance, from `state` (already bound to the skeleton) or fresh: `{ step, state, linked }`. */
function sessionOnDemand(module, parts, skeleton, state) {
  const run = onDemand(module, parts, skeleton);
  if (state) restoreState(run.instance, state);
  return {
    step: async (request) => {
      const packed = run.drive(BigInt.asUintN(Number(2n * HALF), run.instance.exports.holo_step(...written(run.instance, request))));
      const [answer, ...more] = decodeResponses(run.instance.exports.memory.buffer, ...placeOf(packed));
      if (!answer || more.length) throw new Error(`a step answered ${more.length + (answer ? 1 : 0)} responses, not one`);
      return answer;
    },
    state: () => {
      const [at, length] = placeOf(run.drive(BigInt.asUintN(Number(2n * HALF), run.instance.exports.holo_state())));
      return new Uint8Array(run.instance.exports.memory.buffer.slice(at, at + length));
    },
    linked: () => run.linked.size,
  };
}

/** A state of the program `from` bound to the program `to` instead: its head names `to`'s digest. */
function rebound(state, from, to) {
  const head = concat([STATE_MAGIC, digestOf(from)]);
  if (!same(state.subarray(0, head.length), head)) throw new Error("a state is not bound to the program it was taken from");
  return concat([STATE_MAGIC, digestOf(to), state.subarray(head.length)]);
}
/** A state past its head: the value, whichever program it is bound to. */
const valueOf = (state) => state.subarray(STATE_MAGIC.length + digestOf(new Uint8Array()).length);

const [catalogPath, storeDir] = process.argv.slice(2);
if (!catalogPath || !storeDir) throw new Error("usage: node app/host/ondemand-test.mjs CATALOG STORE");
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
const store = folderStore(storeDir);
const units = JSON.parse(readFileSync(CHECKS, "utf8"));
const module = new WebAssembly.Module(evaluatorBytes());
let differs = 0;
const report = (what, identical, detail) => {
  if (!identical) differs += 1;
  console.log(`  ${identical ? "identical" : "DIFFERS"}  ${what}: ${detail}`);
};

for (const [name, label] of Object.entries(catalog.roots)) {
  const { encoded } = programOf(label, store);
  const parts = partsOf(encoded.bytes);
  const skeleton = skeletonOf(parts);
  const total = parts.functions.length;
  const eager = await openRoot(label, store);
  console.log(`${name}: ${total} functions, ${parts.nodes.length / WORD / wordsOf("node")} nodes`);

  // The acceptance vectors, each a stateless request on a fresh instance.
  for (const [i, { request }] of snapshotOf(label, store).program.application.acceptanceVectors.entries()) {
    const want = await eager.dispatch(request);
    const got = runOnDemand(module, parts, skeleton, request);
    report(`vector ${i + 1}`, same(got.answer, want), `linked ${got.linked} of ${total} functions`);
  }

  // The units this root reads, with the library bodies they ask for: in a session from the checkpoint when the root
  // has one, on the same instance across the rounds, else each round stateless on a fresh instance.
  const checkpoint = catalog.checkpoints?.[name];
  const state = checkpoint ? await checkpointBytes(checkpoint, store) : null;
  const reads = (unit) => (catalog.roots[rootOf(unit.language)] ? rootOf(unit.language) : "all") === name;
  for (const unit of units.filter(reads)) {
    const index = catalog.libraries?.[unit.language];
    const library = index ? openLibrary(index, store) : null;
    const { request, preload } = requestOf(unit, dirname(CHECKS.pathname), library);
    let want, got, detail;
    if (state) {
      const eagerSession = await eager.open(state);
      want = await withLibrary(eagerSession.step, library, request, preload);
      const session = sessionOnDemand(module, parts, skeleton, rebound(state, encoded.bytes, skeleton));
      got = await withLibrary(session.step, library, request, preload);
      const kept = same(valueOf(session.state()), valueOf(eagerSession.state()));
      if (!kept) got = new Uint8Array();
      detail = `from the checkpoint, ${kept ? "the same state after, " : "ANOTHER STATE after, "}linked ${session.linked()} of ${total} functions`;
    } else {
      const rounds = [];
      want = await withLibrary(eager.dispatch, library, request, preload);
      got = await withLibrary(async (r) => { const run = runOnDemand(module, parts, skeleton, r); rounds.push(run.linked); return run.answer; }, library, request, preload);
      detail = `stateless, linked ${rounds.join(", ")} of ${total} functions in its ${rounds.length} rounds`;
    }
    report(`unit ${unit.name}`, same(got, want), detail);
  }

  // A fresh session: its initial state, worked out on demand when the state is asked for first (as host/kappa.mjs
  // settledState asks) or when a step is, and the first step on it.
  if (eager.session) {
    const none = new Uint8Array();
    const eagerSession = await eager.open();
    const initial = sessionOnDemand(module, parts, skeleton, null);
    report("fresh session state", same(valueOf(initial.state()), valueOf(eagerSession.state())), `linked ${initial.linked()} of ${total} functions`);
    const want = await eagerSession.step(none);
    const session = sessionOnDemand(module, parts, skeleton, null);
    const got = await session.step(none);
    const kept = same(valueOf(session.state()), valueOf(eagerSession.state()));
    report("fresh session step", same(got, want) && kept, `${kept ? "the same state after" : "ANOTHER STATE after"}, linked ${session.linked()} of ${total} functions`);
  }
}
if (differs) console.log(`${differs} answers differ`);
process.exitCode = differs ? 1 : 0;
