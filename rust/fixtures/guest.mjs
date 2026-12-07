#!/usr/bin/env node
// Run every fixture case on uor-x's evaluator guest, through the rust κ-root, and compare each
// outcome with the one fixtures/tally.sh found by running the same case with Lean's compiler (outcomes.json).
//
//   node rust/fixtures/guest.mjs CATALOG STORE
//
// CATALOG and STORE are what tools/roots.sh writes (OUT_DIR/catalog.json, STORE_DIR). Each fixture is one
// unit: its own bodies and one case body per case (the `cases` program of its *Identity module), with every
// case as a test of no arguments, its definitions LexLean's (the fixtures project's snapshot, app/host/unit.mjs).
// The request is the vectors facet, whose answer LexLean reads (app/host/model.mjs vectorsOf); library bodies
// load from the κ store as the run asks (app/host/library.mjs), in a session from the catalog's rust checkpoint. When the guest traps, app/host/reference.mjs answers the same
// request on the reference evaluator, to compare with. Exits 1 when any case differs or a unit traps.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { container, definesOf } from "../../app/host/unit.mjs";
import { snapshot, vectorsOf } from "../../app/host/model.mjs";
import { folderStore, openCatalog } from "../../app/host/verdant.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const VECTORS = "text/x-lexlean;facet=vectors";
// A vector's request is the test request `test <name>` (App.Export).
const TEST = "test ";
const SCOPE = "fixtures.lexlean.toml";
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
// The fixtures: each directory here with a fixture.json ({name, module}), which the front end writes beside the
// fixture's cases.json.
const FIXTURES = readdirSync(here, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(here, d.name, "fixture.json")))
  .map((d) => readJson(join(here, d.name, "fixture.json")));

// tally.sh's outcomes (outcomes.json): each case's outcome through core, by fixture and case; the kind is the tag.
const tally = new Map(readJson(join(here, "outcomes.json")).map((row) => [`${row.fixture} ${row.case}`, row.outcome.kind]));
// A guest response is "pass <outcome>" or "fail <outcome>"; its first word after that is the tag.
const tagOf = (response) => response.split(" ")[1];
const KIN = { raised: "panicked" }; // core's word for a Rust panic

const [catalogPath, storeDir] = process.argv.slice(2);
const root = await openCatalog(catalogPath, folderStore(storeDir)).rootFor("rust");
// A unit's modules: its *Identity module and the part modules of a *Mir it imports, which hold the unit's own
// bodies (library bodies stay in the κ store; Mir and Natives are the root's).
const PROGRAM = "Mir";
const modulesOf = (mod) => {
  const identity = snapshot("rust", SCOPE).modules.find((m) => m.name === `${mod}Identity`);
  const parts = identity.imports.filter((i) => i.includes(".") && i.split(".")[0].endsWith(PROGRAM) && i.split(".")[0] !== PROGRAM);
  return [...parts, identity.name];
};

let bad = 0;
for (const { name: fx, module: mod } of FIXTURES) {
  const cases = readJson(join(here, fx, "cases.json"));
  const { defines, names } = definesOf("rust", SCOPE, modulesOf(mod));
  const bytes = container({
    name: mod, language: "rust", program: "cases", defines,
    testList: cases.map((c) => ({ name: c.theorem, body: c.case, expectsPanic: false })),
  });
  const request = new Uint8Array(Buffer.concat([Buffer.from(VECTORS + "\n"), bytes]));
  let answer;
  const started = Date.now();
  try {
    answer = Buffer.from(await root.answer(request, { preload: names }));
  } catch (error) {
    bad += 1;
    console.log(`${fx}: the guest trapped (${error.message}); compare with app/host/reference.mjs on this request`);
    continue;
  }
  const got = new Map(vectorsOf(answer, mod).map((v) => [v.request.startsWith(TEST) ? v.request.slice(TEST.length) : v.request, v.response]));
  let differs = 0;
  for (const c of cases) {
    const response = got.get(c.theorem);
    const want = tally.get(`${fx} ${c.theorem}`);
    const tag = response && (KIN[tagOf(response)] ?? tagOf(response));
    if (tag !== want) {
      differs += 1;
      if (differs <= 5) console.log(`  ${fx} ${c.theorem}: guest ${response ?? "(no answer)"}, tally ${want}`);
    }
  }
  bad += differs ? 1 : 0;
  console.log(`${fx}: ${cases.length} cases on the guest, ${differs} differ from the tally (${Date.now() - started} ms)`);
}
process.exitCode = bad ? 1 : 0;
