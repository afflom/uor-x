#!/usr/bin/env node
// A checkpoint read on first touch, checked against the checkpoint read whole: the guest restored from a checkpoint's
// root fragment (host/state.mjs splitState) reads each value it holds elsewhere when a run first looks into it
// (host/kappa.mjs openRoot answers holo_needs from the store), and answers exactly as the guest restored whole.
//
//   node app/host/fragments-test.mjs CATALOG STORE
//
// CATALOG and STORE are what tools/roots.sh writes. Each root's checkpoint is joined whole (host/state.mjs joinState)
// and split at two cuts, its fragments put in STORE: the root's own (host/state.mjs boundaryOf), and every value with
// parts, since the guest must not care where a state is cut.
//
// A state's κ is a function of its content alone: the root's cut is split again from the same content built each other
// way, and each must give the same root κ and the same fragments: from its root fragment (every part held elsewhere),
// joined whole, and joined with every other reference met read and the rest kept, and the reverse (a state as the
// guest writes it when a run looked into some of its parts and not others; one value may be met both ways).
//
// Each unit of examples/checks.json the root reads runs from the whole checkpoint and from each cut's root fragment;
// its answer and the state it leaves (joined whole again, as the guest wrote it with the values it never read held
// elsewhere) must be byte-identical, and from the root's cut the state it leaves must have the κ the run from the
// whole checkpoint leaves (a cut at every value leaves references to values off the root's cut, which stay as they
// are). Prints the fragments each run was supplied, of the cut's total; exits 1 when any differs.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { kappa } from "prism-code";
import { CHECKS, requestOf } from "./check.mjs";
import { boundaryOf, fragmentsOf, joinState, splitState } from "./state.mjs";
import { namesOf, openRoot } from "./kappa.mjs";
import { continuing, openLibrary, withLibrary } from "./library.mjs";
import { folderStore, rootOf } from "./verdant.mjs";

const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));

const [catalogPath, storeDir] = process.argv.slice(2);
if (!catalogPath || !storeDir) throw new Error("usage: node app/host/fragments-test.mjs CATALOG STORE");
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
const store = folderStore(storeDir);
const fragment = (label) => {
  const bytes = store.get(label);
  if (!bytes || kappa(bytes) !== label) throw new Error(`the κ store holds no state fragment ${label}`);
  return bytes;
};
const units = JSON.parse(readFileSync(CHECKS, "utf8"));
let differs = 0;

for (const [name, checkpoint] of Object.entries(catalog.checkpoints ?? {})) {
  const label = catalog.roots[name];
  const { names } = namesOf(label, store);
  const whole = joinState(fragment(checkpoint), fragment);
  const boundary = boundaryOf(names);
  const cuts = {
    boundary: splitState(whole, boundary, store),
    "every value": splitState(whole, (v) => Boolean(v.children?.length), store),
  };
  const total = (cut) => fragmentsOf(cut.label, fragment).size;
  console.log(`${name}: checkpoint ${whole.length} bytes whole; ${Object.entries(cuts).map(([cut, split]) => `${cut}: ${total(split)} fragments`).join("; ")}`);

  // The same content, built each other way, split again.
  const root = cuts.boundary.label;
  const held = (label) => [...fragmentsOf(label, fragment).keys()].sort().join(" ");
  const fragments = held(root);
  const everyOther = (first) => { let next = first; return () => { const now = next; next = !next; return now; }; };
  const builds = {
    "its root fragment": fragment(root),
    "joined whole": joinState(fragment(root), fragment),
    "every other reference read": joinState(fragment(root), fragment, everyOther(true)),
    "the others read": joinState(fragment(root), fragment, everyOther(false)),
  };
  for (const [build, bytes] of Object.entries(builds)) {
    const { label: again } = splitState(bytes, boundary, store);
    const stable = again === root && held(again) === fragments;
    if (!stable) differs += 1;
    console.log(`  ${stable ? "same κ and fragments" : `DIFFERS (${again})`}: split again from ${build}`);
  }

  // The fragments the runs of one session were supplied.
  let supplied = new Set();
  const opened = await openRoot(label, store, { told: (run) => run.fragments.forEach((f) => supplied.add(f)) });
  const reads = (unit) => (catalog.roots[rootOf(unit.language)] ? rootOf(unit.language) : "all") === name;
  for (const unit of units.filter(reads)) {
    const index = catalog.libraries?.[unit.language];
    const library = index ? openLibrary(index, store) : null;
    const { request, preload } = requestOf(unit, dirname(CHECKS.pathname), library);
    const answered = async (state) => {
      supplied = new Set();
      const session = await opened.open(state);
      const answer = await withLibrary(continuing(session.step), library, request, preload);
      return { answer, state: session.state(), supplied: supplied.size };
    };
    const expected = await answered(store.put(whole));
    const runs = [];
    for (const [cut, split] of Object.entries(cuts)) {
      const got = await answered(split.label);
      const identical = same(got.answer, expected.answer) && same(joinState(fragment(got.state), fragment), joinState(fragment(expected.state), fragment))
        && (split !== cuts.boundary || got.state === expected.state);
      if (!identical) differs += 1;
      runs.push(`${identical ? "" : "DIFFERS "}${cut} ${got.supplied} of ${total(split)}`);
    }
    console.log(`  unit ${unit.name}: fragments supplied: ${runs.join(", ")}`);
  }
}
if (differs) console.log(`${differs} runs differ`);
process.exitCode = differs ? 1 : 0;
