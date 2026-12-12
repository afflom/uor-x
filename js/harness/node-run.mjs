// The reference side of the differential: run a corpus program in node.
// TypeScript is reduced to JavaScript by type erasure only (tsc, target
// ES2022, no downlevelling), which is TypeScript's own run-time meaning.
// The program runs in strict mode in a fresh context, followed by the
// observer (prelude/lib/observe.js, which the model's prelude holds, then
// prelude/observe.js), and its outcome is the observer's string.
process.env.TZ = "UTC"; // the model's local time zone is UTC
import ts from "typescript";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// the observer's functions, part of the model's prelude, and its call each program carries
const OBSERVER_FUNCTIONS = fs.readFileSync(path.join(here, "../prelude/lib/observe.js"), "utf8");
export const OBSERVER = fs.readFileSync(path.join(here, "../prelude/observe.js"), "utf8");

export function eraseTypes(source, fileName) {
  return ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None,
      experimentalDecorators: true, removeComments: true, useDefineForClassFields: true,
    },
  }).outputText;
}

// node's stand-in for the runtime's native __numberBits (a binary64's bit pattern, as decimal text)
export const NUMBER_BITS = `function __numberBits(x) {
  var f = new Float64Array(1); f[0] = x; return new BigUint64Array(f.buffer)[0].toString();
}\n`;

// the extensions of TypeScript sources, whose types are erased before a run
const TYPED = [".ts", ".tsx"];

/** The script a corpus program runs as: strict, the program, then the observer, whose completion is `__result`. */
export const observedScript = (program) => '"use strict";\n' + program + "\n" + NUMBER_BITS + OBSERVER_FUNCTIONS + OBSERVER + "\n__result;\n";

export function runInNode(source, fileName) {
  const js = TYPED.includes(path.extname(fileName)) ? eraseTypes(source, fileName) : source;
  const code = observedScript(js);
  try {
    // microtasks run when the script ends (afterEvaluate), as a host's would;
    // a promise result has settled by the time __result is read
    const ctx = {};
    vm.runInNewContext(code, ctx, { filename: fileName, microtaskMode: "afterEvaluate" });
    return ctx.__result;
  } catch (e) {
    return "harness-error " + String(e && e.message);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const f of process.argv.slice(2)) {
    console.log(path.basename(f) + "\t" + runInNode(fs.readFileSync(f, "utf8"), path.basename(f)));
  }
}
