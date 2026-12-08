// Linking uor-x's evaluator guest: prism-code's `linkGuest` (model-guest.mjs, at the version package.json pins), which attaches a program to
// the evaluator as one data segment at `__heap_base`, with one change: it links the guest for a world. app/guest
// serves the stateless world (hologram:guest/core-wasm@1, `holo_run` answers a request on its own) and the
// checkpoint world (hologram:guest/core-wasm@3: a session keeps the state the model's step function gives, which
// the host can read as bytes and name by κ, and restore), and uor-x's on-demand world of each (`ON_DEMAND`), whose
// guest is linked with a root's skeleton program and links each function's code when a call first needs it. A linked
// guest exports exactly its world's functions, so prism-code's runtime (compileGuest, runGuest, runStep, readState,
// restoreState) runs a stock world's guest as it runs any guest.
import { CHECKPOINT_CONTRACT, compileGuest, grantOf } from "prism-code";
import { journey } from "./prism.mjs";

const { ModelEvalRefused } = await journey("model-eval.mjs");
const refuse = (code, message) => { throw new ModelEvalRefused(code, message); };

// The WebAssembly Core Specification 2.0's binary format, as this linker reads and writes it: LEB128 numbers (5.2.2),
// 7 bits a byte, the top bit saying more follow and the next one a signed number's sign; the module's preamble, its
// magic and version (5.5.16); the section ids (5.5.2); the opcodes a constant initialiser uses (5.4.1, 5.4.6); an
// export's kind (5.5.10); a memory's limits flag (5.3.7); an active data segment of memory 0 (5.5.14); and the page
// memory grows by (2.3.8).
const LEB_BITS = 7;
const LEB_LOW = (1 << LEB_BITS) - 1;
const LEB_MORE = 1 << LEB_BITS;
const LEB_SIGN = 1 << (LEB_BITS - 1);
const I32_BITS = 32;
const PREAMBLE = Uint8Array.of(0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00);
const MAGIC_BYTES = 4;
const SECTION = Object.freeze({ custom: 0, import: 2, memory: 5, global: 6, export: 7, code: 10, data: 11, dataCount: 12 });
const I32_CONST = 0x41;
const END = 0x0b;
const EXPORT_GLOBAL = 3;
const HAS_MAXIMUM = 1;
const ACTIVE_MEMORY_0 = 0;
export const PAGE = 65536;

const uleb = (n) => { const out = []; let v = n >>> 0; do { let b = v & LEB_LOW; v >>>= LEB_BITS; if (v) b |= LEB_MORE; out.push(b); } while (v); return out; };
function reader(bytes, at = 0) {
  const r = {
    at,
    byte: () => bytes[r.at++],
    u32: () => { let v = 0, shift = 0, b; do { b = bytes[r.at++]; v |= (b & LEB_LOW) << shift; shift += LEB_BITS; } while (b & LEB_MORE); return v >>> 0; },
    i32: () => { let v = 0, shift = 0, b; do { b = bytes[r.at++]; v |= (b & LEB_LOW) << shift; shift += LEB_BITS; } while (b & LEB_MORE); if (shift < I32_BITS && (b & LEB_SIGN)) v |= -1 << shift; return v; },
    take: (n) => { const out = bytes.subarray(r.at, r.at + n); r.at += n; return out; },
    name: () => new TextDecoder().decode(r.take(r.u32())),
  };
  return r;
}
const sleb = (n) => { const out = []; let v = n | 0; for (;;) { const b = v & LEB_LOW; v >>= LEB_BITS; if ((v === 0 && !(b & LEB_SIGN)) || (v === -1 && (b & LEB_SIGN))) { out.push(b); return out; } out.push(b | LEB_MORE); } };
/** The stateless world, the guest contract prism-code's compileGuest takes by default. */
export const STATELESS_CONTRACT = "hologram:guest/core-wasm@1";
/**
 * uor-x's own worlds, each a stock world whose guest is linked with a skeleton program and links its code on demand
 * (host/kappa.mjs openRoot): the stock world's exports, and `holo_link` (apply a link patch the host wrote),
 * `holo_wants` (the function a stopped call waits for, plus one, or 0) and `holo_resume` (continue the stopped call).
 * A session's state is read on demand too (app/guest/format.json `state`, a value held elsewhere by κ), so the
 * checkpoint world adds `holo_needs` (the place of the κ a stopped call waits for, or 0) and `holo_supply` (give it
 * the fragment the κ names, which the host wrote).
 */
export const ON_DEMAND = Object.freeze({ [STATELESS_CONTRACT]: "uor-x:guest/on-demand@1", [CHECKPOINT_CONTRACT]: "uor-x:guest/on-demand@3" });
const LINKING = Object.freeze({
  [STATELESS_CONTRACT]: Object.freeze(["holo_link", "holo_wants", "holo_resume"]),
  [CHECKPOINT_CONTRACT]: Object.freeze(["holo_link", "holo_wants", "holo_resume", "holo_needs", "holo_supply"]),
});
/** Each stock world's exports, as prism-code's runtime requires them (core.mjs, session.mjs CHECKPOINT_EXPORTS). */
const STOCK_EXPORTS = Object.freeze({
  [STATELESS_CONTRACT]: Object.freeze(["memory", "holo_alloc", "holo_run"]),
  [CHECKPOINT_CONTRACT]: Object.freeze(["memory", "holo_alloc", "holo_restore", "holo_state", "holo_step"]),
});
/** Each world's exports: the stock worlds' and uor-x's on-demand ones (`ON_DEMAND`). */
export const WORLD_EXPORTS = Object.freeze({
  ...STOCK_EXPORTS,
  ...Object.fromEntries(Object.entries(ON_DEMAND).map(([stock, world]) => [world, Object.freeze([...STOCK_EXPORTS[stock], ...LINKING[stock]])])),
});

/**
 * A linked guest compiled for the world `contract`: a stock world's by prism-code's runtime (`compileGuest`, which
 * checks its exports), an on-demand world's (`ON_DEMAND`) by the same steps here, since prism-code's runtime knows
 * only its own worlds: it compiles, imports nothing, and exports exactly the world's functions.
 */
export async function compileWorld(guest, contract) {
  if (Object.hasOwn(STOCK_EXPORTS, contract)) return compileGuest(guest, grantOf(null), contract);
  if (!Object.hasOwn(WORLD_EXPORTS, contract)) refuse("guest.evaluator", `no world ${contract}`);
  const module = await WebAssembly.compile(guest);
  if (WebAssembly.Module.imports(module).length) refuse("guest.evaluator", "the guest imports something, and a guest imports nothing");
  const exported = WebAssembly.Module.exports(module).map((e) => e.name).sort();
  const expected = [...WORLD_EXPORTS[contract]].sort();
  if (exported.length !== expected.length || exported.some((n, i) => n !== expected[i])) refuse("guest.evaluator", `the guest exports ${exported.join(", ")}, not ${contract}'s ${expected.join(", ")}`);
  return module;
}
/** A WebAssembly module's sections, each `{ id, body }`, in order; `wrong(why)` refuses bytes that are not a module. */
function sectionsOf(module, wrong) {
  if (module.length < PREAMBLE.length || PREAMBLE.subarray(0, MAGIC_BYTES).some((b, i) => module[i] !== b)) wrong('is not a WebAssembly module');
  const sections = [];
  for (const r = reader(module, PREAMBLE.length); r.at < module.length;) { const id = r.byte(); const size = r.u32(); sections.push({ id, body: r.take(size) }); }
  return sections;
}

/**
 * The program a guest `linkGuest` made carries: its last data segment, the one linkGuest attaches at `__heap_base`. So a
 * host that holds a guest takes its program from it rather than reading the program again. Each data segment is read
 * as linkGuest writes one, active in memory 0 at an `i32.const` offset; a guest with another is refused.
 */
export function programOf(guest) {
  const wrong = (why) => refuse('guest.evaluator', `the guest ${why}`);
  const data = sectionsOf(new Uint8Array(guest), wrong).find((s) => s.id === SECTION.data);
  if (!data) wrong('has no program');
  const r = reader(data.body);
  let program = null;
  for (let n = r.u32(), i = 0; i < n; i += 1) {
    if (r.u32() !== ACTIVE_MEMORY_0 || r.byte() !== I32_CONST) wrong('has a data segment this linker does not read');
    r.i32();
    if (r.byte() !== END) wrong('has a data segment this linker does not read');
    program = r.take(r.u32());
  }
  if (!program) wrong('has no program');
  return program;
}

/**
 * The app's guest: `evaluator` with `program` attached, exporting the functions of the world `contract`. Throws
 * `guest.evaluator` for a module that is not the evaluator guest's shape: no `__heap_base`, an import, or a memory
 * it does not define.
 */
export function linkGuest(evaluator, program, contract = STATELESS_CONTRACT) {
  const GUEST_EXPORTS = WORLD_EXPORTS[contract];
  if (!GUEST_EXPORTS) refuse('guest.evaluator', `the evaluator guest serves no world ${contract}`);
  const wrong = (why) => refuse('guest.evaluator', `the evaluator guest ${why}`);
  const module = new Uint8Array(evaluator);
  const sections = sectionsOf(module, wrong);
  const section = (id) => sections.find((s) => s.id === id);
  if (section(SECTION.import)) wrong('imports something, and a guest imports nothing');
  if (!section(SECTION.memory) || !section(SECTION.global) || !section(SECTION.export)) wrong('has no memory, globals or exports of its own');

  // Globals: each a type, a mutability, and a constant initialiser. Only `i32.const n; end` is read.
  const globals = [];
  { const r = reader(section(SECTION.global).body); const n = r.u32(); for (let i = 0; i < n; i += 1) { r.byte(); r.byte(); const op = r.byte(); globals.push(op === I32_CONST ? r.i32() : null); if (op !== I32_CONST) wrong('has a global this linker does not read'); if (r.byte() !== END) wrong('has a global this linker does not read'); } }

  // Exports: keep the contracts' own, and read where the heap begins from the one this linker needs.
  let heapBase = null;
  const kept = [];
  { const r = reader(section(SECTION.export).body); const n = r.u32(); for (let i = 0; i < n; i += 1) { const start = r.at; const name = r.name(); const kind = r.byte(); const index = r.u32(); if (name === '__heap_base' && kind === EXPORT_GLOBAL) heapBase = globals[index]; if (GUEST_EXPORTS.includes(name)) kept.push(section(SECTION.export).body.subarray(start, r.at)); } }
  if (heapBase === null || heapBase === undefined) wrong('does not export __heap_base');
  if (kept.length !== GUEST_EXPORTS.length) wrong(`does not export ${GUEST_EXPORTS.join(', ')}`);
  section(SECTION.export).body = Uint8Array.from([...uleb(kept.length), ...kept.flatMap((e) => [...e])]);

  // Memory: at least enough pages for the program, which is initialised when the module is instantiated.
  { const r = reader(section(SECTION.memory).body); if (r.u32() !== 1) wrong('does not define exactly one memory'); const flags = r.byte(); const minimum = r.u32(); const maximum = flags & HAS_MAXIMUM ? r.u32() : null; const needed = Math.max(minimum, Math.ceil((heapBase + program.length) / PAGE)); if (maximum !== null && needed > maximum) refuse('guest.program', 'the program does not fit the memory the evaluator guest may have'); section(SECTION.memory).body = Uint8Array.from([1, flags, ...uleb(needed), ...(maximum === null ? [] : uleb(maximum))]); }

  // Data: one more active segment, the program, at the heap's first byte.
  const segment = [ACTIVE_MEMORY_0, I32_CONST, ...sleb(heapBase), END, ...uleb(program.length)];
  const data = section(SECTION.data);
  if (data) { const r = reader(data.body); const n = r.u32(); const rest = data.body.subarray(r.at); const body = new Uint8Array(uleb(n + 1).length + rest.length + segment.length + program.length); let at = 0; for (const part of [uleb(n + 1), rest, segment, program]) { body.set(part, at); at += part.length; } data.body = body; } else {
    const body = Uint8Array.from([1, ...segment, ...program]);
    const after = sections.findIndex((s) => s.id === SECTION.custom && sections.indexOf(s) > sections.findIndex((x) => x.id === SECTION.code));
    sections.splice(after < 0 ? sections.length : after, 0, { id: SECTION.data, body });
  }
  const count = section(SECTION.dataCount);
  if (count) count.body = Uint8Array.from(uleb(reader(count.body).u32() + 1));

  const out = [module.subarray(0, PREAMBLE.length)];
  for (const s of sections) out.push(Uint8Array.from([s.id, ...uleb(s.body.length)]), s.body);
  const linked = new Uint8Array(out.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of out) { linked.set(part, at); at += part.length; }
  return linked;
}
