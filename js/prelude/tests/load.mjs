// Load prelude libraries into a fresh node vm context, as ES5 emit, for tests:
//   import { load } from "./load.mjs"; const g = load(["math"]); g.Math.sin(1)
// The context gets the shim, then the prelude as the model loads it
// (prelude/runtime.js, then prelude/lib/ORDER) up to the last named library,
// so each library has the ones it builds on; each goes through the same TypeScript ES5 emit the
// model uses. Node's own built-ins are saved first as g.__native (a copy of
// the context's Math, JSON, String.prototype, ... before the prelude ran).
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { toES5 } from "../../frontend/front.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

// prelude/runtime.js and the libraries of prelude/lib/ORDER up to the last of names
export function preludeUpTo(names) {
  const order = fs.readFileSync(path.join(here, "../lib/ORDER"), "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
  const missing = names.filter((n) => order.indexOf(n + ".js") < 0);
  if (missing.length) throw new Error("not in prelude/lib/ORDER: " + missing.join(", "));
  const last = Math.max(...names.map((n) => order.indexOf(n + ".js")));
  return [path.join(here, "../runtime.js"), ...order.slice(0, last + 1).map((l) => path.join(here, "../lib", l))];
}

export function load(names) {
  const ctx = vm.createContext({});
  vm.runInContext(`var __native = { Math: Object.assign({}, Math, { __proto__: null }), JSON: JSON, RegExp: RegExp,
    String: String, Number: Number, Date: Date, Map: typeof Map === "function" ? Map : undefined };
    __native.Math = {}; Object.getOwnPropertyNames(Math).forEach(function (k) { __native.Math[k] = Math[k]; });
    __native.stringProto = {}; Object.getOwnPropertyNames(String.prototype).forEach(function (k) { __native.stringProto[k] = String.prototype[k]; });
    __native.numberProto = {}; Object.getOwnPropertyNames(Number.prototype).forEach(function (k) { __native.numberProto[k] = Number.prototype[k]; });`, ctx);
  const files = [path.join(here, "shim.js"), ...preludeUpTo(names)];
  for (const f of files) {
    const js = toES5(fs.readFileSync(f, "utf8"), path.basename(f), { program: false }).text;
    vm.runInContext('"use strict";\n' + js, ctx, { filename: f });
  }
  return ctx;
}
