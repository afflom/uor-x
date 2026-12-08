#!/usr/bin/env node
// Where a request's evaluation goes: each function's own steps, on the profiling guest.
//
//   node app/host/profile.mjs CATALOG STORE PROFILE_GUEST (UNIT | LANGUAGE REQUEST_FILE)
//
// CATALOG and STORE are what tools/roots.sh writes. PROFILE_GUEST is what `tools/guest.sh profile` prints: the
// guest built to count each node's evaluations and append the counts to its answer. UNIT names an entry of
// examples/checks.json; otherwise LANGUAGE's root answers REQUEST_FILE's bytes. Library loads are answered as
// convert.mjs answers them (host/library.mjs): in a session from the catalog's checkpoint for the root, when it
// names one (host/verdant.mjs), and the steps of every round are summed. Prints each function's
// own steps (the nodes of its body), most first, with its share of the whole, for every function that took a
// step; and the steps and time of each round.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { CHECKPOINT_CONTRACT, checkpointBytes, compileGuest, grantOf, restoreState, runStep } from "prism-code";
import { CATALOG_SCHEMA, programOf } from "./kappa.mjs";
import { LAYOUT, WORD as PROGRAM_WORD, wordsOf } from "./program.mjs";
import { linkGuest } from "./link.mjs";
import { openLibrary, withLibrary } from "./library.mjs";
import { folderStore, ROOT_OF } from "./verdant.mjs";
import { CHECKS, requestOf } from "./check.mjs";

const WORD = 8; // the profiling guest writes each count, and the answer's length, as a little-endian u64

const [catalogPath, storeDir, guestPath, ...rest] = process.argv.slice(2);
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
if (catalog.schema !== CATALOG_SCHEMA) throw new Error(`${catalogPath} is not a ${CATALOG_SCHEMA}`);
const store = folderStore(storeDir);
let language, request, preload = [];
if (rest.length === 1) {
  const unit = JSON.parse(readFileSync(CHECKS, "utf8")).find((u) => u.name === rest[0]);
  if (!unit) throw new Error(`examples/checks.json has no unit ${rest[0]}`);
  language = unit.language;
  const index = catalog.libraries?.[language];
  ({ request, preload } = requestOf(unit, dirname(CHECKS.pathname), index ? openLibrary(index, store) : null));
} else {
  [language] = rest;
  request = new Uint8Array(readFileSync(rest[1]));
}
const index = catalog.libraries?.[language];
const library = index ? openLibrary(index, store) : null;
const name = catalog.roots[ROOT_OF[language] ?? language] ? (ROOT_OF[language] ?? language) : "all";
const { encoded: program } = programOf(catalog.roots[name], store);
const checkpoint = catalog.checkpoints?.[name];
const evaluator = readFileSync(guestPath);

// Each function's nodes: its body is the last node it emitted, so function i owns the nodes after i-1's body.
const view = new DataView(program.bytes.buffer);
const word = (i) => view.getUint32(PROGRAM_WORD * i, true);
const functionsAt = word(LAYOUT.header.functions_at);
const ownerOf = new Uint32Array(program.nodes);
for (let f = 0, from = 0; f < program.functions; f += 1) {
  const body = word(functionsAt + wordsOf("function") * f + LAYOUT.function.body);
  ownerOf.fill(f, from, body + 1);
  from = body + 1;
}

const steps = new Float64Array(program.functions);
const rounds = [];
// The answer and its counts: a stateless guest counts one round; a session's counts are its whole, so far.
const counted = (out, before) => {
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const answerLength = Number(view.getBigUint64(out.byteLength - WORD, true));
  const counts = new Float64Array(program.nodes);
  let total = 0;
  for (let n = 0; n < program.nodes; n += 1) {
    counts[n] = Number(view.getBigUint64(answerLength + WORD * n, true));
    const c = counts[n] - (before?.[n] ?? 0);
    steps[ownerOf[n]] += c;
    total += c;
  }
  return { answer: out.slice(0, answerLength), counts, total };
};
let dispatch;
if (checkpoint) {
  const module = await compileGuest(linkGuest(evaluator, program.bytes, CHECKPOINT_CONTRACT), grantOf(null), CHECKPOINT_CONTRACT);
  const instance = restoreState(new WebAssembly.Instance(module, {}), await checkpointBytes(checkpoint, store));
  let before = null;
  dispatch = async (r) => {
    const started = performance.now();
    const [out] = runStep(instance, r);
    const ms = performance.now() - started;
    const got = counted(out, before);
    before = got.counts;
    rounds.push({ ms, total: got.total });
    return got.answer;
  };
} else {
  const module = await compileGuest(linkGuest(evaluator, program.bytes));
  dispatch = async (r) => {
    const instance = new WebAssembly.Instance(module, {});
    const { memory, holo_alloc, holo_run } = instance.exports;
    const at = holo_alloc(r.length) >>> 0;
    new Uint8Array(memory.buffer, at, r.length).set(r);
    const started = performance.now();
    const packed = BigInt.asUintN(64, holo_run(at, r.length));
    const ms = performance.now() - started;
    const got = counted(new Uint8Array(memory.buffer.slice(Number(packed >> 32n), Number(packed >> 32n) + Number(packed & 0xffffffffn))), null);
    rounds.push({ ms, total: got.total });
    return got.answer;
  };
}
const answer = await withLibrary(dispatch, library, request, preload);

const whole = steps.reduce((a, b) => a + b, 0);
console.log(`answer: ${Buffer.from(answer).toString().split("\n")[0]}`);
rounds.forEach((r, i) => console.log(`round ${i + 1}: ${r.total} steps, ${Math.round(r.ms)} ms`));
console.log(`${whole} steps in ${program.functions} functions:`);
for (const f of [...steps.keys()].sort((a, b) => steps[b] - steps[a]).filter((f) => steps[f] > 0)) {
  console.log(`  ${(steps[f] / whole * 100).toFixed(1).padStart(5)}%  ${steps[f]}  ${program.names[f]}`);
}
