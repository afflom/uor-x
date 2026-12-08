// Run corpus programs as Verdant runs them: each one is a unit container
// (app/host/unit.mjs) asked for its vectors facet and answered by the
// JavaScript κ-root on uor-x's evaluator guest (app/host/verdant.mjs), which
// loads the prelude bodies a run calls from the library's κ objects
// (app/host/library.mjs), in a session from the catalog's JavaScript
// checkpoint (the prelude's realm already made). The first round carries the
// bodies the program names (frontend/library.mjs unitLoads). Answers are kept
// by κ in STORE, so a program answered before is read back. Prints
// path<TAB>agrees|DIFFERS<TAB>milliseconds, comparing the vector's response
// with the one the expected outcome (harness/expected.mjs) gives.
//   node harness/guest/run.mjs CATALOG STORE FILE...
// CATALOG and STORE are what tools/roots.sh STORE OUT javascript writes.
// Each program is given its measured fuel (corpus/fuel.tsv,
// harness/runner/measure-fuel.sh).
// UORX_TRACE=1 prints each request round (its answer's first line: a load
// round's, or the facet's header); UORX_REQUESTS=DIR writes each
// program's request to DIR/<name>.request, for
// app/host/profile.mjs CATALOG STORE PROFILE_GUEST javascript FILE.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scriptTerm } from "../../frontend/emit-lex.mjs";
import { unitLoads } from "../../frontend/library.mjs";
import { arenaOf } from "../../frontend/to-lex.mjs";
import { CORPUS, expectedOf } from "../expected.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../../app/host");
const load = (m) => import(pathToFileURL(path.join(host, m)).href);
const { container } = await load("unit.mjs");
const { VECTORS } = await load("check.mjs");
const { folderStore, openCatalog } = await load("verdant.mjs");
const { vectorsOf } = await load("model.mjs");

// the root, library and checkpoint the catalog names for JavaScript
const [catalogFile, storeDir, ...files] = process.argv.slice(2);
const root = await openCatalog(catalogFile, folderStore(storeDir)).rootFor("javascript");
const round = process.env.UORX_TRACE
  ? (request, answer, ms) => console.error(`  ${request.length} bytes in ${ms} ms -> ${new TextDecoder().decode(answer).split("\n")[0]}`)
  : null;

// The unit, in module form so that its vectors answer is the module
// <UNIT>.Vectors; its program is the script, its one test js/main (the
// program's main() under the observer).
const UNIT = "Corpus";
const TESTS = [{ name: "main", body: "js/main", expectsPanic: false }];

// The response a vector carries for the expected outcome: "pass" and the
// core outcome Census::renderOutcome writes when the observer returned its
// text, a JS string (Js.Values: adt "string", its length, a Braun tree of
// its UTF-16 units, index 0 at the root, odd indices left, even right);
// "fail" and `undefined <construct>` when the model refuses the program.
const { BYTE_BITS } = await load("octet.mjs");
const UNIT_TYPE = "u" + Uint16Array.BYTES_PER_ELEMENT * BYTE_BITS;
const braun = (units) =>
  units.length === 0 ? "()"
    : `(tuple ${units[0]}${UNIT_TYPE} ${braun(units.filter((_, i) => i % 2 === 1))} ${braun(units.filter((_, i) => i > 0 && i % 2 === 0))})`;
function responseFor(expected) {
  if ("refused" in expected) return `fail undefined ${expected.refused}`;
  const text = expected.observed;
  const units = Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
  return `pass returned (adt string ${units.length} ${braun(units)})`;
}

// the fuel each corpus program needs, by its path under corpus/
const fuels = new Map(fs.readFileSync(path.join(CORPUS, "fuel.tsv"), "utf8").split("\n").filter(Boolean).map((l) => l.split("\t")));

for (const file of files) {
  const name = path.relative(CORPUS, path.resolve(file));
  const fuel = fuels.get(name);
  if (fuel === undefined) throw new Error(`${file} has no fuel: run harness/runner/measure-fuel.sh`);
  const arena = arenaOf(file, true);
  const bytes = container({ name: UNIT, language: "javascript", defines: [{ name: "program", text: scriptTerm(arena) }], program: "program", testList: TESTS, fuel });
  const request = Buffer.concat([Buffer.from(VECTORS + "\n"), bytes]);
  if (process.env.UORX_REQUESTS) fs.writeFileSync(path.join(process.env.UORX_REQUESTS, path.basename(file) + ".request"), request);
  const started = Date.now();
  const answer = await root.answer(request, { preload: unitLoads(arena), round });
  const vectors = vectorsOf(answer, UNIT);
  const want = responseFor(expectedOf(name));
  const agrees = vectors.length === 1 && vectors[0].response === want;
  console.log(`${file}\t${agrees ? "agrees" : "DIFFERS"}\t${Date.now() - started}`);
  if (!agrees) console.error(`${file}: expected ${want}\n  got ${JSON.stringify(vectors)}`);
}
