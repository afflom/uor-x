#!/usr/bin/env node
// A checkpoint read on first touch, checked against the checkpoint read whole: the guest restored from a checkpoint's
// root fragment (host/fragments.mjs splitState) reads each value it holds elsewhere when a run first looks into it
// (host/kappa.mjs openRoot answers holo_needs from the store), and answers exactly as the guest restored whole.
//
//   node app/host/fragments-test.mjs CATALOG STORE [OUT]
//
// CATALOG and STORE are what tools/roots.sh writes. Each root's checkpoint is split at two cuts, its fragments put in
// STORE: at the realm's heap cells (constructor UorXCore.Syntax::Cells.node, by the root's names), and at every
// constructor, record and list, since the guest must not care where a state is cut. Each unit of examples/checks.json
// the root reads runs from the whole checkpoint and from each cut's root fragment; its answer and the state it leaves
// (joined again, host/fragments.mjs joinState, as the guest wrote it with the values it never read held elsewhere)
// must be byte-identical. Prints the fragments each run was supplied, of the cut's total; exits 1 when any differs.
// With OUT, writes OUT/catalog.json: CATALOG with each checkpoint its heap cells cut's root fragment, from which
// js/harness/guest/run.mjs runs the JavaScript corpus as it does from the whole checkpoint.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkpointBytes } from "prism-code";
import { CHECKS, requestOf } from "./check.mjs";
import { constructorOf, joinState, splitState } from "./fragments.mjs";
import { namesOf, openRoot } from "./kappa.mjs";
import { continuing, openLibrary, withLibrary } from "./library.mjs";
import { folderStore, rootOf } from "./verdant.mjs";

// The realm's heap cells: the boundary a checkpoint is cut at (by the constructor's name in the root's names).
const CELL = "UorXCore.Syntax::Cells.node";
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));

const [catalogPath, storeDir, outDir] = process.argv.slice(2);
if (!catalogPath || !storeDir) throw new Error("usage: node app/host/fragments-test.mjs CATALOG STORE [OUT]");
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
const store = folderStore(storeDir);
const units = JSON.parse(readFileSync(CHECKS, "utf8"));
const split = { ...catalog, checkpoints: { ...catalog.checkpoints } };
let differs = 0;

for (const [name, checkpoint] of Object.entries(catalog.checkpoints ?? {})) {
  const label = catalog.roots[name];
  const { names } = namesOf(label, store);
  const cell = Object.entries(names.constructors).find(([, n]) => n === CELL);
  if (!cell) throw new Error(`the root ${name} has no constructor ${CELL}`);
  const whole = await checkpointBytes(checkpoint, store);
  const put = (bytes) => store.put(bytes);
  const cuts = {
    cells: splitState(whole, { at: constructorOf(Number(cell[0])), put }),
    "every value": splitState(whole, { at: (node) => Boolean(node.items || node.fields), put }),
  };
  split.checkpoints[name] = store.put(cuts.cells.root);
  console.log(`${name}: checkpoint ${whole.length} bytes; ${Object.entries(cuts).map(([cut, { root, fragments }]) => `${cut}: root ${root.length} bytes and ${fragments} fragments`).join("; ")}`);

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
    const expected = await answered(whole);
    const runs = [];
    for (const [cut, { root, fragments }] of Object.entries(cuts)) {
      const got = await answered(root);
      const identical = same(got.answer, expected.answer) && same(joinState(got.state, store.get), expected.state);
      if (!identical) differs += 1;
      runs.push(`${identical ? "" : "DIFFERS "}${cut} ${got.supplied} of ${fragments}`);
    }
    console.log(`  unit ${unit.name}: fragments supplied: ${runs.join(", ")}`);
  }
}
if (outDir) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "catalog.json"), JSON.stringify(split, null, 2) + "\n");
}
if (differs) console.log(`${differs} runs differ`);
process.exitCode = differs ? 1 : 0;
