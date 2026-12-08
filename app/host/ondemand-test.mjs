#!/usr/bin/env node
// Code on demand, checked against the stock guest: every root's runs, which link each function's code when they first
// call it (host/kappa.mjs openRoot), answer exactly as the guest with every function linked does (host/kappa.mjs
// stockGuest, made from the same code objects and run by prism-code's runtime).
//
//   node app/host/ondemand-test.mjs CATALOG STORE
//
// CATALOG and STORE are what tools/roots.sh writes. For each root of the catalog: its acceptance vectors, each a
// stateless request; the units of examples/checks.json it reads, with the library bodies they ask for (in a session
// from the catalog's checkpoint when the root has one, else stateless); and a fresh session's state and first step,
// whose initial state is worked out on demand too. A session's state is bound to the SHA-256 of the program it belongs
// to (app/guest/src/state.rs), the skeleton's for an on-demand guest, so the checkpoint is bound to the stock program
// for the stock guest, and states are compared past that binding. The on-demand guest reads the checkpoint's fragments
// as its runs look at them (host/state.mjs); the stock guest is given the whole state (joinState), and a state the
// on-demand guest gives is compared whole. Prints how many functions each run linked of the root's total, and how
// many state fragments it read; exits 1 when any answer differs.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { CHECKPOINT_CONTRACT, compileGuest, grantOf, kappa, readState, restoreState, runGuest, runStep } from "prism-code";
import { namesOf, openRoot, snapshotOf, stockGuest, stockProgram } from "./kappa.mjs";
import { FORMAT, magicOf } from "./program.mjs";
import { STATELESS_CONTRACT } from "./link.mjs";
import { continuing, openLibrary, withLibrary } from "./library.mjs";
import { folderStore, rootOf } from "./verdant.mjs";
import { CHECKS, requestOf } from "./check.mjs";
import { joinState } from "./state.mjs";

// The state codec's head (app/guest/src/state.rs): its magic, then the SHA-256 of the program the state belongs to.
const STATE_MAGIC = magicOf(FORMAT.state);
const digestOf = (bytes) => new Uint8Array(createHash("sha256").update(bytes).digest());
const concat = (parts) => new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength))));
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));
/** A state of the program `from` bound to the program `to` instead: its head names `to`'s digest. */
function rebound(state, from, to) {
  const head = concat([STATE_MAGIC, digestOf(from)]);
  if (!same(state.subarray(0, head.length), head)) throw new Error("a state is not bound to the program it was taken from");
  return concat([STATE_MAGIC, digestOf(to), state.subarray(head.length)]);
}
/** A state past its head: the value, whichever program it is bound to. */
const valueOf = (state) => state.subarray(STATE_MAGIC.length + digestOf(new Uint8Array()).length);

const [catalogPath, storeDir] = process.argv.slice(2);
if (!catalogPath || !storeDir) throw new Error("usage: node app/host/ondemand-test.mjs CATALOG STORE");
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
const store = folderStore(storeDir);
/** A fragment's bytes from the store, checked against its κ. */
const fragment = (label) => {
  const bytes = store.get(label);
  if (!bytes || kappa(bytes) !== label) throw new Error(`the κ store holds no state fragment ${label}`);
  return bytes;
};
/** The whole state whose root fragment is `label` (host/state.mjs joinState). */
const whole = (label) => joinState(fragment(label), fragment);
const units = JSON.parse(readFileSync(CHECKS, "utf8"));
let differs = 0;
const report = (what, identical, detail) => {
  if (!identical) differs += 1;
  console.log(`  ${identical ? "identical" : "DIFFERS"}  ${what}: ${detail}`);
};

for (const [name, label] of Object.entries(catalog.roots)) {
  const { root, names } = namesOf(label, store);
  const total = names.functions.length;
  // What the runs of one check linked and read: the functions and state fragments, counted over its calls.
  let linked = new Set(), supplied = 0;
  const counted = () => {
    const out = `linked ${linked.size} of ${total} functions, read ${supplied} state fragments`;
    [linked, supplied] = [new Set(), 0];
    return out;
  };
  const told = (run) => { run.linked.forEach((f) => linked.add(f.index)); supplied += run.fragments.length; };
  const lazy = await openRoot(label, store, { told });
  const stateless = await compileGuest(store.get(stockGuest(label, store, STATELESS_CONTRACT)));
  console.log(`${name}: ${total} functions`);

  for (const [i, { request }] of snapshotOf(label, store).program.application.acceptanceVectors.entries()) {
    report(`vector ${i + 1}`, same(await lazy.dispatch(request), runGuest(stateless, request)), counted());
  }

  const checkpoint = catalog.checkpoints?.[name];
  const session = lazy.session ? await compileGuest(store.get(stockGuest(label, store, CHECKPOINT_CONTRACT)), grantOf(null), CHECKPOINT_CONTRACT) : null;
  const program = session ? stockProgram(label, store) : null;
  const skeleton = store.get(root.skeleton);
  const stockSession = (state) => {
    const instance = new WebAssembly.Instance(session, {});
    if (state) restoreState(instance, rebound(state, skeleton, program));
    return {
      step: async (request) => { const [answer, ...more] = runStep(instance, request); if (!answer || more.length) throw new Error("a step answered other than one response"); return answer; },
      state: () => readState(instance),
    };
  };
  const state = checkpoint ? whole(checkpoint) : null;
  const reads = (unit) => (catalog.roots[rootOf(unit.language)] ? rootOf(unit.language) : "all") === name;
  for (const unit of units.filter(reads)) {
    const index = catalog.libraries?.[unit.language];
    const library = index ? openLibrary(index, store) : null;
    const { request, preload } = requestOf(unit, dirname(CHECKS.pathname), library);
    if (state) {
      const mine = await lazy.open(checkpoint), theirs = stockSession(state);
      const identical = same(await withLibrary(continuing(mine.step), library, request, preload), await withLibrary(continuing(theirs.step), library, request, preload))
        && same(valueOf(whole(mine.state())), valueOf(theirs.state()));
      report(`unit ${unit.name}`, identical, `from the checkpoint, ${counted()}`);
    } else {
      const got = await withLibrary(lazy.dispatch, library, request, preload);
      report(`unit ${unit.name}`, same(got, await withLibrary(async (r) => runGuest(stateless, r), library, request, preload)), `stateless, ${counted()}`);
    }
  }

  // A fresh session: its state asked for first (as host/kappa.mjs settledState asks), then its first step.
  if (session) {
    const none = new Uint8Array();
    const mine = await lazy.open(), theirs = stockSession(null);
    report("fresh session state", same(valueOf(whole(mine.state())), valueOf(theirs.state())), counted());
    const identical = same(await mine.step(none), await theirs.step(none)) && same(valueOf(whole(mine.state())), valueOf(theirs.state()));
    report("fresh session step", identical, counted());
  }
}
if (differs) console.log(`${differs} answers differ`);
process.exitCode = differs ? 1 : 0;
