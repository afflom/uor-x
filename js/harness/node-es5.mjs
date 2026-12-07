// A second reference, for explaining differences: run in node the ES5 text
// the model consumes (TypeScript's ES5 emit of the prelude, then of the
// program followed by the observer). Where node on this text agrees with the model but not with
// node on the ES2022 erasure, the difference comes from TypeScript's ES5
// downlevelling, not from the model.
//   node harness/node-es5.mjs <file>...     prints path<TAB>outcome
import fs from "node:fs";
import vm from "node:vm";
import { toES5 } from "../frontend/front.mjs";
import { programText } from "../frontend/wire.mjs";
import { preludeText } from "../frontend/prelude.mjs";
import { escape } from "./expected.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// node stand-ins for the runtime's native helpers that the prelude uses
const SHIM = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../prelude/tests/shim.js"), "utf8");

const NUMBER_BITS = `function __numberBits(x) {
  var f = new Float64Array(1); f[0] = x; return new BigUint64Array(f.buffer)[0].toString();
}\n`;

export function runES5(file) {
  const es5 = toES5(preludeText(), "prelude.js", { program: false }).text + "\n" + toES5(programText(fs.readFileSync(file, "utf8")), path.basename(file)).text;
  try {
    const ctx = {};
    vm.runInNewContext('"use strict";\n' + NUMBER_BITS + SHIM + es5 + "\n__result;\n", ctx, { microtaskMode: "afterEvaluate" });
    return ctx.__result;
  } catch (e) {
    return "harness-error " + String(e && e.message);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const f of process.argv.slice(2)) console.log(f + "\t" + escape(String(runES5(f))));
}
