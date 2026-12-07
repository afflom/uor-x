// A stricter variant of load.mjs for prelude tests: before the shim, the
// runtime and the libraries run, every built-in the model does NOT provide
// natively (see prelude/README.md) is deleted from the fresh context, so a
// library that leans on, say, Math.log, String.prototype.replace, RegExp or
// Number.prototype.toString(radix) fails loudly in node too.
//   import { loadRestricted } from "./restricted.mjs";
//   const g = loadRestricted(["json"]);
// Reference results should come from the outer node (its own built-ins).
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { toES5 } from "../../frontend/front.mjs";
import { preludeUpTo } from "./load.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

const RESTRICT = `(function () {
  var g = globalThis;
  var gopn = Object.getOwnPropertyNames, gops = Object.getOwnPropertySymbols, hasInst = Symbol.hasInstance;
  function keep(o, names) {
    var ks = gopn(o), ss = gops(o), i;
    for (i = 0; i < ks.length; i++)
      if (names.indexOf(ks[i]) < 0) { try { delete o[ks[i]]; } catch (e) {} }
    for (i = 0; i < ss.length; i++)
      if (ss[i] !== hasInst) { try { delete o[ss[i]]; } catch (e) {} }
  }
  ["JSON", "Map", "Set", "WeakMap", "WeakSet", "WeakRef", "Date", "RegExp", "parseInt", "parseFloat", "Symbol",
   "Proxy", "Reflect", "Promise", "Intl", "BigInt", "eval", "escape", "unescape", "encodeURIComponent",
   "decodeURIComponent", "encodeURI", "decodeURI", "ArrayBuffer", "DataView", "Int8Array", "Uint8Array",
   "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Float32Array", "BigInt64Array",
   "BigUint64Array", "SharedArrayBuffer", "Atomics", "FinalizationRegistry", "AggregateError", "EvalError",
   "URIError", "Iterator", "structuredClone", "queueMicrotask", "console"].forEach(function (k) { delete g[k]; });
  var numToString = Number.prototype.toString;
  var F64 = Float64Array, U32 = Uint32Array;
  keep(Object, ["length", "name", "prototype", "keys", "create", "getPrototypeOf", "setPrototypeOf", "defineProperty", "getOwnPropertyDescriptor"]);
  keep(Object.prototype, ["constructor", "hasOwnProperty", "toString", "valueOf", "__proto__"]);
  keep(Function.prototype, ["length", "name", "constructor", "call", "apply", "toString"]);
  keep(Array, ["length", "name", "prototype", "isArray"]);
  keep(Array.prototype, ["length", "constructor", "push", "pop", "shift", "unshift", "reverse", "join", "toString", "slice", "concat", "indexOf"]);
  keep(String, ["length", "name", "prototype", "fromCharCode"]);
  keep(String.prototype, ["length", "constructor", "charCodeAt", "charAt", "indexOf", "lastIndexOf", "slice", "substring", "concat", "toUpperCase", "toLowerCase", "split", "toString", "valueOf"]);
  keep(Number, ["length", "name", "prototype"]);
  keep(Number.prototype, ["constructor", "toString", "valueOf"]);
  Object.defineProperty(Number.prototype, "toString", { value: function toString(r) {
    if (r !== undefined && r !== 10) throw new Error("restricted: Number.prototype.toString radix " + r);
    return numToString.call(this);
  }, writable: true, enumerable: false, configurable: true });
  keep(Math, ["floor", "ceil", "trunc", "abs", "sqrt", "max", "min", "pow", "PI", "E"]);

  g.__restrictedTyped = { F64: F64, U32: U32 };
  delete g.Float64Array; delete g.Uint32Array;
})();`;

export function loadRestricted(names) {
  const ctx = vm.createContext({});
  // the shim needs typed arrays; build it first, then restrict
  const shim = fs.readFileSync(path.join(here, "shim.js"), "utf8");
  vm.runInContext('"use strict";\n' + toES5(shim, "shim.js", { program: false }).text, ctx);
  vm.runInContext(RESTRICT, ctx);
  const files = preludeUpTo(names);
  for (const f of files) {
    const out = toES5(fs.readFileSync(f, "utf8"), path.basename(f), { program: false });
    if (out.errors.length) throw new Error(f + ": " + out.errors.join("; "));
    vm.runInContext('"use strict";\n' + out.text, ctx, { filename: f });
  }
  return ctx;
}

// Constructs in a library that the model's front end does not support
// (a list of "what@line"), checked as frontend/prelude.mjs checks the
// prelude; empty when the library is all in the subset.
export async function frontEndUnsupported(name) {
  const front = await import("../../frontend/front.mjs");
  const f = path.join(here, "../lib", name + ".js");
  const arena = front.frontEnd(fs.readFileSync(f, "utf8"), name + ".js", { program: false });
  return arena.errors.concat(arena.nodes.filter((n) => n.k === "unsupported").map((n) => n.what + "@" + n.line));
}
