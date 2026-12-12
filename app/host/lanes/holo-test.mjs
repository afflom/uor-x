// Holos and computations (holo.mjs): a holo names its kernel, entries, data and targets by κ and opens reading only
// those; a computation links an entry and a request into one κ, its opening drives the entry as plans on each backend
// (every step held to the width-1 reference), the answer is the same object on every backend and at every slice, and
// opening it again reads the kept answer. Run from app/host with LEXLEAN set (the reference and the content form read
// the lanes snapshot):
//
//   BACKENDS=native,wasm-simd128 node lanes/holo-test.mjs [LOWERED.ndjson REQUEST.json EXPECTED.json ...]
//
// Two packages built here (stored with kernel-store.mjs putKernel) always run. Each LOWERED is uorx-lower's
// `--functions` lines for a compiled package (rust/intake), stored with storeKernel; each of its entries (or only
// those named in ENTRIES, comma-separated) runs as a computation with REQUEST (rust/intake/tests/lanes.mjs's request)
// as what the host answers its imports from, and its outcome, detail, stdout, stderr and end must be the ones
// EXPECTED gives (what rust/intake/tests/lanes.mjs printed for the same LOWERED and REQUEST at width 1).
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson } from "prism-code";
import { column, putChannels } from "../blocks/content.mjs";
import { folderStore } from "../verdant.mjs";
import { COMPUTATION_SCHEMA, HOLO_SCHEMA, OUTCOME_SCHEMA, openComputation, openHolo, storeComputation, storeHolo } from "./holo.mjs";
import { putKernel, storeKernel } from "./kernel-store.mjs";
import { readChannels } from "./plan.mjs";
import { openReference } from "./reference.mjs";
import { ctor, items, list, nat, record, valueKappa } from "./value.mjs";
import { closeBackends, openBackends } from "./width.mjs";

const R = (name, ...a) => ctor(`Rule::${name}`, ...a);
const word = (n) => R("Value.word", nat(n));
const ok = (n) => R("Cell.outcome", R("Outcome.ok", word(n)));
const u32 = R("Ty.integer", nat(32), false);
const reg = (i) => R("Operand.register", nat(i));
const constant = (n) => R("Operand.constant", word(n));
const block = (statements, terminator) => record({ statements: list(statements), terminator });
const binary = (to, op, a, b) => R("Stmt.binary", nat(to), R(`Op2.${op}`), u32, a, b);
const call = (callee, args, result, next) => R("Term.call", nat(callee), list(args), nat(result), nat(next), R("Unwind.continue"));
const arm = (value, target) => record({ value: nat(value), target: nat(target) });
const ret = (given) => R("Term.return", given);
const kernelOf = (functions) => record({ functions: list(functions.map((blocks) => record({ blocks: list(blocks) }))), entry: nat(0), statics: list([]) });
const RULE = (name, ...a) => R(`Rule.${name}`, ...a);
const nats = (ns) => list(ns.map(nat));

// Package A, shaped as a compiled one: function 0 is the entry, switching on register 0 (the entry's index, from the
// entry's own one-cell channel) to call one of the others on a constant.
const GIVEN = 7;
const square = [block([binary(1, "mul", reg(0), reg(0))], ret(reg(1)))];
const cube = [block([binary(1, "mul", reg(0), reg(0)), binary(2, "mul", reg(1), reg(0))], ret(reg(2)))];
const NAMES = ["square", "cube"];
const [SQUARE, CUBE] = [1, 2];
const packageA = kernelOf([
  [
    block([], R("Term.switch", reg(0), list(NAMES.map((_, i) => arm(i, i + 1))), nat(NAMES.length + 1))),
    block([], call(SQUARE, [constant(GIVEN)], 1, NAMES.length + 2)),
    block([], call(CUBE, [constant(GIVEN)], 1, NAMES.length + 2)),
    block([], R("Term.unreachable")),
    block([], ret(reg(1))),
  ],
  square,
  cube,
]);
const fieldsA = { entries: NAMES.map((name, index) => ({ name, index, should_panic: null })), host: {}, coverage: {} };
const EXPECTED_A = { square: GIVEN ** 2, cube: GIVEN ** 3 };

// Package B: one entry with no channel of its own, whose lanes are the request's elements, each squared by a call.
const packageB = kernelOf([[block([], call(1, [reg(0)], 1, 1)), block([], ret(reg(1)))], square]);
const fieldsB = { entries: [{ name: "squares", index: 0, should_panic: null }], host: {}, coverage: {} };
const REQUEST = Array.from({ length: 37 }, (_, i) => i * 3 + 1);

// The sweeps per round: the answer is the same object at each.
const SLICES = (process.env.SLICES ?? "1,4096").split(",").map(Number);
// The guest profile the packages are compiled for (rust/intake/tests/packages.rs TARGET and RUSTFLAGS).
const GUEST = { target: "wasm32-wasip1", features: ["simd128", "exception-handling", "tail-call"], panic: "unwind" };

const show = (v) => JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() : x));
const freshStore = (name) => folderStore(mkdtempSync(join(tmpdir(), `lanes-holo-${name}-`)));
let failed = 0;
const check = (holds, what) => {
  console.log(`${holds ? "ok" : "FAIL"} ${what}`);
  if (!holds) failed += 1;
};
const refuses = async (run, what) => {
  try {
    await run();
  } catch {
    return check(true, what);
  }
  check(false, what);
};
/** `store`, counting what is read from it and answering `altered` labels with other bytes. */
const watched = (store, altered = new Set()) => {
  const read = new Set();
  return { ...store, read, get: (label) => (read.add(label), altered.has(label) ? new TextEncoder().encode("{}") : store.get(label)) };
};
// How much of a refusal's message a failed check shows (an executor's message may print a whole program).
const ERROR_SHOWN = 300;
const outcomeOf = (cell) => cell.a[0].c.slice("Rule::Outcome.".length);

const reference = await openReference({ verdant: false });
const { backends, missing } = await openBackends((process.env.BACKENDS ?? "native,wasm-simd128,webgpu").split(","));
for (const { name, reason } of missing) console.log(`${name}: absent (${reason})`);

/**
 * Store the holo `build(store, backends)` gives (checked on every backend) and the computation of `entry` on
 * `options`, in a fresh store per backend and slice, and open it there twice on that backend alone. Gives the answers,
 * after checking every one is the same object and every step was a run on that backend that agreed with the reference.
 */
async function computeEverywhere(what, build, entry, options) {
  const answers = [];
  for (const backend of backends)
    for (const slice of SLICES) {
      const store = freshStore(backend.name);
      const holo = await build(store, backends);
      const label = storeComputation(store, holo, entry, options);
      const started = Date.now();
      let first;
      try {
        first = await openComputation(store, label, { backends: [backend], reference, slice });
      } catch (error) {
        check(false, `${what} on ${backend.name}, slice ${slice}: ${error.message.slice(0, ERROR_SHOWN)}`);
        continue;
      }
      const ms = Date.now() - started;
      const steps = first.plans.filter((p) => p.verdict !== "kept");
      check(first.verdict === "computed" && steps.length > 0 && steps.every((p) => p.backend === backend.name && p.verdict === "agree"), `${what} on ${backend.name}, slice ${slice}: every one of ${first.plans.length} steps ran on ${backend.name} and agreed with the reference (${ms} ms)`);
      const again = await openComputation(store, label, { backends: [], slice });
      check(again.verdict === "kept" && again.label === first.label && again.plans.length === 0, `${what} on ${backend.name}, slice ${slice}: opening it again reads the kept answer`);
      answers.push({ backend: backend.name, slice, store, label, answer: first });
    }
  check(answers.length === backends.length * SLICES.length && answers.every((a) => a.answer.label === answers[0].answer.label && a.label === answers[0].label), `${what}: the computation and its answer are one κ on every backend and slice`);
  return answers;
}

try {
  // ---- Package A: the holo and what opening it reads.
  const buildA = (store, checked) => storeHolo(store, {
    kernel: putKernel(store, packageA, fieldsA),
    data: putChannels(store, { elements: column({ bits: 32 }, REQUEST.map(BigInt)) }),
    backends: checked,
    guest: GUEST,
  });
  const store = freshStore("a");
  const label = await buildA(store, backends);
  const reading = watched(store);
  const holo = openHolo(reading, label);
  check(holo.holo.schema === HOLO_SCHEMA && Object.values(holo.holo).every((v) => typeof v === "string"), "the holo names its kernel, entries, data and targets by κ and inlines nothing");
  check(show(holo.targets.backends.map((b) => b.backend)) === show(backends.map((b) => b.name)) && holo.targets.backends.every((b) => b.vectorBytes > 0), "the targets name each backend it was checked on, with its width");
  check(canonicalJson(holo.targets.guest) === canonicalJson(GUEST), "the targets name the guest profile it was compiled for");
  const read = [...reading.read];
  // The kernel's opening reads its root, the root's own objects, its tables' manifests and the columns of each table
  // that has entries, which its slices are read from (kernel-store.mjs openKernel).
  const { root } = holo.kernel;
  const tables = [root.functions, root.statics];
  const tableColumns = tables.filter((t) => t.count > 0).flatMap((t) => Object.values(JSON.parse(new TextDecoder().decode(store.get(t.kappa))).columns).map((c) => c.kappa));
  const kernelParts = [holo.holo.kernel, root.entries, root.host, root.coverage, ...tables.map((t) => t.kappa), ...tableColumns];
  const parts = [label, holo.holo.entries, holo.holo.targets, ...kernelParts, holo.holo.data];
  check(read.length === new Set(parts).size && parts.every((p) => read.includes(p)), "opening reads the holo, its entries and targets, the kernel's root and tables, and the data manifest, and nothing else");
  check(holo.entries.map((e) => e.name).join() === NAMES.join() && new Set(holo.entries.map((e) => e.rule)).size === 1, "the entries are the kernel's, every one started by one rule object");
  const started = holo.rule("cube");
  check(started.c === "Rule::Rule.start" && started.a[0] === holo.kernel && show(started.a[1]) === show(nats([0])), "an entry's rule, read when asked, starts the opened kernel");
  check(show(holo.arguments("cube")) === show(list([list([ok(1)])])), "an entry's own channel holds its index");
  check(valueKappa(await holo.kernel.materialize()) === valueKappa(packageA), "the kernel reads back from its root");
  check(holo.data().elements.count === REQUEST.length, "the data reads back from its manifest");
  await refuses(() => openHolo(watched(store, new Set([holo.holo.entries])), label), "an altered entries table is refused");
  await refuses(() => openHolo(watched(store, new Set([holo.holo.targets])), label), "altered targets are refused");
  await refuses(() => openHolo(watched(store, new Set([label])), label), "an altered holo is refused");
  const lazy = openHolo(watched(store, new Set([await holo.kernel.functionKappa(CUBE), holo.entries[0].rule])), label);
  check(lazy.kernel.counts.functions === items(packageA.fields.functions).length, "a holo whose function and rule are altered still opens: nothing is read before it is asked for");
  await refuses(() => lazy.kernel.function(CUBE), "the altered function is refused when asked for");
  await refuses(() => lazy.rule("cube"), "the altered rule is refused when asked for");
  await refuses(() => storeComputation(store, label, "absent"), "a computation of an entry the holo lacks is refused");
  await refuses(() => storeComputation(store, label, "cube", { channels: list([list([ok(1)])]) }), "a request with channels the entries do not read is refused");

  // ---- Package A's computations.
  for (const name of NAMES) {
    const [{ store: s, label: c, answer }] = await computeEverywhere(`package A, ${name}`, buildA, name, {});
    check(JSON.parse(new TextDecoder().decode(s.get(c))).schema === COMPUTATION_SCHEMA && answer.answer.schema === OUTCOME_SCHEMA && answer.answer.computation === c, `package A, ${name}: the answer names its computation`);
    const [cell] = items(items(readChannels(s, answer.answer.channels))[0]);
    check(show(cell) === show(ok(EXPECTED_A[name])), `package A, ${name}: the answer is ${EXPECTED_A[name]}`);
  }

  // ---- Package B: a request's channel.
  const buildB = (s, checked) => storeHolo(s, { kernel: putKernel(s, packageB, fieldsB), entries: [{ name: "squares", arguments: list([]) }], requestChannels: 1, backends: checked, guest: GUEST });
  const request = { channels: list([list(REQUEST.map(ok))]) };
  const [b] = await computeEverywhere("package B, squares of the request", buildB, "squares", request);
  const expectedB = await reference.run(RULE("compose", RULE("start", packageB, nats([0])), RULE("compose", RULE("foldN", nat(REQUEST.length), packageB, nat(0)), RULE("settle", nat(0)))), request.channels);
  check(show(readChannels(b.store, b.answer.answer.channels)) === show(expectedB) && show(items(items(expectedB)[0])) === show(REQUEST.map((x) => ok(x * x))), "package B: the answer is the request squared, as the reference's whole run gives it");
  const holoB = openHolo(b.store, JSON.parse(new TextDecoder().decode(b.store.get(b.label))).holo);
  check(holoB.entries[0].rule === holo.entries[0].rule, "an entry's stored rule names its kernel by reference: package A's and B's start rules are one object");
  const other = storeComputation(b.store, await buildB(b.store, backends), "squares", { channels: list([list(REQUEST.slice(1).map(ok))]) });
  check(other !== b.label, "package B: another request is another computation");

  // ---- Compiled packages, each entry's answer the width-1 run's.
  const only = process.env.ENTRIES ? new Set(process.env.ENTRIES.split(",")) : null;
  const given = process.argv.slice(2);
  const PER_PACKAGE = ["lowered", "request", "expected"].length;
  if (given.length % PER_PACKAGE) throw new Error("each compiled package is given as LOWERED.ndjson REQUEST.json EXPECTED.json");
  for (let at = 0; at < given.length; at += PER_PACKAGE) {
    const [lowered, requestPath, expectedPath] = given.slice(at, at + PER_PACKAGE);
    const effects = JSON.parse(readFileSync(requestPath, "utf8"));
    const expected = new Map(JSON.parse(readFileSync(expectedPath, "utf8")).entries.map((e) => [e.name, e]));
    const build = async (s, checked) => storeHolo(s, { kernel: await storeKernel(s, lowered), backends: checked, guest: GUEST });
    const listing = freshStore("lowered");
    const entries = openHolo(listing, await build(listing, backends)).entries.filter((e) => !only || only.has(e.name));
    for (const entry of entries) {
      const [first] = await computeEverywhere(entry.name, build, entry.name, { effects });
      if (!first) continue;
      const [cell] = items(items(readChannels(first.store, first.answer.answer.channels))[0]);
      const [lane] = first.answer.answer.lanes;
      const bytesOf = (label) => Array.from(first.store.get(label));
      const got = { outcome: outcomeOf(cell), detail: show(cell.a[0].a[0]), stdout: bytesOf(lane.stdout), stderr: bytesOf(lane.stderr), ended: lane.ended };
      const want = expected.get(entry.name);
      const same = want && Object.keys(got).every((k) => canonicalJson(got[k]) === canonicalJson(want[k]));
      const wrote = got.stdout.length ? `, wrote ${JSON.stringify(new TextDecoder().decode(Uint8Array.from(got.stdout)))}` : "";
      check(same, `${entry.name}: ${got.outcome}${entry.should_panic ? " (should panic)" : ""}${wrote}, as the width-1 run gives`);
    }
  }
} finally {
  await closeBackends(backends);
}
console.log(failed ? `${failed} failed` : "every holo check holds");
process.exitCode = failed ? 1 : 0;
