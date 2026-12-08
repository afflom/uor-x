// Run the module examples (corpus-modules/<program>/, entry main.ts or
// main.js) on Verdant as κ module graphs, and compare each outcome with
// node's (harness/node-modules.mjs), or with the refusal
// corpus-modules/refused.tsv names (program<TAB>construct).
//   node harness/guest/modules.mjs CATALOG STORE [PROGRAM...]   (from js/)
// CATALOG and STORE are what tools/roots.sh STORE OUT javascript writes. Each
// file of a program is compiled to its own κ objects (frontend/modules.mjs)
// and stored as a κ module (app/host/modules.mjs storeModule); the modules the
// entry reaches are linked into a graph against the catalog's javascript
// library (linkModules), its imports resolved by κ. The unit's program is only
// the entry script; the run loads every module body, and every prelude body,
// from the graph (openModuleGraph as the run's library), the entry module's
// wrapper and what it reaches in the first round. Prints
// program<TAB>agrees|DIFFERS<TAB>modules<TAB>bodies<TAB>fuel<TAB>ms
// per program, then a summary; exits 1 on any difference.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileProgram, wrapperPath } from "../../frontend/modules.mjs";
import { unitLoads } from "../../frontend/library.mjs";
import { scriptName } from "../../frontend/to-lex.mjs";
import { answerUnit, observedResponse, refusedResponse, unitName } from "./unit.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../../app/host");
const load = (m) => import(pathToFileURL(path.join(host, m)).href);
const { readAnswers } = await load("check.mjs");
const { folderStore, openCatalog } = await load("verdant.mjs");
const { linkModules, openModuleGraph, storeModule } = await load("modules.mjs");

const PROGRAMS = path.join(here, "../../corpus-modules");
const LANGUAGE = "javascript";
// a program's entry module: the file of its folder named main
const ENTRY = "main";

const [catalogFile, storeDir, ...named] = process.argv.slice(2);
const store = folderStore(storeDir);
const { rootFor, catalog } = openCatalog(catalogFile, store);
const root = await rootFor(LANGUAGE);
const base = catalog.libraries?.[LANGUAGE];
if (!base) throw new Error(`${catalogFile} names no ${LANGUAGE} library to link against`);

const refused = new Map(fs.readFileSync(path.join(PROGRAMS, "refused.tsv"), "utf8").split("\n").filter(Boolean).map((l) => l.split("\t")));
const programs = named.length ? named : fs.readdirSync(PROGRAMS).filter((d) => fs.statSync(path.join(PROGRAMS, d)).isDirectory()).sort();

const entryOf = (dir) => {
  const found = fs.readdirSync(dir).filter((f) => path.parse(f).name === ENTRY);
  if (found.length !== 1) throw new Error(`${dir} has ${found.length} files named ${ENTRY}`);
  return path.join(dir, found[0]);
};
// node's outcome (its warnings, on stderr, are not the program's)
const nodeOutcome = (entry) => execFileSync(process.execPath, ["--no-experimental-strip-types", path.join(here, "../node-modules.mjs"), entry],
  { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

const results = [];
for (const program of programs) {
  const started = Date.now();
  const dir = path.join(PROGRAMS, program);
  const entryFile = entryOf(dir);
  const { entry, modules, script } = compileProgram(entryFile, dir);
  for (const m of [script, ...modules]) if (m.errors.length) throw new Error(`${program}: ${m.errors.join("; ")}`);
  const labels = modules.map(({ name, bodies, imports }) => storeModule({ language: LANGUAGE, name, bodies, imports }, store));
  const { label } = linkModules({ language: LANGUAGE, entry, modules: labels, base }, store);
  const unit = unitName(scriptName(path.join("modules", program)));
  const { fuel, answer } = await answerUnit(root, store, {
    unit,
    arena: script,
    library: openModuleGraph(label, store),
    preload: [...unitLoads(script), wrapperPath(entry)],
  });
  const expected = refused.has(program) ? refusedResponse(refused.get(program)) : observedResponse(nodeOutcome(entryFile));
  results.push({ program, unit, answer, expected, fuel,
    modules: modules.length, bodies: modules.reduce((n, m) => n + m.bodies.length, 0), ms: Date.now() - started });
}

const vectors = readAnswers(results, root.root, store);
const agreeing = results.filter((r, i) => {
  const [vector, ...more] = vectors[i];
  if (!vector || more.length) throw new Error(`${r.program} answers ${vectors[i].length} vectors for its one test`);
  const agrees = vector.response === r.expected;
  console.log([r.program, agrees ? "agrees" : "DIFFERS", r.modules, r.bodies, r.fuel, r.ms].join("\t"));
  if (!agrees) console.log(`   expected: ${r.expected}\n   model:    ${vector.response}`);
  return agrees;
});
console.log(`${agreeing.length}/${results.length} agree (${agreeing.filter((r) => refused.has(r.program)).length} refused as expected)`);
process.exitCode = agreeing.length === results.length ? 0 : 1;
