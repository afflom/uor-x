#!/usr/bin/env node
// Run a lowered package as one lane per entry point, and give each entry point's outcome and what it wrote.
//
//   [UORX_LANES_BACKEND=reference|native|wasm-simd128|webgpu] [UORX_LANES_WORKERS=N] node rust/intake/tests/lanes.mjs LOWERED.ndjson STORE_DIR
//     [LANES_HOST_DIR] [REQUEST.json]
//
// LOWERED is uorx-lower's `--functions` lines. The kernel is stored in the κ store at STORE_DIR as a graph of κ
// objects (kernel-store.mjs storeKernel), opened from its root's κ (openKernel), and run from that: what runs is the
// stored form. LANES_HOST_DIR is the directory of app/host/lanes (execute.mjs, width.mjs, reference.mjs, imports.mjs,
// value.mjs, kernel-store.mjs; its parent's verdant.mjs gives the folder store); by default this checkout's.
//
// Each entry point runs as the one lane of its own run: its channel-0 cell is the entry's index, which the kernel's
// entry function switches on. Lanes never share state (every lane has its own memory and its own host answers), so a
// lane's outcome is the same whether it runs beside the others or alone. The entries spread over the host's cores, one
// worker thread per core (`os.availableParallelism`, or UORX_LANES_WORKERS where memory holds fewer kernels), each
// opening the stored kernel from its root.
//
// What runs the rules is UORX_LANES_BACKEND, `reference` by default (until the executor runs the test packages
// faster):
// * a backend of width.mjs runs each rule with the executor (execute.mjs) over the opened stored kernel, which reads
//   a function from the store when a lane first reaches it, so a kernel of any size runs without being loaded whole
//   (Boa's reaches about 69 thousand functions);
// * `reference` runs each rule on the lane rule language's reference runner (reference.mjs), which takes the kernel
//   as one value: the stored kernel with every function the entry cannot reach emptied (the root's
//   `entries[i].functions`, Kernel::reached in rust/intake/src/rule.rs), the same steps for that lane and function
//   indices unchanged, materialized for each entry.
//
// The host drive is lanes/INTERFACE.md's (reference.mjs `drive`), and a waiting lane is answered by the host's imports
// (imports.mjs, C10) from REQUEST: `args` and `env` (strings), `stdin` (a string), `clock` ({ realtime, monotonic },
// nanoseconds as decimal strings), `utc_offset` (the local time zone, seconds east of UTC) and `seed` (a string).
//
// Prints one JSON object: { entries: [{ name, should_panic, outcome: "ok" | "raised" | "faulted", detail, stdout,
// stderr (byte arrays), ended (how the host ended the lane, or null), seconds (the entry's run), functions (on the
// executor, how many functions its lane reached: each entry opens the stored kernel afresh, so it reads only those;
// null on the reference) }] }.
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const [loweredPath, storeDir, hostDir, requestPath] = process.argv.slice(2);
// The runner by default, and the name that picks the reference runner instead of a backend.
const DEFAULT_BACKEND = "reference";
const REFERENCE = "reference";
const MS_PER_SECOND = 1000;
const lanes = resolve(hostDir || fileURLToPath(new URL("../../../app/host/lanes", import.meta.url)));
const { openKernel, storeKernel } = await import(pathToFileURL(`${lanes}/kernel-store.mjs`).href);
const { folderStore } = await import(pathToFileURL(resolve(lanes, "../verdant.mjs")).href);
const store = folderStore(storeDir);

if (isMainThread) {
  const rootKappa = await storeKernel(store, loweredPath);
  const { entries } = openKernel(store, rootKappa);
  const outcomes = new Array(entries.length);
  let next = 0;
  // A worker asks for an entry with each message (the first carries no outcome) and is sent null when none is left.
  const worker = () =>
    new Promise((done, failed) => {
      const w = new Worker(fileURLToPath(import.meta.url), { argv: process.argv.slice(2), workerData: { rootKappa } });
      w.on("message", ({ at, outcome }) => {
        if (at !== undefined) outcomes[at] = outcome;
        w.postMessage(next < entries.length ? next++ : null);
      });
      w.on("error", failed);
      w.on("exit", (code) => (code === 0 ? done() : failed(new Error(`a lane worker exited with ${code}`))));
    });
  const workers = Number(process.env.UORX_LANES_WORKERS) || availableParallelism();
  const count = Math.max(1, Math.min(workers, entries.length));
  await Promise.all(Array.from({ length: count }, worker));
  console.log(JSON.stringify({ entries: outcomes }));
} else {
  const { drive, openReference } = await import(pathToFileURL(`${lanes}/reference.mjs`).href);
  const { execute } = await import(pathToFileURL(`${lanes}/execute.mjs`).href);
  const { openBackends } = await import(pathToFileURL(`${lanes}/width.mjs`).href);
  const { openImports } = await import(pathToFileURL(`${lanes}/imports.mjs`).href);
  const { ctor, items, list, nat, record } = await import(pathToFileURL(`${lanes}/value.mjs`).href);

  const lowered = openKernel(store, workerData.rootKappa);
  const given = requestPath ? JSON.parse(readFileSync(requestPath, "utf8")) : {};
  const text = new TextEncoder();
  const request = () => ({
    args: given.args ?? [],
    env: given.env ?? [],
    stdin: text.encode(given.stdin ?? ""),
    clock: Object.fromEntries(Object.entries(given.clock ?? {}).map(([k, v]) => [k, BigInt(v)])),
    seed: text.encode(given.seed ?? ""),
    utcOffset: given.utc_offset ?? 0,
  });
  // The runner of each rule, and the kernel an entry runs: the opened stored kernel for the executor, the entry's
  // materialized kernel for the reference.
  const backendName = process.env.UORX_LANES_BACKEND || DEFAULT_BACKEND;
  const runner = backendName === REFERENCE ? await openReference({ verdant: false }) : await executorOn(backendName);

  // The sweeps per round: the host's slice. It changes no bit of the result (Run's foldN on finished lanes is the
  // identity), so any count is the same answer; a round is one reference request.
  const SWEEPS = 4096n;
  // What stands for a function the entry cannot reach: a `Rule::Function` of no blocks.
  const EMPTY = record({ blocks: list([]) });

  const show = (v) => JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() : x));
  const cell = (index) => ctor("Rule::Cell.outcome", ctor("Rule::Outcome.ok", ctor("Rule::Value.word", BigInt(index))));

  /** The stored kernel as entry `entry` runs it: the functions it cannot reach emptied, read from the store. */
  const kernelFor = async (entry) => {
    const kept = new Set(entry.functions);
    const indices = (n) => Array.from({ length: n }, (_, i) => i);
    const functions = await Promise.all(indices(lowered.counts.functions).map((i) => (kept.has(i) ? lowered.function(i) : EMPTY)));
    const statics = await Promise.all(indices(lowered.counts.statics).map((i) => lowered.static(i)));
    return record({ entry: nat(lowered.root.entry), functions: list(functions), statics: list(statics) });
  };

  /** The kernel's statics, all the imports read of a kernel (what an argument may point into), read once. */
  let statics = null;
  const staticsOf = async () =>
    (statics ??= record({ statics: list(await Promise.all(Array.from({ length: lowered.counts.statics }, (_, i) => lowered.static(i)))) }));

  /**
   * The stored kernel opened afresh for one entry, with the functions its lanes reach counted as the executor reads
   * them (each once per opened kernel): `run` the kernel, `reached()` how many.
   */
  const counted = () => {
    const run = openKernel(store, workerData.rootKappa);
    const read = new Set();
    const functionAt = run.function;
    run.function = (i) => {
      read.add(i);
      return functionAt(i);
    };
    return { run, reached: () => read.size };
  };

  /** Entry `entry` run as the one lane of a run, with a host of its own. */
  const runEntry = async (entry) => {
    const started = performance.now();
    const fresh = backendName === REFERENCE ? null : counted();
    const kernel = fresh ? fresh.run : await kernelFor(entry);
    const host = openImports(lowered.host, await staticsOf(), request());
    const settled = await drive(kernel, list([list([cell(entry.index)])]), { count: SWEEPS, answer: host.answer, reference: runner });
    const outcome = items(items(settled)[0])[0].a[0];
    const { stdout, stderr, ended } = host.report(0);
    return {
      name: entry.name,
      should_panic: entry.should_panic,
      outcome: outcome.c.slice("Rule::Outcome.".length),
      detail: show(outcome.a[0]),
      stdout: Array.from(stdout),
      stderr: Array.from(stderr),
      ended: ended && JSON.parse(show(ended)),
      seconds: (performance.now() - started) / MS_PER_SECOND,
      functions: fresh ? fresh.reached() : null,
    };
  };

  /** A runner of rules ({ run(rule, channels) }) with the executor on the backend `name`. */
  async function executorOn(name) {
    const { backends, missing } = await openBackends([name]);
    if (backends.length === 0) throw new Error(`no backend ${name}: ${missing.map((m) => m.reason).join("; ")}`);
    const [backend] = backends;
    return { run: (rule, channels) => execute(backend, rule, channels) };
  }

  parentPort.on("message", async (at) => {
    if (at === null) return parentPort.close();
    parentPort.postMessage({ at, outcome: await runEntry(lowered.entries[at]) });
  });
  parentPort.postMessage({});
}
