#!/usr/bin/env node
// Store uor-x's κ objects and write its κ catalog: node roots.mjs STORE_DIR OUT_DIR LANGUAGE...
//
// For each language, OUT_DIR/<language>/app is the LexLean project tools/closure.py assembled. LexLean (as
// WebAssembly, from prism-code) takes its semantic snapshot; host/kappa.mjs puts every definition the
// application reaches into the κ store as an object and the language's κ-root beside them. Objects two
// languages share are stored once. Each root is opened and its acceptance vectors replayed before the
// catalog names it. Each member's library (one body per file, host/library.mjs) is stored too, with its
// index. Then each root runs the units host/examples/checks.json lists for its languages on the guest,
// loading library bodies as they ask (host/check.mjs). A root that fails a check is left out of the catalog,
// listed under `refused` with the checks it failed, and the command exits 1. OUT_DIR/catalog.json maps each
// language to its root's κ and each library language to its index's κ.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG_SCHEMA, journey, openRoot, storeModel } from "./kappa.mjs";
import { CHECKS, checkUnits } from "./check.mjs";
import { openLibrary, storeLibrary } from "./library.mjs";
import { folderStore, openKappa, ROOT_OF } from "./verdant.mjs";

// Where each language's member publishes its library, from the workspace root.
const WORKSPACE = fileURLToPath(new URL("../..", import.meta.url));
const LIBRARIES = { rust: "rust/src/RustLibrary", javascript: "js/library" };

const { runLexleanWasm, wasmCheck } = await journey("lexlean-wasm.mjs");

const files = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : [path];
});

const [storeDir, out, ...languages] = process.argv.slice(2);
const store = folderStore(storeDir);
const libraries = {};
for (const [language, dir] of Object.entries(LIBRARIES)) {
  libraries[language] = storeLibrary(join(WORKSPACE, dir), store);
  console.log(`${language} library: index ${libraries[language]}`);
}
const libraryFor = (language) => (libraries[language] ? openLibrary(libraries[language], store) : null);
const checks = JSON.parse(readFileSync(CHECKS, "utf8"));
const base = fileURLToPath(new URL(".", CHECKS));

const roots = {};
const refused = {};
for (const language of languages) {
  const project = join(out, language, "app");
  const taken = await runLexleanWasm(project, ["snapshot", "--all"]);
  if (taken.exit !== 0) {
    console.error(JSON.stringify((await wasmCheck(project)).diagnostics ?? [], null, 1));
    throw new Error(`LexLean refused ${project}`);
  }
  const sources = files(join(project, "src")).sort().map((path) => ({ path: relative(project, path), bytes: readFileSync(path) }));
  const name = language === "all" ? "uor-x" : `uor-x-${language}`;
  const snapshot = JSON.parse(taken.stdout.toString());
  const made = storeModel(snapshot, store, { name, sources });
  const opened = await openRoot(made.root, store);
  const { total, passed } = await opened.acceptance();
  if (passed !== total) throw new Error(`${name}: ${passed} of ${total} acceptance vectors pass`);
  console.log(`${name}: root ${made.root}, ${made.objects} objects, ${passed} of ${total} vectors`);
  const units = checks.filter((u) => language === "all" || (ROOT_OF[u.language] ?? u.language) === language);
  const results = await checkUnits(units, base, { root: await openKappa(made.root, store), libraryFor, snapshot });
  for (const r of results) console.log(`  ${r.ok ? "runs" : "FAILS"} ${r.unit}${r.ok ? "" : `: ${r.detail}`}`);
  if (results.every((r) => r.ok)) roots[language] = made.root;
  else {
    refused[language] = { root: made.root, failed: results.filter((r) => !r.ok) };
    console.log(`  ${name} is left out of the catalog`);
  }
}
writeFileSync(join(out, "catalog.json"), JSON.stringify({ schema: CATALOG_SCHEMA, roots, libraries, refused }, null, 2) + "\n");
process.exitCode = Object.keys(refused).length ? 1 : 0;
