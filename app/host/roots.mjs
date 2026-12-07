#!/usr/bin/env node
// Store uor-x's κ objects and write its κ catalog: node roots.mjs STORE_DIR OUT_DIR SNAPSHOT PACKAGES LANGUAGE...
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
// A root with sessions (host/kappa.mjs) gets a checkpoint first: the state one session holds after the root's
// "pass" units (host/check.mjs warmState), which its checks and every later unit start from.
// OUT_DIR/catalog.json maps each language to its root's κ, each library language to its index's κ, and each
// session root's language to its checkpoint's κ.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG_SCHEMA, storeModel, openRoot } from "./kappa.mjs";
import { CHECKS, checkUnits, warmState } from "./check.mjs";
import { bodiesOfIndex, bodiesOfModules, openLibrary, storeLibrary } from "./library.mjs";
import { sourcesOf, substitute, WORKSPACE } from "./model.mjs";
import { folderStore, openKappa, ROOT_OF } from "./verdant.mjs";

// Each language's library bodies (host/library.mjs): rust's are the RustLibrary modules of its fixtures project,
// read through LexLean; js's front end writes its bodies as terms with an index.
const LIBRARIES = {
  rust: () => bodiesOfModules("rust", "fixtures.lexlean.toml", ["RustLibrary"]),
  javascript: () => bodiesOfIndex(join(WORKSPACE, "js/library/index.json")),
};
// The variant of App.Language each language's root reads (host/model.mjs); `all` reads App.Language itself.
const LANGUAGE = "App.Language";
const VARIANTS = { core: "App.Language.Core", rust: "App.Language.Rust", javascript: "App.Language.JavaScript", all: null };

const [storeDir, out, snapshotPath, packagesPath, ...languages] = process.argv.slice(2);
const packages = JSON.parse(readFileSync(packagesPath, "utf8"));
const store = folderStore(storeDir);
const model = JSON.parse(readFileSync(snapshotPath, "utf8"));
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
  if (!(language in VARIANTS)) throw new Error(`no root for ${language}: one of ${Object.keys(VARIANTS).join(", ")}`);
  const snapshot = VARIANTS[language] ? substitute(model, VARIANTS[language], LANGUAGE) : model;
  const name = language === "all" ? "uor-x" : `uor-x-${language}`;
  const made = storeModel(snapshot, store, { name, sources: (reached) => sourcesOf(snapshot, reached, packages) });
  const opened = await openRoot(made.root, store);
  const { total, passed } = await opened.acceptance();
  if (passed !== total) throw new Error(`${name}: ${passed} of ${total} acceptance vectors pass`);
  console.log(`${name}: root ${made.root}, ${made.objects} objects, ${passed} of ${total} vectors`);
  const units = checks.filter((u) => language === "all" || (ROOT_OF[u.language] ?? u.language) === language);
  let checkpoint = null;
  if (opened.session) {
    checkpoint = store.put(await warmState(units.filter((u) => u.expect === "pass"), base, { root: opened, libraryFor }));
    console.log(`  checkpoint ${checkpoint}`);
  }
  const root = await openKappa(made.root, store, { checkpoint });
  const results = await checkUnits(units, base, { root, libraryFor, snapshot });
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
