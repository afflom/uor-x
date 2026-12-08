#!/usr/bin/env node
// What a unit's run reads from the κ store, against what the store holds for it:
//   node working-set.mjs CATALOG STORE [UNIT...]
// For each unit of host/examples/checks.json that is expected to pass (or each UNIT named), the unit runs on the root
// its language reads, as roots.mjs checked it, with every object read through a recording view of STORE. A run's
// answer is not read back from the store (the view keeps no earlier answer), so the run takes place and reads what it
// needs: the root, its guest, the checkpoint a session starts from, and every object it fetches on demand. Its fuel is
// the least with which it passes (host/check.mjs leastFuel), kept by κ in STORE.
//
// Prints, per unit: the code objects it read (host/kappa.mjs: one per function, linked into the guest when first
// called) against every one its root's manifest names, the library bodies it read against every body its library
// holds (count and bytes), and the rest of
// what it read by kind (the root's guest, the checkpoint's state, the JSON schema an object names, or else
// `bytes`). A library is the catalog's `libraries[language]`: a library index or a module graph (host/modules.mjs).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { kappa } from "prism-code";
import { CHECKS, leastFuel, requestOf } from "./check.mjs";
import { manifestOf } from "./kappa.mjs";
import { INDEX_SCHEMA } from "./library.mjs";
import { GRAPH_SCHEMA, openModuleGraph, readModule } from "./modules.mjs";
import { folderStore, openKappa, rootOf } from "./verdant.mjs";

const decoder = new TextDecoder();

/** The schema a stored object names, when it is a JSON object that names one; null for other bytes. */
function schemaOf(bytes) {
  try {
    const value = JSON.parse(decoder.decode(bytes));
    return typeof value?.schema === "string" ? value.schema : null;
  } catch {
    return null;
  }
}

/**
 * A view of `store` that records every object read through it, each once: `reads` maps a label to its bytes' length.
 * It keeps what is put and bound in memory, so nothing a measured run makes is written to `store`, and it binds only
 * what it was given itself: a value kept under a key in `store` (an earlier answer) is not seen, so the run happens.
 */
function recording(store) {
  const reads = new Map();
  const made = new Map();
  const bindings = new Map();
  return {
    reads,
    get: (label) => {
      const bytes = made.get(label) ?? store.get(label);
      if (bytes && !made.has(label)) reads.set(label, bytes.length);
      return bytes;
    },
    put: (bytes) => {
      const label = kappa(bytes);
      if (!made.has(label) && !store.get(label)) made.set(label, bytes);
      return label;
    },
    bind: (key, label) => bindings.set(key, label),
    bound: (key) => bindings.get(key) ?? null,
  };
}

/** Every body label of the library or module graph `label` in `store`, by path, its base's included. */
function bodiesOf(label, store) {
  const object = JSON.parse(decoder.decode(store.get(label)));
  if (object.schema === INDEX_SCHEMA) return new Map(Object.entries(object.bodies));
  if (object.schema !== GRAPH_SCHEMA) throw new Error(`${label} is neither a ${INDEX_SCHEMA} nor a ${GRAPH_SCHEMA}`);
  const out = object.base === null ? new Map() : bodiesOf(object.base, store);
  for (const module of Object.values(object.modules)) for (const [path, body] of Object.entries(readModule(module, store).bodies)) out.set(path, body);
  return out;
}

const sizeOf = (labels, store) => [...labels].reduce((n, l) => n + store.get(l).length, 0);
const share = (part, whole) => `${part} of ${whole}`;

const [catalogPath, storeDir, ...named] = process.argv.slice(2);
if (!catalogPath || !storeDir) throw new Error("usage: node working-set.mjs CATALOG STORE [UNIT...]");
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
const store = folderStore(storeDir);
const base = fileURLToPath(new URL(".", CHECKS));
const units = JSON.parse(readFileSync(CHECKS, "utf8")).filter((u) => (named.length ? named.includes(u.name) : u.expect === "pass"));

for (const unit of units) {
  const name = catalog.roots[rootOf(unit.language)] ? rootOf(unit.language) : "all";
  const index = catalog.libraries?.[unit.language] ?? null;
  const view = recording(store);
  const library = index ? openModuleGraph(index, view) : null;
  const root = await openKappa(catalog.roots[name], view, { library, checkpoint: catalog.checkpoints?.[name] ?? null });
  // The least fuel with which the unit passes, measured on the store itself (and kept there by κ, so measured once):
  // the measured run is the one with that fuel, on the view.
  const measuring = await openKappa(catalog.roots[name], store, { library: index ? openModuleGraph(index, store) : null, checkpoint: catalog.checkpoints?.[name] ?? null });
  const run = async (u) => { const { request, preload } = requestOf(u, base, library); return { answer: Buffer.from(await measuring.answer(request, { preload })) }; };
  const runFor = ({ request, preload }) => measuring.runFor(request, { preload });
  const { fuel } = await leastFuel(unit, base, { runFor, library, store }, run);
  let rounds = 0;
  const started = Date.now();
  const { request, preload } = requestOf({ ...unit, fuel }, base, library);
  await root.answer(request, { library, preload, round: () => { rounds += 1; } });
  const ms = Date.now() - started;

  const bodies = index ? bodiesOf(index, store) : new Map();
  const bodyLabels = new Set(bodies.values());
  const { manifest } = manifestOf(catalog.roots[name], store);
  const codeLabels = new Set(manifest.functions.map((f) => f.code));
  const readCode = [...view.reads.keys()].filter((l) => codeLabels.has(l));
  const readBodies = [...view.reads.keys()].filter((l) => bodyLabels.has(l));
  const guests = new Set(Object.values(JSON.parse(decoder.decode(store.get(catalog.roots[name]))).guests ?? {}));
  const kinds = new Map();
  for (const [label, length] of view.reads) {
    if (bodyLabels.has(label) || codeLabels.has(label)) continue;
    const kind = guests.has(label) ? "guest" : label === catalog.checkpoints?.[name] ? "checkpoint state" : schemaOf(store.get(label)) ?? "bytes";
    const k = kinds.get(kind) ?? { count: 0, bytes: 0 };
    kinds.set(kind, { count: k.count + 1, bytes: k.bytes + length });
  }
  console.log(`${unit.name} (${unit.language}, root ${name}, fuel ${fuel}, ${rounds} rounds, ${ms} ms)`);
  console.log(`  code: ${share(readCode.length, codeLabels.size)} functions' objects, ${share(sizeOf(readCode, store), sizeOf(codeLabels, store))} bytes`);
  if (index) {
    console.log(`  library bodies: ${share(readBodies.length, bodyLabels.size)}, ${share(sizeOf(readBodies, store), sizeOf(bodyLabels, store))} bytes`);
  }
  for (const [kind, { count, bytes }] of [...kinds].sort()) console.log(`  ${kind}: ${count} read, ${bytes} bytes`);
}
