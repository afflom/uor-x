// One process of the guest corpus runner (harness/guest/run.mjs): runs corpus
// programs as Verdant runs them. Each one is a unit container
// (app/host/unit.mjs) asked for its vectors facet and answered by the
// JavaScript κ-root on uor-x's evaluator guest (app/host/verdant.mjs), which
// loads the prelude bodies a run calls from the library's κ objects
// (app/host/library.mjs), in a session from the catalog's JavaScript
// checkpoint (the prelude's realm already made). The first round carries the
// bodies the program names (frontend/library.mjs unitLoads). Each program runs
// with the least fuel with which it finishes (app/host/check.mjs fuelToFinish):
// measured on the guest the first time, then kept by κ in STORE with the
// answers, so a program answered before is read back.
//   node harness/guest/worker.mjs CATALOG STORE   (forked by run.mjs)
// Each message { file } is answered with { file, fuel, response, ms }.
// UORX_TRACE=1 prints each request round; UORX_REQUESTS=DIR writes each
// program's request to DIR/<name>.request, for
// app/host/profile.mjs CATALOG STORE PROFILE_GUEST javascript FILE.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MODULE, scriptValue } from "../../frontend/emit-lex.mjs";
import { unitLoads } from "../../frontend/library.mjs";
import { arenaOf } from "../../frontend/to-lex.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../../app/host");
const load = (m) => import(pathToFileURL(path.join(host, m)).href);
const { container } = await load("unit.mjs");
const { VECTORS, fuelToFinish } = await load("check.mjs");
const { folderStore, openCatalog } = await load("verdant.mjs");
const { leanModuleOf, vectorsOf } = await load("model.mjs");
const { build } = await load("term.mjs");

// the root, library and checkpoint the catalog names for JavaScript
const [catalogFile, storeDir] = process.argv.slice(2);
const store = folderStore(storeDir);
const root = await openCatalog(catalogFile, store).rootFor("javascript");
const round = process.env.UORX_TRACE
  ? (request, answer, ms) => console.error(`  ${request.length} bytes in ${ms} ms -> ${new TextDecoder().decode(answer).split("\n", 1)[0]}`)
  : null;

// The unit, in module form so that its vectors answer is the module
// <UNIT>.Vectors; its program is the script, its one test js/main (the
// program's main() under the observer).
const UNIT = "Corpus";
const TESTS = [{ name: "main", body: "js/main", expectsPanic: false }];
// The script's type, as the unit packs it (app/host/packed.mjs).
const SCRIPT = build.type(leanModuleOf("js", MODULE), "Script");

// The response each answer read so far holds, by the answer's text: runs that
// stop alike (or finish alike) give the same answer whatever their fuel, so
// LexLean reads it once.
const read = new Map();
function responseOf(answer) {
  const key = new TextDecoder().decode(answer);
  if (!read.has(key)) {
    const vectors = vectorsOf(answer, UNIT);
    if (vectors.length !== TESTS.length) throw new Error(`${vectors.length} vectors for ${TESTS.length} tests`);
    read.set(key, vectors[0].response);
  }
  return read.get(key);
}

/** The request of `file`'s unit, run with `fuel`. */
function requestOf(arena, fuel) {
  const program = { module: MODULE, name: "program", body: scriptValue(arena), type: SCRIPT };
  const bytes = container({ name: UNIT, language: "javascript", defines: [program], program: program.name, testList: TESTS, fuel });
  return Buffer.concat([Buffer.from(VECTORS + "\n"), bytes]);
}

/**
 * `file`'s response with the least fuel with which it finishes (app/host/check.mjs fuelToFinish), measured on the
 * guest the first time the root, library and program are seen and then read back from the store.
 */
async function run(file) {
  const arena = arenaOf(file, true);
  const preload = unitLoads(arena);
  const attempt = async (fuel) => {
    const request = requestOf(arena, fuel);
    if (process.env.UORX_REQUESTS) fs.writeFileSync(path.join(process.env.UORX_REQUESTS, path.basename(file) + ".request"), request);
    const response = responseOf(await root.answer(request, { preload, round }));
    return { got: response, responses: [response] };
  };
  const { fuel, got } = await fuelToFinish({ root: root.root, checkpoint: root.checkpoint, library: root.library, unfuelled: requestOf(arena, 0) }, store, attempt);
  return { fuel, response: got };
}

process.on("message", async ({ file }) => {
  const started = Date.now();
  process.send({ file, ...(await run(file)), ms: Date.now() - started });
});
process.send({ ready: true });
