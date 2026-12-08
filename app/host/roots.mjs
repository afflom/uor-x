#!/usr/bin/env node
// Store uor-x's κ objects and write its κ catalog: node roots.mjs STORE_DIR OUT_DIR SNAPSHOT PACKAGES [LANGUAGE...]
//
// SNAPSHOT is LexLean's semantic snapshot of app/ (tools/roots.sh takes it): the whole model, every member
// included; PACKAGES is the JSON map of app/lexlean.toml's source packages to their paths. For each language, host/kappa.mjs puts every definition the application reaches into the κ
// store as an object, with the language's κ-root beside them; a language's root reads App.Language's variant
// for that language in its place (host/model.mjs), so it reaches only that language's objects, and `all`
// reads App.Language itself. Objects two roots share are stored once. Each root is opened and its acceptance
// vectors replayed before the catalog names it. Each language's library (host/library.mjs) is stored too, with
// its index. Then each root runs the units host/examples/checks.json lists for its
// languages on the guest, loading library bodies as they ask (host/check.mjs). A root that fails a check is
// left out of the catalog, listed under `refused` with the checks it failed, and the command exits 1.
// Each "pass" unit is checked with the least fuel under which it passes (host/check.mjs leastFuel), measured here.
// A root with sessions (host/kappa.mjs) gets a checkpoint first: the state one session holds after the root's
// "pass" units, each run with that fuel (host/check.mjs warmState), which its checks and every later unit start from.
// OUT_DIR/catalog.json maps each language to its root's κ, each library language to its index's κ, and each
// session root's language to its checkpoint's κ.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG_SCHEMA, storeModel, openRoot } from "./kappa.mjs";
import { CHECKS, checkUnits, leastFuel, requestOf, warmState } from "./check.mjs";
import { bodiesOfModules, openLibrary, storeLibrary } from "./library.mjs";
import { PROJECT, sourcesOf, substitute } from "./model.mjs";
import { folderStore, openKappa, rootOf } from "./verdant.mjs";

// Each language's library bodies (host/library.mjs), read through LexLean: rust's are the RustLibrary modules of its
// fixtures project, js's the Js.Library module its front end writes from the prelude.
const LIBRARIES = {
  rust: () => bodiesOfModules("rust", "fixtures.lexlean.toml", ["RustLibrary"]),
  javascript: () => bodiesOfModules("js", PROJECT, ["Js.Library"]),
};
// The variant of App.Language each language's root reads (host/model.mjs): every module App.Language.<Name> of the
// model, for the language <name> (lower case, as a unit names its language); `all` reads App.Language itself.
const LANGUAGE = "App.Language";
const ALL = "all";

const [storeDir, out, snapshotPath, packagesPath, ...named] = process.argv.slice(2);
const packages = JSON.parse(readFileSync(packagesPath, "utf8"));
const store = folderStore(storeDir);
const model = JSON.parse(readFileSync(snapshotPath, "utf8"));
const VARIANTS = Object.fromEntries(model.modules.filter((m) => m.name.startsWith(`${LANGUAGE}.`))
  .map((m) => [m.name.slice(LANGUAGE.length + 1).toLowerCase(), m.name]));
// With no language named, every variant's root.
const languages = named.length ? named : Object.keys(VARIANTS);
const libraries = {};
for (const [language, bodies] of Object.entries(LIBRARIES)) {
  libraries[language] = storeLibrary(bodies(), store);
  console.log(`${language} library: index ${libraries[language]}`);
}
const libraryFor = (language) => (libraries[language] ? openLibrary(libraries[language], store) : null);
const checks = JSON.parse(readFileSync(CHECKS, "utf8"));
const base = fileURLToPath(new URL(".", CHECKS));

const roots = {};
const checkpoints = {};
const refused = {};
for (const language of languages) {
  if (language !== ALL && !Object.hasOwn(VARIANTS, language)) throw new Error(`no root for ${language}: one of ${[...Object.keys(VARIANTS), ALL].join(", ")}`);
  const snapshot = language === ALL ? model : substitute(model, VARIANTS[language], LANGUAGE);
  const name = language === ALL ? "uor-x" : `uor-x-${language}`;
  const made = storeModel(snapshot, store, { name, sources: (reached) => sourcesOf(snapshot, reached, packages) });
  const opened = await openRoot(made.root, store);
  const { total, passed } = await opened.acceptance();
  if (passed !== total) throw new Error(`${name}: ${passed} of ${total} acceptance vectors pass`);
  console.log(`${name}: root ${made.root}, ${made.objects} objects, ${passed} of ${total} vectors`);
  const units = checks.filter((u) => language === ALL || rootOf(u.language) === language);
  let checkpoint = null;
  let fuels = new Map();
  if (opened.session) {
    const warm = await warmState(units.filter((u) => u.expect === "pass"), base, { root: opened, libraryFor, store });
    checkpoint = store.put(warm.state);
    fuels = warm.fuels;
    console.log(`  checkpoint ${checkpoint}${[...fuels].map(([unit, fuel]) => `, ${unit} with fuel ${fuel}`).join("")}`);
  }
  const root = await openKappa(made.root, store, { checkpoint });
  if (!opened.session) {
    for (const unit of units.filter((u) => u.expect === "pass")) {
      const library = libraryFor(unit.language);
      const run = async (u) => { const { request, preload } = requestOf(u, base, library); return { answer: Buffer.from(await root.answer(request, { library, preload })) }; };
      const runFor = ({ request, preload }) => root.runFor(request, { library, preload });
      fuels.set(unit.name, (await leastFuel(unit, base, { runFor, library, store }, run)).fuel);
    }
  }
  const results = await checkUnits(units, base, { root, libraryFor, snapshot, fuels });
  for (const r of results) console.log(`  ${r.ok ? "runs" : "FAILS"} ${r.unit}${r.ok ? "" : `: ${r.detail}`}`);
  if (results.every((r) => r.ok)) {
    roots[language] = made.root;
    if (checkpoint) checkpoints[language] = checkpoint;
  } else {
    refused[language] = { root: made.root, failed: results.filter((r) => !r.ok) };
    console.log(`  ${name} is left out of the catalog`);
  }
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "catalog.json"), JSON.stringify({ schema: CATALOG_SCHEMA, roots, libraries, checkpoints, refused }, null, 2) + "\n");
process.exitCode = Object.keys(refused).length ? 1 : 0;
