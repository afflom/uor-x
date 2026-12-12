#!/usr/bin/env node
// Run a lowered package at width 1 on the lane rule language's reference runner, and give each entry point's outcome
// and what it wrote.
//
//   node rust/intake/tests/lanes.mjs LOWERED.ndjson STORE_DIR [LANES_HOST_DIR] [REQUEST.json]
//
// LOWERED is uorx-lower's `--functions` lines. The kernel is stored in the κ store at STORE_DIR as a graph of κ
// objects (kernel-store.mjs storeKernel), opened from its root's κ (openKernel), and run from that: what runs is the
// stored form. LANES_HOST_DIR is the directory of app/host/lanes (reference.mjs, imports.mjs, value.mjs,
// kernel-store.mjs; its parent's verdant.mjs gives the folder store); by default this checkout's. One lane runs per
// entry point: its channel-0 cell is the entry's index, which the kernel's entry block switches on. The host drive
// is lanes/INTERFACE.md's (reference.mjs `drive`), and a waiting lane is answered by the host's imports (imports.mjs,
// C10) from REQUEST: `args` and `env` (strings), `stdin` (a string), `clock` ({ realtime, monotonic }, nanoseconds as
// decimal strings), `utc_offset` (the local time zone, seconds east of UTC) and `seed` (a string).
//
// Prints one JSON object: { entries: [{ name, should_panic, outcome: "ok" | "raised" | "faulted", detail, stdout,
// stderr (byte arrays), ended (how the host ended the lane, or null) }] }.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [loweredPath, storeDir, hostDir, requestPath] = process.argv.slice(2);
const lanes = resolve(hostDir || new URL("../../../app/host/lanes", import.meta.url).pathname);
const { drive, openReference } = await import(pathToFileURL(`${lanes}/reference.mjs`).href);
const { openImports } = await import(pathToFileURL(`${lanes}/imports.mjs`).href);
const { ctor, items, list } = await import(pathToFileURL(`${lanes}/value.mjs`).href);
const { openKernel, storeKernel } = await import(pathToFileURL(`${lanes}/kernel-store.mjs`).href);
const { folderStore } = await import(pathToFileURL(resolve(lanes, "../verdant.mjs")).href);

const store = folderStore(storeDir);
const lowered = openKernel(store, await storeKernel(store, loweredPath));
// The reference runner takes the kernel as one value, so it is materialized from its stored objects; a package too
// large for that runs on an executor that reads lowered.function(i) as it reaches it.
const kernel = lowered.materialize();
const given = requestPath ? JSON.parse(readFileSync(requestPath, "utf8")) : {};
const text = new TextEncoder();
const request = {
  args: given.args ?? [],
  env: given.env ?? [],
  stdin: text.encode(given.stdin ?? ""),
  clock: Object.fromEntries(Object.entries(given.clock ?? {}).map(([k, v]) => [k, BigInt(v)])),
  seed: text.encode(given.seed ?? ""),
  utcOffset: given.utc_offset ?? 0,
};
const host = openImports(lowered.host, kernel, request);
const reference = await openReference({ verdant: false });

// The sweeps per round: the host's slice. It changes no bit of the result (Run's foldN on finished lanes is the
// identity), so any count is the same answer; a round is one reference request.
const SWEEPS = 4096n;

const entries = lowered.entries;
const cell = (index) => ctor("Rule::Cell.outcome", ctor("Rule::Outcome.ok", ctor("Rule::Value.word", BigInt(index))));
const starts = list([list(entries.map((e) => cell(e.index)))]);
const settled = await drive(kernel, starts, { count: SWEEPS, answer: host.answer, reference });

const show = (v) => JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() : x));
const out = items(items(settled)[0]).map((c, i) => {
  const outcome = c.a[0];
  const kind = outcome.c.slice("Rule::Outcome.".length);
  const { stdout, stderr, ended } = host.report(i);
  return {
    name: entries[i].name,
    should_panic: entries[i].should_panic,
    outcome: kind,
    detail: show(outcome.a[0]),
    stdout: Array.from(stdout),
    stderr: Array.from(stderr),
    ended: ended && JSON.parse(show(ended)),
  };
});
console.log(JSON.stringify({ entries: out }));
