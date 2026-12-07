#!/usr/bin/env node
// Run every fixture case and unit test on uor-x's evaluator guest through the rust κ-root, the app's own path, and
// compare each outcome with the one the tally (fixtures/tally.mjs, outcomes.json) found by running the fixtures'
// model on the guest.
//
//   node rust/fixtures/guest.mjs CATALOG STORE
//
// CATALOG and STORE are what tools/roots.sh writes (OUT_DIR/catalog.json, STORE_DIR). Each fixture is one
// unit: its own bodies and one case body per case (the `cases` program of its *Identity module), with every
// case as a test of no arguments and the unit's own tests (structure.json, with whether each expects a panic), its
// definitions LexLean's (the fixtures project's snapshot, app/host/unit.mjs). The request is the vectors facet, whose
// answer LexLean reads (app/host/model.mjs vectorsOf); library bodies load from the κ store as the run asks
// (app/host/library.mjs), in a session from the catalog's rust checkpoint. When the guest traps,
// app/host/reference.mjs answers the same request on the reference evaluator, to compare with. Prints every case
// whose outcome differs from the tally's (its kind, and its detail when the tally has one) and every test whose
// verdict does; exits 1 when any differs or a unit traps.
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

// The tally's rows (outcomes.json), by fixture and case.
const tally = new Map(readJson(join(here, "outcomes.json")).map((row) => [`${row.fixture} ${row.case}`, row]));
// A guest response is a verdict, "pass" or "fail", then the outcome core renders (UorXCore.Census::renderOutcome): a
// word, then what it carries. A tally row's case outcome is Rust's (Natives.observe), whose kind is that word, but
// for a panic, which core raises; a unit test's row says whether it passes.
const KIN = { panicked: "raised" };
const VERDICT = { passes: "pass", fails: "fail" };
const readResponse = (response) => {
  const [verdict, word, ...rest] = response.split(" ");
  return { verdict, word, detail: rest.join(" ") };
};
const caseDiffers = (got, { outcome }) => got.word !== (KIN[outcome.kind] ?? outcome.kind) || (outcome.detail !== undefined && got.detail !== outcome.detail);
const testDiffers = (got, { outcome }) => got.verdict !== VERDICT[outcome.kind];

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
  const structure = join(here, fx, "structure.json");
  const tests = existsSync(structure) ? readJson(structure).tests : [];
  const { defines, names } = definesOf("rust", SCOPE, modulesOf(mod));
  const bytes = container({
    name: mod, language: "rust", program: "cases", defines,
    testList: [...cases.map((c) => ({ name: c.theorem, body: c.case, expectsPanic: false })), ...tests],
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
  // Each case by its theorem's name, each test by the name of its row (the test it names).
  const rows = [...tally.values()].filter((row) => row.fixture === fx);
  const checks = [
    ...cases.map((c) => ({ name: c.theorem, row: tally.get(`${fx} ${c.theorem}`), differs: caseDiffers })),
    ...tests.map((t) => ({ name: t.name, row: rows.find((row) => row.test === t.name), differs: testDiffers })),
  ];
  let differs = 0;
  for (const { name, row, differs: differ } of checks) {
    const response = got.get(name);
    if (response !== undefined && row && !differ(readResponse(response), row)) continue;
    differs += 1;
    console.log(`  ${fx} ${name}: guest ${response ?? "(no answer)"}, tally ${row ? JSON.stringify(row.outcome) : "(no row)"}`);
  }
  bad += differs ? 1 : 0;
  console.log(`${fx}: ${cases.length} cases and ${tests.length} tests on the guest, ${differs} differ from the tally (${Date.now() - started} ms)`);
}
process.exitCode = bad ? 1 : 0;
