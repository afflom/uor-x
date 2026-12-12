// The intake (frontend/intake.mjs) over every program of corpus/ and
// corpus-modules/:
// (a) it refuses nothing, beyond the refusals EXPLAINED lists;
// (b) its AST, printed back (printModule), runs in node to the same outcome
//     as the original program: a corpus program as harness/node-run.mjs runs
//     it (and as corpus/expected.tsv records it, where the model does not
//     refuse it), a program of modules as harness/node-modules.mjs runs it,
//     over a copy of the program whose every file is the printed module.
// Also checks that the intake is plain data (its JSON text reads back
// equal), and that printing loses nothing: the printed text of each module
// parses to the module's own AST.
//   node frontend/intake.test.mjs     (from js/; exits 1 on any failure)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { intakeFiles, intakePackage, printModule, readJs, TARGET_NAME } from "./intake.mjs";
import { runInNode } from "../harness/node-run.mjs";
import { CORPUS, unescape } from "../harness/expected.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const JS = path.join(here, "..");
const PROGRAMS = path.join(JS, "corpus-modules");
const NODE_MODULES = path.join(here, "../harness/node-modules.mjs");
// the corpus's own sources (the tables beside them are not programs)
const SOURCE = [".js", ".ts"];

// Refusals the intake makes on the corpora, by module and SyntaxKind, each
// with why it is right. None today.
const EXPLAINED = new Map();

const failures = [];
const fail = (what, detail) => failures.push(`${what}: ${detail}`);

function checkRefusals(intake, label) {
  for (const r of intake.refusals) {
    const key = `${r.module}\t${r.kind}`;
    if (!EXPLAINED.has(key)) fail(label, `refused ${r.kind} at ${r.module}:${r.line}:${r.column} (${r.reason})`);
  }
}

/** Every string in `value` is well formed, so that a JSON reader that wants Unicode text reads it. */
const wellFormed = (value) => (typeof value === "string" ? value.isWellFormed()
  : value !== null && typeof value === "object" ? Object.values(value).every(wellFormed) : true);

function checkPlain(intake, label) {
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(intake)), intake)) fail(label, "the intake is not plain JSON data");
  if (!wellFormed(intake)) fail(label, "the intake holds a string that is not well formed UTF-16");
}

/** `module` printed, having checked that the printed text parses back to its AST. */
function printed(module, label) {
  const text = printModule(module);
  if (!isDeepStrictEqual(readJs(text, module.file).ast, module.ast)) fail(label, `${module.name}: the printed module does not parse back to its AST`);
  return text;
}

// ------------------------------------------------- corpus programs --

const expected = new Map(fs.readFileSync(path.join(CORPUS, "expected.tsv"), "utf8").split("\n").filter(Boolean)
  .map((line) => line.split("\t")).map(([file, outcome]) => [file, unescape(outcome)]));
const refusedByModel = new Set(fs.readFileSync(path.join(CORPUS, "refused.tsv"), "utf8").split("\n").filter(Boolean).map((l) => l.split("\t")[0]));

const corpusFiles = fs.readdirSync(CORPUS).filter((d) => fs.statSync(path.join(CORPUS, d)).isDirectory()).sort()
  .flatMap((d) => fs.readdirSync(path.join(CORPUS, d)).filter((f) => SOURCE.includes(path.extname(f))).sort().map((f) => `${d}/${f}`));

let corpusAgree = 0;
for (const file of corpusFiles) {
  const full = path.join(CORPUS, file);
  const intake = intakeFiles([full], { root: CORPUS, goal: "script" });
  checkRefusals(intake, file);
  checkPlain(intake, file);
  if (intake.modules.length !== 1) { fail(file, `${intake.modules.length} modules for one script`); continue; }
  const text = printed(intake.modules[0], file);
  const original = runInNode(fs.readFileSync(full, "utf8"), path.basename(file));
  const roundTrip = runInNode(text, path.basename(file, path.extname(file)) + ".js");
  if (roundTrip !== original) { fail(file, `printed intake gives\n    ${roundTrip}\n  original gives\n    ${original}`); continue; }
  if (!refusedByModel.has(file) && expected.get(file) !== original) { fail(file, "node's outcome is not corpus/expected.tsv's"); continue; }
  corpusAgree++;
}
console.log(`corpus: ${corpusAgree}/${corpusFiles.length} round-trip to node's outcome (target ${TARGET_NAME})`);

// ------------------------------------------------- programs of modules --

const ENTRY = "main"; // a program's entry module, as harness/guest/modules.mjs names it
const runModules = (entry) => execFileSync(process.execPath, ["--no-experimental-strip-types", NODE_MODULES, entry],
  { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

const programs = fs.readdirSync(PROGRAMS).filter((d) => fs.statSync(path.join(PROGRAMS, d)).isDirectory()).sort();
let modulesAgree = 0;
for (const program of programs) {
  const dir = path.join(PROGRAMS, program);
  const intake = intakePackage(dir);
  checkRefusals(intake, program);
  checkPlain(intake, program);
  for (const m of intake.modules) for (const s of m.specifiers)
    if (s.specifier !== null && s.resolved === null) fail(program, `${m.name}: ${s.kind} ${s.specifier} resolves to nothing`);
  // a copy of js/ holding the printed modules where their sources are, with
  // the package.json of every package they come from
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "intake-"));
  try {
    for (const m of intake.modules) {
      const source = path.resolve(intake.root, m.file);
      const target = path.join(copy, path.relative(JS, source));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, printed(m, program));
      const manifest = path.join(path.dirname(source), "package.json");
      if (fs.existsSync(manifest)) fs.copyFileSync(manifest, path.join(path.dirname(target), "package.json"));
    }
    const entry = fs.readdirSync(dir).find((f) => path.parse(f).name === ENTRY);
    const original = runModules(path.join(dir, entry));
    const roundTrip = runModules(path.join(copy, path.relative(JS, dir), entry));
    if (roundTrip !== original) fail(program, `printed intake gives\n    ${roundTrip}\n  original gives\n    ${original}`);
    else modulesAgree++;
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}
console.log(`corpus-modules: ${modulesAgree}/${programs.length} round-trip to node's outcome`);

// ------------------------------------- refusals, dynamic naming, exports --

// A package of constructs beyond ES2025, imports and requires of
// non-literals, and a dependency whose `exports` map answers the import and
// require conditions with different files.
const FIXTURE = {
  "main.ts": [
    "import p from \"dual\";",
    "const q = require(\"dual\");",
    "export * as ns from \"./b\";",
    "export class C { accessor x = 1; }",
    "export function scoped() { using r = null; return r; }",
    "export const byName = (s: string) => import(s);",
    "export const required = (s: string) => require(s);",
    "export const later = () => import(\"./b\");",
    "export const both = [p, q];",
  ].join("\n"),
  "b.js": "export const v = 1;\n",
  "node_modules/dual/package.json": JSON.stringify({ name: "dual", version: "1.0.0", exports: { ".": { import: "./esm.js", require: "./cjs.js" } } }),
  "node_modules/dual/esm.js": "export default 1;\n",
  "node_modules/dual/cjs.js": "module.exports = 2;\n",
};
const EXPECTED_REFUSALS = ["AccessorKeyword", "VariableDeclarationList"];
const EXPECTED_SPECIFIERS = [
  ["import", "dual", "dual@1.0.0/esm.js"],
  ["require", "dual", "dual@1.0.0/cjs.js"],
  ["export", "./b", "b.js"],
  ["import()", null, null],
  ["require", null, null],
  ["import()", "./b", "b.js"],
];
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "intake-"));
try {
  for (const [file, text] of Object.entries(FIXTURE)) {
    fs.mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true });
    fs.writeFileSync(path.join(fixture, file), text);
  }
  const intake = intakePackage(fixture);
  checkPlain(intake, "fixture");
  const refused = intake.refusals.map((r) => r.kind).sort();
  if (!isDeepStrictEqual(refused, EXPECTED_REFUSALS)) fail("fixture", `refuses ${refused.join(", ")}, not ${EXPECTED_REFUSALS.join(", ")}`);
  const main = intake.modules.find((m) => m.name === "main.ts");
  const specifiers = main.specifiers.map((s) => [s.kind, s.specifier, s.resolved?.name ?? null]);
  if (!isDeepStrictEqual(specifiers, EXPECTED_SPECIFIERS)) fail("fixture", `specifiers ${JSON.stringify(specifiers)}`);
  const names = intake.modules.map((m) => m.name).sort();
  const reached = ["b.js", "dual@1.0.0/cjs.js", "dual@1.0.0/esm.js", "main.ts"];
  if (!isDeepStrictEqual(names, reached)) fail("fixture", `modules ${names.join(", ")}`);
  for (const m of intake.modules) printed(m, "fixture");
  console.log(`fixture: refusals ${refused.join(", ")}; ${specifiers.length} specifiers, ${names.length} modules`);
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}

for (const f of failures) console.log("FAIL " + f);
process.exitCode = failures.length ? 1 : 0;
