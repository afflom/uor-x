// The corpus as the JS lowering's tests take it (build.rs runs this): each program of js/corpus as the script node
// runs it (harness/node-run.mjs observedScript: strict, the program, the observer), given to the C6 intake
// (frontend/intake.mjs) as a script, with node's outcome of the same program.
//
//   node lower/corpus.mjs OUT_DIR [NAME...]      (from js/; NAMEs as corpus/expected.tsv names programs)
//
// Writes OUT_DIR/<n>.intake.json (the intake), OUT_DIR/<n>.script.js (the intake printed back as JavaScript, which
// the tests give Boa's own parser to tell a builder's difference from Boa's), OUT_DIR/<n>.expected.json (node's
// outcome as UTF-16 code units: an outcome may hold a lone surrogate, which JSON text cannot carry as a string) and
// OUT_DIR/corpus.json, the list [{ name, intake, script, expected }] in the corpus's order.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { intakeFiles, printModule } from "../frontend/intake.mjs";
import { observedScript, runInNode } from "../harness/node-run.mjs";
import { CORPUS } from "../harness/expected.mjs";

// the corpus's own sources (the tables beside them are not programs)
const SOURCE = [".js", ".ts"];

/** Every program of the corpus, as `<dir>/<file>`, in the order corpus/expected.tsv lists them. */
export function programs() {
  const files = [];
  for (const dir of fs.readdirSync(CORPUS).sort()) {
    const at = path.join(CORPUS, dir);
    if (!fs.statSync(at).isDirectory()) continue;
    for (const file of fs.readdirSync(at).sort()) if (SOURCE.includes(path.extname(file))) files.push(`${dir}/${file}`);
  }
  return files;
}

/** The intake of corpus program `name` as the script node runs. */
export function intakeOf(name, work) {
  const file = path.join(work, path.basename(name));
  fs.writeFileSync(file, observedScript(fs.readFileSync(path.join(CORPUS, name), "utf8")));
  return intakeFiles([file], { root: work, goal: "script" });
}

const codeUnits = (s) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out, ...names] = process.argv.slice(2);
  fs.mkdirSync(out, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "uorx-js-corpus-"));
  const list = [];
  for (const [n, name] of (names.length ? names : programs()).entries()) {
    const intake = intakeOf(name, work);
    const expected = runInNode(fs.readFileSync(path.join(CORPUS, name), "utf8"), path.basename(name));
    fs.writeFileSync(path.join(out, `${n}.intake.json`), JSON.stringify(intake));
    fs.writeFileSync(path.join(out, `${n}.script.js`), printModule(intake.modules[0]));
    fs.writeFileSync(path.join(out, `${n}.expected.json`), JSON.stringify(codeUnits(String(expected))));
    list.push({ name, intake: `${n}.intake.json`, script: `${n}.script.js`, expected: `${n}.expected.json` });
  }
  fs.rmSync(work, { recursive: true });
  fs.writeFileSync(path.join(out, "corpus.json"), JSON.stringify(list));
}
