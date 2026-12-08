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
import { unitLoads } from "../../frontend/library.mjs";
import { arenaOf, scriptName } from "../../frontend/to-lex.mjs";
import { answerUnit, unitName } from "./unit.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../../app/host");
const { folderStore, openCatalog } = await import(pathToFileURL(path.join(host, "verdant.mjs")).href);

// the root, library and checkpoint the catalog names for JavaScript
const [catalogFile, storeDir] = process.argv.slice(2);
const store = folderStore(storeDir);
const root = await openCatalog(catalogFile, store).rootFor("javascript");
const round = process.env.UORX_TRACE
  ? (request, answer, ms) => console.error(`  ${request.length} bytes in ${ms} ms -> ${new TextDecoder().decode(answer).split("\n", 1)[0]}`)
  : null;

/** `file`'s unit name, and its answer with the least fuel with which it finishes (unit.mjs answerUnit). */
async function run(file, guess) {
  const arena = arenaOf(file, true);
  const unit = unitName(scriptName(file));
  const { fuel, answer, request } = await answerUnit(root, store, { unit, arena, preload: unitLoads(arena), guess, round });
  if (process.env.UORX_REQUESTS) fs.writeFileSync(path.join(process.env.UORX_REQUESTS, path.basename(file) + ".request"), request);
  return { unit, fuel, answer };
}

process.on("message", async ({ file, guess }) => {
  const started = Date.now();
  process.send({ file, ...(await run(file, guess)), ms: Date.now() - started });
});
process.send({ ready: true, root: root.root });
