#!/usr/bin/env node
// Run a lowered package (uorx-lower's output) at width 1 on the lane rule language's reference runner, and give
// each entry point's outcome.
//
//   node rust/intake/tests/lanes.mjs LOWERED.json [LANES_HOST_DIR]
//
// LANES_HOST_DIR is the directory of app/host/lanes (reference.mjs, value.mjs); by default this checkout's. One lane
// runs per entry point: its channel-0 cell is the entry's index, which the kernel's entry block switches on. The host
// drive is lanes/INTERFACE.md's ("Hosts and effects"): `foldN` sweeps, `resume` of waiting lanes, until `settle`
// leaves no lane running. A waiting lane is answered by the host imports below (C10); an import without an answerer is
// answered with the fault `noCandidate`, so it shows as a fault, never as a pass.
//
// Prints one JSON object: { entries: [{ name, should_panic, outcome: "ok" | "raised" | "faulted", detail }] }.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [loweredPath, hostDir] = process.argv.slice(2);
const lanes = resolve(hostDir ?? new URL("../../../app/host/lanes", import.meta.url).pathname);
const { openReference } = await import(pathToFileURL(`${lanes}/reference.mjs`).href);
const { ctor, fromJson, items, list, nat } = await import(pathToFileURL(`${lanes}/value.mjs`).href);

const lowered = JSON.parse(readFileSync(loweredPath, "utf8"));
const kernel = fromJson(lowered.kernel);
const reference = await openReference({ verdant: false });

// The sweeps per round: the host's slice. It changes no bit of the result (Run's foldN on finished lanes is the
// identity), so any count is the same answer; a round is one reference request.
const SWEEPS = 4096n;

const word = (n) => ctor("Rule::Value.word", nat(n));
const cell = (outcome) => ctor("Rule::Cell.outcome", outcome);
const rule = (name, ...a) => ctor(`Rule::Rule.${name}`, ...a);

// Host imports by the foreign symbol a lane waits on. Rust's panic entry (`panic_impl`, linked as
// `rust_begin_unwind`) never returns: it is answered by raising its argument, the `&PanicInfo`.
const imports = {
  rust_begin_unwind: (args) => ctor("Rule::Outcome.raised", args[0]),
};

const entries = lowered.entries;
const starts = list([list(entries.map((e) => cell(ctor("Rule::Outcome.ok", word(e.index)))))]);
const lanesOf = (channels) => items(channels)[0];
let cells = lanesOf(await reference.run(rule("start", kernel, list([nat(0)])), starts));
const LANE = "Rule::Cell.lane";
const WAITING = "Rule::Status.waiting";
for (;;) {
  cells = lanesOf(await reference.run(rule("foldN", SWEEPS, kernel, nat(0)), list([cells])));
  const all = items(cells);
  const waiting = all.map((c) => c.c === LANE && c.a[0].fields.status.c === WAITING);
  if (waiting.some(Boolean)) {
    const replies = all.map((c, i) => {
      if (!waiting[i]) return cell(ctor("Rule::Outcome.ok", word(0)));
      const [operation, args] = c.a[0].fields.status.a;
      const answer = imports[operation];
      return cell(answer ? answer(items(args)) : ctor("Rule::Outcome.faulted", ctor("Rule::Fault.noCandidate")));
    });
    cells = lanesOf(await reference.run(rule("resume", nat(0), nat(1)), list([cells, list(replies)])));
    continue;
  }
  const settled = lanesOf(await reference.run(rule("settle", nat(0)), list([cells])));
  if (items(settled).every((c) => c.c !== LANE)) {
    cells = settled;
    break;
  }
}

const show = (v) => JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() : x));
const out = items(cells).map((c, i) => {
  const outcome = c.a[0];
  const kind = outcome.c.slice("Rule::Outcome.".length);
  return { name: entries[i].name, should_panic: entries[i].should_panic, outcome: kind, detail: show(outcome.a[0]) };
});
console.log(JSON.stringify({ entries: out }));
