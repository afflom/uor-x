#!/usr/bin/env node
// Where a request's evaluation goes: each function's own steps, on the profiling guest.
//
//   node app/host/profile.mjs CATALOG STORE PROFILE_GUEST (UNIT | LANGUAGE REQUEST_FILE)
//
// CATALOG and STORE are what tools/roots.sh writes. PROFILE_GUEST is what `tools/guest.sh profile` prints: the
// guest built to count each node's evaluations and append the counts to its answer. UNIT names an entry of
// examples/checks.json; otherwise LANGUAGE's root answers REQUEST_FILE's bytes. Library loads are answered as
// convert.mjs answers them (host/library.mjs): in a session from the catalog's checkpoint for the root, when it
// names one (host/verdant.mjs), and the steps of every round are summed. The profiling guest is linked with the root's
// skeleton and links code on demand, as the pinned one does (host/kappa.mjs openRoot). Prints each function's
// own steps (the nodes of its body), most first, with its share of the whole, for every function that took a
// step; and the bytes sent, steps and time of each round (a session's rounds after the first send a load reply).
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { checkpointBytes } from "prism-code";
import { CATALOG_SCHEMA, namesOf, openRoot } from "./kappa.mjs";
import { continuing, openLibrary, withLibrary } from "./library.mjs";
import { folderStore, rootOf } from "./verdant.mjs";
import { CHECKS, requestOf } from "./check.mjs";

// The profiling guest writes each count, and the answer's length, as a little-endian u64.
const WORD = BigUint64Array.BYTES_PER_ELEMENT;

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
const name = catalog.roots[rootOf(language)] ? rootOf(language) : "all";
const checkpoint = catalog.checkpoints?.[name];

// Each node's function: a run links a function's code when it first calls it (host/kappa.mjs openRoot), so which
// nodes are whose is told as each is linked, by index, and named by the root's names (host/kappa.mjs namesOf).
const { names } = namesOf(catalog.roots[name], store);
const ownerOf = [];
const told = ({ linked }) => { for (const { index, nodes: [from, to] } of linked) for (let n = from; n < to; n += 1) ownerOf[n] = names.functions[index]; };
const opened = await openRoot(catalog.roots[name], store, { evaluator: readFileSync(guestPath), told });

const steps = new Map();
const rounds = [];
// The answer and its counts, one for each node the instance has linked: a stateless guest counts one round; a
// session's counts are its whole, so far.
const counted = (out, before) => {
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const answerLength = Number(view.getBigUint64(out.byteLength - WORD, true));
  const counts = new Float64Array((out.byteLength - WORD - answerLength) / WORD);
  let total = 0;
  for (let n = 0; n < counts.length; n += 1) {
    counts[n] = Number(view.getBigUint64(answerLength + WORD * n, true));
    const c = counts[n] - (before?.[n] ?? 0);
    steps.set(ownerOf[n], (steps.get(ownerOf[n]) ?? 0) + c);
    total += c;
  }
  return { answer: out.slice(0, answerLength), counts, total };
};
// A round's request (bytes), sent to `run`.
const timed = async (run, request, before) => {
  const started = performance.now();
  const out = await run(request);
  const ms = performance.now() - started;
  const got = counted(out, before);
  rounds.push({ ms, total: got.total, bytes: request.length });
  return got;
};
let dispatch;
if (checkpoint) {
  const session = await opened.open(await checkpointBytes(checkpoint, store));
  let before = null;
  dispatch = continuing(async (r) => {
    const got = await timed(session.step, r, before);
    before = got.counts;
    return got.answer;
  });
} else {
  dispatch = async (r) => (await timed(opened.dispatch, r, null)).answer;
}
const answer = await withLibrary(dispatch, library, request, preload);

const whole = [...steps.values()].reduce((a, b) => a + b, 0);
console.log(`answer: ${Buffer.from(answer).toString().split("\n")[0]}`);
rounds.forEach((r, i) => console.log(`round ${i + 1}: ${r.bytes} bytes, ${r.total} steps, ${Math.round(r.ms)} ms`));
console.log(`${whole} steps in ${steps.size} functions:`);
for (const [f, n] of [...steps].sort((a, b) => b[1] - a[1]).filter(([, n]) => n > 0)) {
  console.log(`  ${(n / whole * 100).toFixed(1).padStart(5)}%  ${n}  ${f}`);
}
