// Linking uor-x's evaluator guest: prism-code's `linkGuest` (model-guest.mjs, 0.11.14), which attaches a program to
// the evaluator as one data segment at `__heap_base`, with one change: it links the guest for a world. app/guest
// serves two: the stateless world (hologram:guest/core-wasm@1, `holo_run` answers a request on its own) and the
// checkpoint world (hologram:guest/core-wasm@3: a session keeps the state the model's step function gives, which
// the host can read as bytes and name by κ, and restore). A linked guest exports exactly its world's functions, so
// prism-code's runtime (compileGuest, runGuest, runStep, readState, restoreState) runs it as it runs any guest.
import { CHECKPOINT_CONTRACT } from "prism-code";
import { journey } from "./prism.mjs";

const { ModelEvalRefused } = await journey("model-eval.mjs");
const refuse = (code, message) => { throw new ModelEvalRefused(code, message); };

const uleb = (n) => { const out = []; let v = n >>> 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v); return out; };
function reader(bytes, at = 0) {
  const r = {
    at,
    byte: () => bytes[r.at++],
    u32: () => { let v = 0, shift = 0, b; do { b = bytes[r.at++]; v |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80); return v >>> 0; },
    i32: () => { let v = 0, shift = 0, b; do { b = bytes[r.at++]; v |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80); if (shift < 32 && (b & 0x40)) v |= -1 << shift; return v; },
    take: (n) => { const out = bytes.subarray(r.at, r.at + n); r.at += n; return out; },
    name: () => new TextDecoder().decode(r.take(r.u32())),
  };
  return r;
}
const sleb = (n) => { const out = []; let v = n | 0; for (;;) { const b = v & 0x7f; v >>= 7; if ((v === 0 && !(b & 0x40)) || (v === -1 && (b & 0x40))) { out.push(b); return out; } out.push(b | 0x80); } };
/** The stateless world, the guest contract prism-code's compileGuest takes by default. */
export const STATELESS_CONTRACT = "hologram:guest/core-wasm@1";
/** Each world's exports, as prism-code's runtime requires them (core.mjs, session.mjs CHECKPOINT_EXPORTS). */
export const WORLD_EXPORTS = Object.freeze({
  [STATELESS_CONTRACT]: Object.freeze(["memory", "holo_alloc", "holo_run"]),
  [CHECKPOINT_CONTRACT]: Object.freeze(["memory", "holo_alloc", "holo_restore", "holo_state", "holo_step"]),
});
const PAGE = 65536;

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
  if (module.length < 8 || module[0] !== 0 || module[1] !== 0x61 || module[2] !== 0x73 || module[3] !== 0x6d) wrong('is not a WebAssembly module');
  const sections = [];
  for (const r = reader(module, 8); r.at < module.length;) { const id = r.byte(); const size = r.u32(); sections.push({ id, body: r.take(size) }); }
  const section = (id) => sections.find((s) => s.id === id);
  if (section(2)) wrong('imports something, and a guest imports nothing');
  if (!section(5) || !section(6) || !section(7)) wrong('has no memory, globals or exports of its own');

  // Globals: each a type, a mutability, and a constant initialiser. Only `i32.const n; end` is read.
  const globals = [];
  { const r = reader(section(6).body); const n = r.u32(); for (let i = 0; i < n; i += 1) { r.byte(); r.byte(); const op = r.byte(); globals.push(op === 0x41 ? r.i32() : null); if (op !== 0x41) wrong('has a global this linker does not read'); if (r.byte() !== 0x0b) wrong('has a global this linker does not read'); } }

  // Exports: keep the contracts' own, and read where the heap begins from the one this linker needs.
  let heapBase = null;
  const kept = [];
  { const r = reader(section(7).body); const n = r.u32(); for (let i = 0; i < n; i += 1) { const start = r.at; const name = r.name(); const kind = r.byte(); const index = r.u32(); if (name === '__heap_base' && kind === 3) heapBase = globals[index]; if (GUEST_EXPORTS.includes(name)) kept.push(section(7).body.subarray(start, r.at)); } }
  if (heapBase === null || heapBase === undefined) wrong('does not export __heap_base');
  if (kept.length !== GUEST_EXPORTS.length) wrong(`does not export ${GUEST_EXPORTS.join(', ')}`);
  section(7).body = Uint8Array.from([...uleb(kept.length), ...kept.flatMap((e) => [...e])]);

  // Memory: at least enough pages for the program, which is initialised when the module is instantiated.
  { const r = reader(section(5).body); if (r.u32() !== 1) wrong('does not define exactly one memory'); const flags = r.byte(); const minimum = r.u32(); const maximum = flags & 1 ? r.u32() : null; const needed = Math.max(minimum, Math.ceil((heapBase + program.length) / PAGE)); if (maximum !== null && needed > maximum) refuse('guest.program', 'the program does not fit the memory the evaluator guest may have'); section(5).body = Uint8Array.from([1, flags, ...uleb(needed), ...(maximum === null ? [] : uleb(maximum))]); }

  // Data: one more active segment, the program, at the heap's first byte.
  const segment = [0, 0x41, ...sleb(heapBase), 0x0b, ...uleb(program.length)];
  const data = section(11);
  if (data) { const r = reader(data.body); const n = r.u32(); const rest = data.body.subarray(r.at); const body = new Uint8Array(uleb(n + 1).length + rest.length + segment.length + program.length); let at = 0; for (const part of [uleb(n + 1), rest, segment, program]) { body.set(part, at); at += part.length; } data.body = body; } else {
    const body = Uint8Array.from([1, ...segment, ...program]);
    const after = sections.findIndex((s) => s.id === 0 && sections.indexOf(s) > sections.findIndex((x) => x.id === 10));
    sections.splice(after < 0 ? sections.length : after, 0, { id: 11, body });
  }
  const count = section(12);
  if (count) count.body = Uint8Array.from(uleb(reader(count.body).u32() + 1));

  const out = [module.subarray(0, 8)];
  for (const s of sections) out.push(Uint8Array.from([s.id, ...uleb(s.body.length)]), s.body);
  const linked = new Uint8Array(out.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of out) { linked.set(part, at); at += part.length; }
  return linked;
}
