// One process of the guest corpus runner (harness/guest/run.mjs): runs corpus
// programs as Verdant runs them. Each one is a unit container
// (app/host/unit.mjs) asked for its vectors facet and answered by the
// JavaScript κ-root on uor-x's evaluator guest (app/host/verdant.mjs), which
// loads the prelude bodies a run calls from the library's κ objects
// (app/host/library.mjs), in a session from the catalog's JavaScript
// checkpoint (the prelude's realm already made). The first round carries the
// bodies the program names (frontend/library.mjs unitLoads). Answers are kept
// by κ in STORE, so a program answered before is read back.
//   node harness/guest/worker.mjs CATALOG STORE   (forked by run.mjs)
// Each message { file, fuel } is answered with { file, fuel, response, ms }:
// the response of the unit's one vector, run with that fuel. A message
// { file } with no fuel is answered the same way, with the least fuel with
// which the run finishes, measured on the guest.
// UORX_TRACE=1 prints each request round; UORX_REQUESTS=DIR writes each
// program's request to DIR/<name>.request, for
// app/host/profile.mjs CATALOG STORE PROFILE_GUEST javascript FILE.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scriptTerm } from "../../frontend/emit-lex.mjs";
import { unitLoads } from "../../frontend/library.mjs";
import { arenaOf } from "../../frontend/to-lex.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../../app/host");
const load = (m) => import(pathToFileURL(path.join(host, m)).href);
const { container } = await load("unit.mjs");
const { VECTORS } = await load("check.mjs");
const { folderStore, openCatalog } = await load("verdant.mjs");
const { vectorsOf } = await load("model.mjs");

// the root, library and checkpoint the catalog names for JavaScript
const [catalogFile, storeDir] = process.argv.slice(2);
const root = await openCatalog(catalogFile, folderStore(storeDir)).rootFor("javascript");
const round = process.env.UORX_TRACE
  ? (request, answer, ms) => console.error(`  ${request.length} bytes in ${ms} ms -> ${new TextDecoder().decode(answer).split("\n", 1)[0]}`)
  : null;

// The unit, in module form so that its vectors answer is the module
// <UNIT>.Vectors; its program is the script, its one test js/main (the
// program's main() under the observer).
const UNIT = "Corpus";
const TESTS = [{ name: "main", body: "js/main", expectsPanic: false }];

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

/** The response of `file`'s one vector, run with `fuel`. */
async function respond(file, arena, fuel) {
  const bytes = container({ name: UNIT, language: "javascript", defines: [{ name: "program", text: scriptTerm(arena) }], program: "program", testList: TESTS, fuel });
  const request = Buffer.concat([Buffer.from(VECTORS + "\n"), bytes]);
  if (process.env.UORX_REQUESTS) fs.writeFileSync(path.join(process.env.UORX_REQUESTS, path.basename(file) + ".request"), request);
  return responseOf(await root.answer(request, { preload: unitLoads(arena), round }));
}

// A run that stopped short of its outcome. Facets.Vectors writes a response as
// "fail " for a test that did not pass, then Census::renderOutcome of the
// outcome, whose first word is the outcome's constructor: `exhausted` (the
// steps ran out), or, when App.Drive's rounds ran out first, the `native` or
// host `effect` call it stopped at.
const STOPS = ["exhausted", "native", "effect"].map((kind) => `fail ${kind}`);
const stopped = (response) => STOPS.some((s) => response === s || response.startsWith(`${s} `));

/**
 * The least fuel with which `file` finishes, and its response: the fuel is
 * doubled from one step until the run finishes, then bisected between the
 * last fuel that stopped and the first that finished.
 */
async function measure(file, arena) {
  let short = 0, enough = 1, response;
  while (stopped((response = await respond(file, arena, enough)))) [short, enough] = [enough, enough * 2];
  while (enough - short > 1) {
    const mid = short + Math.floor((enough - short) / 2);
    const got = await respond(file, arena, mid);
    if (stopped(got)) short = mid;
    else [enough, response] = [mid, got];
  }
  return { fuel: enough, response };
}

process.on("message", async ({ file, fuel }) => {
  const started = Date.now();
  const arena = arenaOf(file, true);
  const got = fuel === undefined ? await measure(file, arena) : { fuel, response: await respond(file, arena, fuel) };
  process.send({ file, ...got, ms: Date.now() - started });
});
process.send({ ready: true });
