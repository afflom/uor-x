// The reference side of the module examples: run a program of modules in
// node. Every file node loads, .ts and .js alike, is TypeScript's CommonJS
// emit of it with types erased and no downlevelling (target ES2022), which is
// TypeScript's own run-time meaning of a program of modules, loaded by node's
// own module system (its resolution, require cache and cycles). The entry
// module's main() is observed as a corpus program's is (node-run.mjs: the
// observer, prelude/lib/observe.js and prelude/observe.js), and the observer's
// string is printed.
//   node --no-experimental-strip-types harness/node-modules.mjs ENTRY
// (node's own type stripping is off, so a .ts file is TypeScript's emit too)
process.env.TZ = "UTC"; // the model's local time zone is UTC
import Module, { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { NUMBER_BITS, OBSERVER } from "./node-run.mjs";

const OBSERVER_FUNCTIONS = fs.readFileSync(new URL("../prelude/lib/observe.js", import.meta.url), "utf8");
// the extensions node loads as TypeScript's CommonJS emit
const EMITTED = [".ts", ".js"];

const emit = (source, fileName) => ts.transpileModule(source, {
  fileName,
  compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, allowJs: true,
    experimentalDecorators: true, removeComments: true, useDefineForClassFields: true,
  },
}).outputText;
for (const extension of EMITTED)
  Module._extensions[extension] = (module, file) => module._compile(emit(fs.readFileSync(file, "utf8"), file), file);

const entry = path.resolve(process.argv[2]);
// the observer's main() requires the entry module, as the model's entry script does
globalThis.require = createRequire(entry);
const main = `function main() { return require(${JSON.stringify(entry)}).main(); }\n`;
try {
  vm.runInThisContext('"use strict";\n' + NUMBER_BITS + OBSERVER_FUNCTIONS + main + OBSERVER, { filename: "entry.js" });
} catch (e) {
  globalThis.__result = "harness-error " + String(e && e.message);
}
// a promise result settles before the process exits
process.on("exit", () => process.stdout.write(String(globalThis.__result)));
