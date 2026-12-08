// Run the differential corpus on Verdant: every program (or the FILEs named)
// runs on uor-x's evaluator guest through the javascript κ-root
// (harness/guest/worker.mjs, one process per processor), with the least fuel
// with which it finishes, and its response is compared with the one node's
// outcome gives (corpus/expected.tsv, refusals from corpus/refused.tsv).
//   node harness/guest/run.mjs CATALOG STORE [FILE...]   (from js/)
// CATALOG and STORE are what tools/roots.sh STORE OUT javascript writes. A
// program's fuel is measured on the guest the first time its guest,
// checkpoint, library and program are seen, and kept by κ in STORE with the
// answers (app/host/check.mjs fuelToFinish), so a run again on the same roots reads
// both back, and an interrupted run resumes. The answers the workers give are
// read by LexLean here, all that have come in at once, and each reading is
// kept by κ in STORE too (app/host/check.mjs readAnswers). Prints
// path<TAB>agrees|DIFFERS<TAB>fuel<TAB>milliseconds per program, then a
// summary. A program whose response differs must be listed, with its
// explanation, in corpus/differences.tsv (path<TAB>explanation); the run exits
// 1 on any difference that is not. corpus/node-es5.tsv (harness/node-es5.mjs:
// node on the ES5 text the model consumes) is shown beside each difference.
import { fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CORPUS, unescape } from "../expected.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../../app/host");
const load = (m) => import(pathToFileURL(path.join(host, m)).href);
const { readAnswers } = await load("check.mjs");
const { folderStore } = await load("verdant.mjs");
const [catalogFile, storeDir, ...named] = process.argv.slice(2);
const store = folderStore(storeDir);

/** A table of the corpus: path<TAB>value per line, values escaped (harness/expected.mjs). */
function readTable(name) {
  const file = path.join(CORPUS, name);
  if (!fs.existsSync(file)) return new Map();
  return new Map(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => {
    const at = l.indexOf("\t");
    return [l.slice(0, at), unescape(l.slice(at + 1))];
  }));
}

const expected = readTable("expected.tsv");
const refused = readTable("refused.tsv");
const explained = readTable("differences.tsv");
const es5 = readTable("node-es5.tsv");
const files = named.length ? named.map((f) => path.relative(CORPUS, path.resolve(f))) : [...expected.keys()];
for (const f of files) if (!expected.has(f)) throw new Error(`${f} has no expected outcome: run harness/expected.mjs`);

// The response a vector carries for a node outcome: "pass" and the core
// outcome Census::renderOutcome writes when the observer returned its text, a
// JS string (Js.Values: adt "string", its length, a Braun tree of its UTF-16
// units, index 0 at the root, odd indices left, even right); "fail" and
// `undefined <construct>` when the model refuses the program.
const { BYTE_BITS } = await load("octet.mjs");
const UNIT_TYPE = "u" + Uint16Array.BYTES_PER_ELEMENT * BYTE_BITS;
const braun = (units) =>
  units.length === 0 ? "()"
    : `(tuple ${units[0]}${UNIT_TYPE} ${braun(units.filter((_, i) => i % 2 === 1))} ${braun(units.filter((_, i) => i > 0 && i % 2 === 0))})`;
const observedResponse = (text) => {
  const units = Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
  return `pass returned (adt string ${units.length} ${braun(units)})`;
};
const responseFor = (file) => (refused.has(file) ? `fail undefined ${refused.get(file)}` : observedResponse(expected.get(file)));

// The answers come in from the workers, read in batches: whatever came in
// while LexLean read the batch before is the next batch.
const model = new Map();
let root = null;
const unread = [];
let reading = null;
function readUnread() {
  const batch = unread.splice(0);
  const vectors = readAnswers(batch, root, store);
  batch.forEach((got, i) => {
    const [vector, ...more] = vectors[i];
    if (!vector || more.length) throw new Error(`${got.file} answers ${vectors[i].length} vectors for its one test`);
    model.set(got.file, vector.response);
    console.log(`${got.file}\t${vector.response === responseFor(got.file) ? "agrees" : "DIFFERS"}\t${got.fuel}\t${got.ms}`);
  });
  reading = null;
}
const toRead = (got) => {
  unread.push({ ...got, file: path.relative(CORPUS, got.file) });
  reading ??= setImmediate(readUnread);
};

// one worker per processor, each taking the next program when it is free,
// with the fuel the last program took as a guess of its own
const queue = [...files];
let guess;
const workers = Array.from({ length: Math.min(os.availableParallelism(), queue.length) }, () =>
  new Promise((resolve, reject) => {
    const worker = fork(path.join(here, "worker.mjs"), [catalogFile, storeDir]);
    let running = null;
    const next = () => {
      const file = (running = queue.shift());
      if (file === undefined) return worker.disconnect();
      worker.send({ file: path.join(CORPUS, file), guess });
    };
    worker.on("message", (got) => {
      if (got.ready) root = got.root;
      else {
        guess = got.fuel;
        toRead(got);
      }
      next();
    });
    worker.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`a worker exited with ${code}${running ? ` running ${running}` : ""}`))));
  }));
await Promise.all(workers);
readUnread();

const differ = files.filter((f) => model.get(f) !== responseFor(f));
const unexplained = differ.filter((f) => !explained.has(f));
console.log(`${files.length - differ.length}/${files.length} agree (${files.filter((f) => refused.has(f) && model.get(f) === responseFor(f)).length} refused as expected), ${differ.length - unexplained.length} differ as explained, ${unexplained.length} unexplained`);
for (const f of differ) {
  console.log(`${explained.has(f) ? "explained" : "UNEXPLAINED"} ${f}\n   node:  ${expected.get(f)}\n   model: ${model.get(f)}`);
  if (es5.has(f)) console.log(`   node on the ES5 emit: ${observedResponse(es5.get(f)) === model.get(f) ? "same as the model" : es5.get(f)}`);
  if (explained.has(f)) console.log(`   why:   ${explained.get(f)}`);
}
if (es5.size) console.log(`node on the ES5 emit agrees with the model on ${files.filter((f) => es5.has(f) && observedResponse(es5.get(f)) === model.get(f)).length}/${files.length}`);
for (const f of explained.keys()) if (files.includes(f) && !differ.includes(f)) console.log(`note: ${f} is listed in differences but now agrees`);
process.exitCode = unexplained.length ? 1 : 0;
