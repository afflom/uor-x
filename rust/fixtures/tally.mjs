#!/usr/bin/env node
// The tally: every fixture case and unit test, run on uor-x's evaluator guest, and its outcomes and fuel written
// beside this script.
//
//   node rust/fixtures/tally.mjs [STORE_DIR]   (default STORE_DIR: the workspace's store/, gitignored)
//
// The fixtures are RustFixtures::fixtures of the fixtures project (rust/fixtures.lexlean.toml), read from LexLean's
// snapshot (app/host/model.mjs). A session module (app/host/kappa.mjs sessionModule) starts from Testing::start of
// them, so the guest runs each trial at Testing::firstFuel: a case through core (Testing::runLowered, from the fixture's program lowered once) and through UORust's
// own evaluator (Mir.evaluate) and, when neither is exhausted, again from its entry body alone with each uor.load
// answered from the fixture's program (Testing::onDemand); a unit test through core. Each step (Testing::measure)
// runs again, at twice its fuel, every trial an evaluator ran out of fuel on, and the session steps until its state
// stays the same (app/host/kappa.mjs settledState): each trial's fuel is the least power of two from firstFuel at which no evaluator is exhausted.
//
// outcomes.json has one row per case: its outcome through core, its fuel, the bodies it loads on demand, and each
// evaluator whose outcome differs ("mir": UORust's evaluator; "loaded": core run on demand). The state's bytes write
// each distinct value once (app/host/equations.mjs stateValues), so two outcomes are the same exactly when they are
// written at one position. A unit test's row is named by the theorem that states it passes (`passes<index>`) and
// says whether it passes through core: it returns, or raises a panic exactly when it expects one. fuel.json holds
// each row's fuel, {fixture: {case: fuel}}, which authoring/fixtures.py states the theorems with. Prints how many
// rows end in each kind of outcome and every case whose evaluators differ, and exits 1 when any does.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { manifestOf, sessionModule, SESSION_ONLY, settledState, storeModel } from "../../app/host/kappa.mjs";
import { snapshot, WORKSPACE } from "../../app/host/model.mjs";
import { stateValues } from "../../app/host/equations.mjs";
import { folderStore } from "../../app/host/verdant.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SCOPE = "fixtures.lexlean.toml";
// The definitions the session runs: its initial state is START of FIXTURES, its step MEASURE.
const FIXTURES = { module: "RustFixtures", name: "fixtures" };
const START = { module: "Testing", name: "start" };
const MEASURE = { module: "Testing", name: "measure" };
// The session module's own name: one no module of the project has, since a LexLean name has no hyphen.
const TALLY = "fixtures-tally";
// A unit test's row is the theorem that states it passes: PASSES and the test's index in its fixture.
const PASSES = "passes";
// Testing::Trial's constructor for a unit test.
const UNIT = "unit";

const model = snapshot("rust", SCOPE);
const moduleNamed = (name) => model.modules.find((m) => m.name === name);
const declared = ({ module, name }) => moduleNamed(module).semantic.declarations.find((d) => d.name === name);
const leanName = ({ module, name }) => `${moduleNamed(module).lean_module}.${name}`;
const call = (f, args) => ({ kind: "call", function: f, arguments: args });

const store = folderStore(process.argv[2] ?? join(WORKSPACE, "store"));
const own = sessionModule({
  name: TALLY, lean: TALLY, imports: [FIXTURES.module, START.module],
  // The state is what the step takes: its first parameter's type.
  state: declared(MEASURE).parameters[0].type,
  initial: call(START, [call(FIXTURES, [])]),
  step: leanName(MEASURE),
});
const started = Date.now();
// The tally's root is only run in a session (settledState).
const { root } = storeModel({ ...model, modules: [...model.modules, own] }, store, { name: TALLY, worlds: SESSION_ONLY });

const state = await settledState(root, store);

const { values } = stateValues(state, manifestOf(root, store).manifest);
const position = new Map(values.map((v, i) => [v, i]));
// A constructor's own name, after its type's; a value's record fields by name.
const ownName = (c) => c.slice(c.lastIndexOf(".") + 1);
const fields = (v) => v.fields;
// An outcome's kind, and the text it carries when it carries one (a reason, a kind, a path).
const tag = (outcome) => {
  const detail = outcome.a.find((x) => typeof x === "string");
  return detail === undefined ? { kind: ownName(outcome.c) } : { detail, kind: ownName(outcome.c) };
};
// The state is the list of trials, last.
const listed = (v) => (v.a.length ? [v.a[0], ...listed(v.a[1])] : []);
const rows = [];
const tests = new Map();
for (const tried of listed(values[values.length - 1]).map(fields)) {
  const [fixture, run] = tried.trial.a.map(fields);
  const measured = tried.measured;
  const fuel = Number(tried.fuel);
  if (ownName(tried.trial.c) === UNIT) {
    const index = tests.get(fixture.name) ?? 0;
    tests.set(fixture.name, index + 1);
    const [passes] = measured.a;
    rows.push({ case: `${PASSES}${index}`, fixture: fixture.name, fuel, outcome: { kind: passes ? "passes" : "fails" }, test: run.name });
    continue;
  }
  const [core, mir, loaded] = measured.a;
  const differs = Object.fromEntries(Object.entries({ mir, loaded: fields(loaded).outcome })
    .filter(([, o]) => position.get(o) !== position.get(core)).map(([evaluator, o]) => [evaluator, tag(o)]));
  rows.push({ case: run.name, differs, fixture: fixture.name, fuel, loads: Number(fields(loaded).loads), outcome: tag(core) });
}

const fuel = {};
for (const row of rows) (fuel[row.fixture] ??= {})[row.case] = row.fuel;
const sorted = (v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : Array.isArray(v) ? v.map(sorted) : v);
writeFileSync(join(here, "outcomes.json"), JSON.stringify(rows, null, 1) + "\n");
writeFileSync(join(here, "fuel.json"), JSON.stringify(sorted(fuel), null, 1));
const kinds = new Map();
for (const row of rows) kinds.set(row.outcome.kind, (kinds.get(row.outcome.kind) ?? 0) + 1);
for (const [kind, n] of [...kinds].sort()) console.log(n, kind);
const differing = rows.filter((row) => row.differs && Object.keys(row.differs).length);
for (const row of differing) console.log(`  ${row.fixture} ${row.case}: core ${JSON.stringify(row.outcome)}, ${JSON.stringify(row.differs)}`);
console.log(`${differing.length} differ (${rows.length} rows on the guest, ${Date.now() - started} ms)`);
process.exitCode = differing.length ? 1 : 0;
