// The module programs as the JS lowering's tests take them (build.rs runs this): each program of js/corpus-modules
// given to the C6 intake from its entry (the file of its folder named main), with the observer's script that
// requires the entry as harness/node-modules.mjs's does, and node's outcome of the program (or the refusal
// corpus-modules/refused.tsv names).
//
//   node lower/corpus-modules.mjs OUT_DIR [PROGRAM...]      (from js/)
//
// Writes OUT_DIR/<program>.intake.json (the program's intake), OUT_DIR/<program>.entry.json (the intake of the
// observer's script, whose main is `require(<entry module's name>).main()`), OUT_DIR/<program>.expected.json
// ({ units } node's outcome as UTF-16 code units, or { refused } the construct refused.tsv names) and
// OUT_DIR/modules.json, the list [{ name, intake, entry, expected }].
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { intakeFiles } from "../frontend/intake.mjs";
import { observedScript } from "../harness/node-run.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PROGRAMS = path.join(here, "../corpus-modules");
const NODE_MODULES = path.join(here, "../harness/node-modules.mjs");
// a program's entry module: the file of its folder named main
const ENTRY = "main";
const TAB = "\t";

const codeUnits = (s) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));

/** Every program of corpus-modules: its folders, in order. */
export function programs() {
  return fs.readdirSync(PROGRAMS).filter((d) => fs.statSync(path.join(PROGRAMS, d)).isDirectory()).sort();
}

function entryOf(dir) {
  const found = fs.readdirSync(dir).filter((f) => path.parse(f).name === ENTRY);
  if (found.length !== 1) throw new Error(`${dir} has ${found.length} files named ${ENTRY}`);
  return path.join(dir, found[0]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out, ...names] = process.argv.slice(2);
  fs.mkdirSync(out, { recursive: true });
  const refused = new Map(fs.readFileSync(path.join(PROGRAMS, "refused.tsv"), "utf8").split("\n").filter(Boolean).map((l) => l.split(TAB)));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "uorx-js-modules-"));
  const list = [];
  for (const name of names.length ? names : programs()) {
    const dir = path.join(PROGRAMS, name);
    const entryFile = entryOf(dir);
    const program = intakeFiles([entryFile], { root: dir });
    const main = `function main() { return require(${JSON.stringify(program.modules[0].name)}).main(); }`;
    const observer = path.join(work, `${name}.js`);
    fs.writeFileSync(observer, observedScript(main));
    const entry = intakeFiles([observer], { root: work, goal: "script" });
    const expected = refused.has(name)
      ? { refused: refused.get(name) }
      // node's outcome (its warnings, on stderr, are not the program's)
      : { units: codeUnits(execFileSync(process.execPath, ["--no-experimental-strip-types", NODE_MODULES, entryFile], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })) };
    fs.writeFileSync(path.join(out, `${name}.intake.json`), JSON.stringify(program));
    fs.writeFileSync(path.join(out, `${name}.entry.json`), JSON.stringify(entry));
    fs.writeFileSync(path.join(out, `${name}.expected.json`), JSON.stringify(expected));
    list.push({ name, intake: `${name}.intake.json`, entry: `${name}.entry.json`, expected: `${name}.expected.json` });
  }
  fs.rmSync(work, { recursive: true });
  fs.writeFileSync(path.join(out, "modules.json"), JSON.stringify(list));
}
