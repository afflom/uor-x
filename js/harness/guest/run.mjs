// Run corpus programs as Verdant runs them: each one is a unit container
// (app/host/unit.mjs) asked for its vectors facet and answered by the
// JavaScript κ-root on uor-x's evaluator guest (app/host/verdant.mjs), which
// loads the prelude bodies a run calls from the library's κ objects
// (app/host/library.mjs). Prints path<TAB>outcome<TAB>milliseconds, the
// outcome as the observer (prelude/observe.js) renders it.
//   node harness/guest/run.mjs CATALOG STORE FILE...
// CATALOG and STORE are what tools/roots.sh STORE OUT javascript writes.
// Each program is given its measured fuel (corpus/fuel.tsv,
// harness/runner/measure-fuel.sh).
// UORX_REQUESTS=DIR also writes each program's request to DIR/<name>.request,
// for app/host/profile.mjs CATALOG STORE PROFILE_GUEST javascript FILE.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { moduleFor } from "../../frontend/to-lex.mjs";
import { escape } from "../expected.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../../app/host");
const load = (m) => import(pathToFileURL(path.join(host, m)).href);
const { container } = await load("unit.mjs");
const { folderStore, openKappa } = await load("verdant.mjs");
const { openLibrary, withLibrary } = await load("library.mjs");

// the root and library the catalog names for JavaScript, opened as
// verdant.mjs openCatalog opens them, with each request round timed
// (UORX_TRACE=1 prints them)
const [catalogFile, storeDir, ...files] = process.argv.slice(2);
const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
const store = folderStore(storeDir);
const kappaRoot = await openKappa(catalog.roots.javascript, store);
const library = openLibrary(catalog.libraries.javascript, store);
const round = async (request) => {
  const started = Date.now();
  const answer = await kappaRoot.dispatch(request);
  if (process.env.UORX_TRACE)
    console.error(`  ${request.length} bytes in ${Date.now() - started} ms -> ${new TextDecoder().decode(answer.subarray(0, 60)).replaceAll("\n", " ")}`);
  return answer;
};
const root = { dispatch: (request) => withLibrary(round, library, request) };

// the unit's one test: js/main, the program's main() under the observer
const TESTS = "definition{\n  name: tests,\n  parameters: [],\n  result: (List UorXCore.Structure::Test),\n" +
  '  body: (cons (record UorXCore.Structure::Test {name := "main", body := "js/main", expectsPanic := false}) (nil UorXCore.Structure::Test))\n}\n';
// a vector's response: the outcome, after "pass " when the run returned,
// written as (prim utf8_encode "...") with JSON's escapes
const RESPONSE = "response := (prim utf8_encode ";
function responseOf(answer) {
  const at = answer.indexOf(RESPONSE);
  if (at < 0) return null;
  const open = at + RESPONSE.length;
  let end = open + 1;
  while (answer[end] !== '"') end += answer[end] === "\\" ? 2 : 1;
  return JSON.parse(answer.slice(open, end + 1));
}

// The outcome a vector carries is the core value the observer returned: a
// JS string, adt "string" over a Braun tree of its UTF-16 units (Js.Values).
// Read back as its text; anything else is shown as the guest printed it.
function braun(text) {
  let at = 0;
  const tree = () => {
    if (text.startsWith("()", at)) return (at += 2), [];
    if (!text.startsWith("(tuple ", at)) throw new Error("not a unit tree at " + at);
    const digits = at + "(tuple ".length, suffix = text.indexOf("u16 ", digits);
    const unit = Number(text.slice(digits, suffix));
    at = suffix + "u16 ".length;
    const odd = tree();
    at += 1;
    const even = tree();
    at += 1;
    const out = [unit];
    for (let j = 0; j < Math.max(odd.length, even.length); j++) {
      if (j < odd.length) out[2 * j + 1] = odd[j];
      if (j < even.length) out[2 * j + 2] = even[j];
    }
    return out;
  };
  return tree();
}
// "pass returned <string>" is the observer's text; "fail <outcome>" is a run
// that stopped (a refusal: "fail undefined <construct>"), shown as the lake
// runner shows it
const RETURNED = "pass returned (adt string ", FAILED = "fail ";
function outcomeOf(response) {
  if (response.startsWith(FAILED)) return response.slice(FAILED.length);
  if (!response.startsWith(RETURNED) || !response.endsWith(")")) return response;
  const tree = response.slice(RETURNED.length, -1);
  return String.fromCharCode(...braun(tree.slice(tree.indexOf(" ") + 1)));
}

// the fuel each corpus program needs, by its path under corpus/
const corpus = path.join(here, "../../corpus");
const fuels = new Map(fs.readFileSync(path.join(corpus, "fuel.tsv"), "utf8").split("\n").filter(Boolean).map((l) => l.split("\t")));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uorx-guest-"));
for (const file of files) {
  const { text, index } = moduleFor("Unit", [file], true);
  const unit = path.join(tmp, "unit.lex.tex");
  fs.writeFileSync(unit, text.replace("\\end{semanticmodule}", TESTS + "\\end{semanticmodule}"));
  const fuel = fuels.get(path.relative(corpus, path.resolve(file)));
  if (fuel === undefined) throw new Error(`${file} has no fuel: run harness/runner/measure-fuel.sh`);
  const bytes = container({ name: "unit", language: "javascript", modules: [unit], program: index[0].name, tests: "tests", fuel });
  const request = Buffer.concat([Buffer.from("text/x-lexlean;facet=vectors\n"), bytes]);
  if (process.env.UORX_REQUESTS) fs.writeFileSync(path.join(process.env.UORX_REQUESTS, path.basename(file) + ".request"), request);
  const started = Date.now();
  const answer = new TextDecoder().decode(await root.dispatch(request));
  const response = responseOf(answer);
  const outcome = response !== null ? outcomeOf(response) : "no vector: " + answer.slice(0, 200);
  console.log(`${file}\t${escape(outcome)}\t${Date.now() - started}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
