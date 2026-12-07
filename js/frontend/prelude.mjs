// The prelude: the part of the JS runtime written in JavaScript. It is
// prelude/runtime.js followed by the libraries listed in prelude/lib/ORDER.
// No unit carries it: frontend/library.mjs makes each of its functions a
// library object of Js.Library.
//   node frontend/prelude.mjs OUT.wire       writes its wire form
//   node frontend/prelude.mjs --strings FILE NAME   prints the strings of FILE's array NAME as JSON
import fs from "node:fs";
import ts from "typescript";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { frontEnd } from "./front.mjs";
import { emitWire } from "./emit-wire.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");

export function preludeFiles() {
  const order = path.join(root, "prelude/lib/ORDER");
  const libs = fs.existsSync(order)
    ? fs.readFileSync(order, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    : [];
  return [path.join(root, "prelude/runtime.js"), ...libs.map((l) => path.join(root, "prelude/lib", l))];
}

export function preludeText() {
  return preludeFiles().map((f) => fs.readFileSync(f, "utf8")).join("\n");
}

export function preludeArena() {
  const arena = frontEnd(preludeText(), "prelude.js", { program: false });
  if (arena.errors.length) throw new Error("prelude: " + arena.errors.join("; "));
  // the prelude may refuse a construct on purpose (__unsupported "what"), never by accident
  const refused = arena.nodes.filter((n) => n.k === "unsupported" && !n.declared);
  if (refused.length) throw new Error("prelude uses unsupported constructs: " + refused.map((n) => n.what + "@" + n.line).join(", "));
  return arena;
}

// An enumeration the prelude declares and the runtime shares: the string
// elements of the array a prelude file names, read with TypeScript's parser.
// prelude/lib/symbol.js's `wellKnown` lists the well-known symbols in the
// order it creates them; prelude/lib/object.js's `__object_LEVELS` lists the
// integrity levels, a level's code its place.
export function preludeStrings(file, name) {
  const at = path.join(root, file);
  const sf = ts.createSourceFile(at, fs.readFileSync(at, "utf8"), ts.ScriptTarget.ES5, true, ts.ScriptKind.JS);
  let names = null;
  (function visit(n) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name &&
        n.initializer && ts.isArrayLiteralExpression(n.initializer))
      names = n.initializer.elements.map((e) => {
        if (!ts.isStringLiteral(e)) throw new Error(`${file}: ${name} holds a non-string`);
        return e.text;
      });
    ts.forEachChild(n, visit);
  })(sf);
  if (names === null) throw new Error(`${file} declares no array ${name}`);
  return names;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === "--strings") console.log(JSON.stringify(preludeStrings(process.argv[3], process.argv[4])));
  else {
    fs.writeFileSync(process.argv[2], emitWire(preludeArena()) + "\n");
    console.log("wrote", process.argv[2]);
  }
}
