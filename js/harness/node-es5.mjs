// A second reference, for explaining differences: run in node the ES5 text
// the model consumes (TypeScript's ES5 emit of the prelude, then of the
// program followed by the observer). Where node on this text agrees with the model but not with
// node on the ES2022 erasure, the difference comes from TypeScript's ES5
// downlevelling, not from the model.
//   node harness/node-es5.mjs <file>...     prints path<TAB>outcome
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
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

// A regex literal is `new RegExp(source, flags)` for the model (the front
// end lowers it so); write it so here too, or node would make its own RegExp
// where the model makes the prelude's.
function regexLiterals(text) {
  const sf = ts.createSourceFile("x.js", text, ts.ScriptTarget.ES5, true, ts.ScriptKind.JS);
  const spans = [];
  (function visit(n) {
    if (n.kind === ts.SyntaxKind.RegularExpressionLiteral) spans.push(n);
    ts.forEachChild(n, visit);
  })(sf);
  let out = text;
  for (const n of spans.reverse()) {
    const lit = n.text, slash = lit.lastIndexOf("/");
    const repl = `(new RegExp(${JSON.stringify(lit.slice(1, slash))}, ${JSON.stringify(lit.slice(slash + 1))}))`;
    out = out.slice(0, n.getStart(sf)) + repl + out.slice(n.end);
  }
  return out;
}

export function runES5(file) {
  const es5 = regexLiterals(toES5(preludeText(), "prelude.js", { program: false }).text + "\n" + toES5(programText(fs.readFileSync(file, "utf8")), file.replace(/.*\//, "")).text);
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
