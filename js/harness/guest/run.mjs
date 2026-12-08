// Run the differential corpus on Verdant: every program (or the FILEs named)
// runs on uor-x's evaluator guest through the javascript κ-root
// (harness/guest/worker.mjs, one process per processor), and its response is
// compared with the one node's outcome gives (corpus/expected.tsv, refusals
// from corpus/refused.tsv).
//   node harness/guest/run.mjs CATALOG STORE [--measure] [FILE...]   (from js/)
// CATALOG and STORE are what tools/roots.sh STORE OUT javascript writes.
// Each program runs with its fuel (corpus/fuel.tsv); with --measure, its fuel
// is measured on the guest first (the least with which it finishes) and
// written to corpus/fuel.tsv. Each program's response is written to
// corpus/model.tsv; a FILE run updates its own rows. Both tables are written
// as each program finishes, and answers are kept by κ in STORE, so a run
// started again after an interruption reads back what was answered. Prints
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
import { CORPUS, escape, unescape } from "../expected.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const measuring = args.includes("--measure");
const [catalogFile, storeDir, ...named] = args.filter((a) => a !== "--measure");

/** A table this harness writes: path<TAB>value per line, values escaped (harness/expected.mjs). */
const tableAt = (name) => path.join(CORPUS, name);
function readTable(name) {
  const file = tableAt(name);
  if (!fs.existsSync(file)) return new Map();
  return new Map(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => {
    const at = l.indexOf("\t");
    return [l.slice(0, at), unescape(l.slice(at + 1))];
  }));
}
function writeTable(name, rows) {
  const sorted = [...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // written beside the table and renamed over it, so an interrupted run leaves the table whole
  const partial = `${tableAt(name)}.partial`;
  fs.writeFileSync(partial, sorted.map(([p, v]) => `${p}\t${escape(String(v))}\n`).join(""));
  fs.renameSync(partial, tableAt(name));
}

const expected = readTable("expected.tsv");
const refused = readTable("refused.tsv");
const explained = readTable("differences.tsv");
const es5 = readTable("node-es5.tsv");
const fuels = readTable("fuel.tsv");
const files = named.length ? named.map((f) => path.relative(CORPUS, path.resolve(f))) : [...expected.keys()];
for (const f of files) {
  if (!expected.has(f)) throw new Error(`${f} has no expected outcome: run harness/expected.mjs`);
  if (!measuring && !fuels.has(f)) throw new Error(`${f} has no fuel: run with --measure`);
}

// The response a vector carries for a node outcome: "pass" and the core
// outcome Census::renderOutcome writes when the observer returned its text, a
// JS string (Js.Values: adt "string", its length, a Braun tree of its UTF-16
// units, index 0 at the root, odd indices left, even right); "fail" and
// `undefined <construct>` when the model refuses the program.
const { BYTE_BITS } = await import(pathToFileURL(path.join(here, "../../../app/host/octet.mjs")).href);
const UNIT_TYPE = "u" + Uint16Array.BYTES_PER_ELEMENT * BYTE_BITS;
const braun = (units) =>
  units.length === 0 ? "()"
    : `(tuple ${units[0]}${UNIT_TYPE} ${braun(units.filter((_, i) => i % 2 === 1))} ${braun(units.filter((_, i) => i > 0 && i % 2 === 0))})`;
const observedResponse = (text) => {
  const units = Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
  return `pass returned (adt string ${units.length} ${braun(units)})`;
};
const responseFor = (file) => (refused.has(file) ? `fail undefined ${refused.get(file)}` : observedResponse(expected.get(file)));

// one worker per processor, each taking the next program when it is free
const model = readTable("model.tsv");
const queue = [...files];
const workers = Array.from({ length: Math.min(os.availableParallelism(), queue.length) }, () =>
  new Promise((resolve, reject) => {
    const worker = fork(path.join(here, "worker.mjs"), [catalogFile, storeDir]);
    let running = null;
    const next = () => {
      const file = (running = queue.shift());
      if (file === undefined) return worker.disconnect();
      worker.send(measuring ? { file: path.join(CORPUS, file) } : { file: path.join(CORPUS, file), fuel: Number(fuels.get(file)) });
    };
    worker.on("message", (got) => {
      if (!got.ready) {
        const file = path.relative(CORPUS, got.file);
        fuels.set(file, got.fuel);
        model.set(file, got.response);
        console.log(`${file}\t${got.response === responseFor(file) ? "agrees" : "DIFFERS"}\t${got.fuel}\t${got.ms}`);
        // written as each program finishes, so an interrupted run keeps what it ran
        if (measuring) writeTable("fuel.tsv", fuels);
        writeTable("model.tsv", model);
      }
      next();
    });
    worker.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`a worker exited with ${code}${running ? ` running ${running}` : ""}`))));
  }));
await Promise.all(workers);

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
