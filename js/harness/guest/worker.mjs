// One process of the guest corpus runner (harness/guest/run.mjs): runs corpus
// programs as Verdant runs them. Each one is a unit container
// (app/host/unit.mjs) asked for its vectors facet and answered by the
// JavaScript κ-root on uor-x's evaluator guest (app/host/verdant.mjs), which
// loads the prelude bodies a run calls from the library's κ objects
// (app/host/library.mjs), in a session from the catalog's JavaScript
// checkpoint (the prelude's realm already made). The first round carries the
// bodies the program names (frontend/library.mjs unitLoads). Each program runs
// with the least fuel with which it finishes (app/host/check.mjs fuelToFinish):
// measured on the guest the first time, from a guess (run.mjs gives the fuel
// the last program measured took: most programs take alike), then kept by κ
// in STORE with the answers, so a program answered before is read back.
//   node harness/guest/worker.mjs CATALOG STORE   (forked by run.mjs)
// The first message says { ready, root }, the root's κ. Each message
// { file, guess } is answered with { file, unit, fuel, answer, ms }: `answer`
// the κ of the answer, kept in STORE, for run.mjs to read with LexLean (the
// vectors module <unit>.Vectors), many at once.
// UORX_TRACE=1 prints each request round; UORX_REQUESTS=DIR writes each
// program's request to DIR/<name>.request, for
// app/host/profile.mjs CATALOG STORE PROFILE_GUEST javascript FILE.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MODULE, scriptValue } from "../../frontend/emit-lex.mjs";
import { unitLoads } from "../../frontend/library.mjs";
import { arenaOf, scriptName } from "../../frontend/to-lex.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../../app/host");
const load = (m) => import(pathToFileURL(path.join(host, m)).href);
const { container } = await load("unit.mjs");
const { VECTORS, fuelToFinish } = await load("check.mjs");
const { folderStore, openCatalog } = await load("verdant.mjs");
const { leanModuleOf } = await load("model.mjs");
const { build } = await load("term.mjs");

// the root, library and checkpoint the catalog names for JavaScript
const [catalogFile, storeDir] = process.argv.slice(2);
const store = folderStore(storeDir);
const root = await openCatalog(catalogFile, store).rootFor("javascript");
const round = process.env.UORX_TRACE
  ? (request, answer, ms) => console.error(`  ${request.length} bytes in ${ms} ms -> ${new TextDecoder().decode(answer).split("\n", 1)[0]}`)
  : null;

// A program's unit is named in module form, letters and digits that begin
// with a capital (App.Generate moduleName keeps such a name as it is): UNIT
// and the program's name in the corpus. So its vectors answer is the module
// <unit>.Vectors, and the answers of many programs can be read together. Its
// program is the script, its one test js/main (the program's main() under the
// observer).
const UNIT = "Corpus";
const TESTS = [{ name: "main", body: "js/main", expectsPanic: false }];
// The script's type, as the unit packs it (app/host/packed.mjs).
const SCRIPT = build.type(leanModuleOf("js", MODULE), "Script");

/** The request of the unit `name` of the script `script`, run with `fuel`. */
function requestOf(name, script, fuel) {
  const program = { module: MODULE, name: "program", body: script, type: SCRIPT };
  const bytes = container({ name, language: "javascript", defines: [program], program: program.name, testList: TESTS, fuel });
  return Buffer.concat([Buffer.from(VECTORS + "\n"), bytes]);
}

/**
 * `file`'s unit name, and its answer with the least fuel with which it finishes (app/host/check.mjs fuelToFinish),
 * measured on the guest from `guess` (a power of two, or none) the first time the root, library and program are seen
 * and then read back from the store. The unit has one test, so its answer holds one response and differs from another answer just when the response
 * does: the answers stand for the responses, and none is read while the fuel is measured.
 */
async function run(file, guess) {
  const arena = arenaOf(file, true);
  const preload = unitLoads(arena);
  const name = scriptName(file);
  const unit = `${UNIT}${name[0].toUpperCase()}${name.slice(1)}`;
  const script = scriptValue(arena);
  const attempt = async (fuel) => {
    const answer = await root.answer(requestOf(unit, script, fuel), { preload, round });
    return { got: answer, responses: [new TextDecoder().decode(answer)] };
  };
  const { fuel, got } = await fuelToFinish({ root: root.root, checkpoint: root.checkpoint, library: root.library, unfuelled: requestOf(unit, script, 0) }, store, attempt, guess);
  if (process.env.UORX_REQUESTS) fs.writeFileSync(path.join(process.env.UORX_REQUESTS, path.basename(file) + ".request"), requestOf(unit, script, fuel));
  return { unit, fuel, answer: store.put(got) };
}

process.on("message", async ({ file, guess }) => {
  const started = Date.now();
  process.send({ file, ...(await run(file, guess)), ms: Date.now() - started });
});
process.send({ ready: true, root: root.root });
