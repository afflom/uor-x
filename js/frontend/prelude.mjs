// The prelude: the part of the JS runtime written in JavaScript. It is
// prelude/runtime.js followed by the libraries listed in prelude/lib/ORDER.
// No unit carries it: frontend/library.mjs makes each of its functions a
// library object of Js.Library.
//   node frontend/prelude.mjs --strings FILE NAME   prints the strings of FILE's array NAME as JSON
import fs from "node:fs";
import ts from "typescript";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DECLARE_INTERNAL, frontEnd, PROGRAM_NAME } from "./front.mjs";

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

// The prefix of the prelude's internal names. A top-level function the
// prelude declares under such a name is one of the realm's internals, not an
// ECMAScript global (node has none of them): __declareInternal binds it
// non-writable, non-enumerable and non-configurable, so no program can bind
// it again, and a call of it by name enters its body by path (Js.Lower's
// internalFunction, from preludeGlobals' `internal`).
export const INTERNAL_PREFIX = "__";

// the path of the prelude's function i, the κ object frontend/library.mjs
// makes of it
export const preludePath = (i) => `js/pf${i}`;

export function preludeArena() {
  const arena = frontEnd(preludeText(), "prelude.js", { program: false, internal: INTERNAL_PREFIX });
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

// the node ids a node holds, by kind (the fields emit-lex.mjs writes as nodes)
function targetNodes(t) {
  if (t.k === "member") return [t.object];
  if (t.k === "index") return [t.object, t.key];
  return [];
}
const opt = (v) => (v === null || v === undefined ? [] : [v]);
export function childNodes(n) {
  switch (n.k) {
    case "array": return n.elements;
    case "object": return n.props.map((p) => p.value);
    case "unary": return [n.arg];
    case "binary": case "logical": return [n.left, n.right];
    case "conditional": return [n.test, n.then, n.else];
    case "assign": return [...targetNodes(n.target), n.value];
    case "update": case "delete": return targetNodes(n.target);
    case "member": return [n.object];
    case "index": return [n.object, n.key];
    case "call": case "new": return [n.callee, ...n.args];
    case "callMember": return [n.object, ...(n.key.k === "static" ? [] : [n.key.node]), ...n.args];
    case "sequence": return n.exprs;
    case "expression": return [n.expr];
    case "block": return n.body;
    case "if": return [n.test, n.then, ...opt(n.else)];
    case "while": return [n.test, n.body];
    case "doWhile": return [n.body, n.test];
    case "for": return [...opt(n.init), ...opt(n.test), ...opt(n.update), n.body];
    case "forIn": return [...targetNodes(n.target), n.object, n.body];
    case "return": return opt(n.value);
    case "throw": return [n.value];
    case "try": return [...n.body, ...(n.handler || []), ...(n.finalizer || [])];
    case "switch": return [n.discriminant, ...n.cases.flatMap((c) => [...opt(c.test), ...c.body])];
    case "labeled": return [n.body];
    default: return [];
  }
}
// the nodes of function i of the arena alone (not those of the functions it
// creates), children first, as the front end writes them
export function ownNodes(arena, i) {
  const order = [];
  const seen = new Set();
  const visit = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    childNodes(arena.nodes[id]).forEach(visit);
    order.push(id);
  };
  arena.functions[i].body.forEach(visit);
  return order;
}

// The globals the prelude makes and names, for Js.Lower's stable calls
// (Js.Runtime's realmGlobal, authoring/gen_runtime.py): `declared`, those its
// top level declares and those it defines on the global object
// (__define(globalThis, "name", f)), own data properties of the global object
// once it has run; `written`, those it assigns by name; `named`, those it
// reads or assigns by name that it does not declare, but those it reads only
// where a typeof has found them (the realm answers a typeof without running a
// getter, see Js.Runtime's js.typeofGlobal); `internal`, its internal
// functions (INTERNAL_PREFIX), each with its body's path, its parameters'
// slots and whether it reads `arguments`.
// Stable calls rest on these facts of the prelude's structure, checked here
// (a prelude that breaks one is refused, and the generators with it):
// 1. it is a script, all of whose code is its own: its top level is a
//    script's (not a CommonJS module's wrapper, whose declarations, and
//    `this`, are no global's), and no function of it names another's body
//    (a stub, such as a required module's wrapper: code the checks never see);
// 2. it reads a global it neither declares nor names (`named`) only guarded:
//    in the branch a test `typeof G === "kind"` (or ==, a kind other than
//    "undefined") leads to, in the same function;
// 3. it never holds the global object but to define a global at start-up:
//    globalThis is read only as the first argument of __define, in the body of
//    a function its top level calls in place (an IIFE), and its top level
//    reads `this` only to read a property of it or to test it (`this &&
//    this.k`, TypeScript's helper prologue), never keeping it;
// 4. each internal function is declared once, takes no captures, and is
//    neither written by name nor defined on the global object.
const UNDEFINED_KIND = "undefined";
const GLOBAL_OBJECT = "globalThis";
const DEFINE = "__define";

export function preludeGlobals() {
  const arena = preludeArena();
  const { nodes, functions, program } = arena;
  const nameOf = (id) => (nodes[id].k === "read" && nodes[id].ref.k === "global" ? nodes[id].ref.name : null);
  const textOf = (id) => (nodes[id].k === "text" ? String.fromCharCode(...nodes[id].units) : null);
  const declared = new Set(functions[program].bindings.map((b) => b.name).filter((n) => !n.startsWith("%")));
  // `defined`: the globals it defines on the global object
  const written = new Set(), named = new Set(), defined = new Set();
  const writes = (t) => (t.k === "binding" && t.ref.k === "global" ? t.ref.name : null);
  // each node's function and parent (within that function)
  const owner = new Map(), parent = new Map();
  functions.forEach((_, f) => {
    for (const id of ownNodes(arena, f)) {
      owner.set(id, f);
      for (const c of childNodes(nodes[id])) parent.set(c, id);
    }
  });
  const refuse = (why, id) => { throw new Error(`prelude: ${why} (line ${nodes[id].line ?? "?"})`); };
  if (functions[program].name !== PROGRAM_NAME) throw new Error("prelude: its top level is not a script's");
  for (const f of functions) if (f.path !== null) throw new Error(`prelude: a function of it runs another's body, ${f.path}`);
  // the functions the top level calls in place
  const tested = new Set(nodes.filter((n) => n.k === "typeofGlobal").map((n) => n.name));
  const iifes = new Set();
  for (const id of ownNodes(arena, program)) {
    const n = nodes[id];
    if (n.k === "this") {
      const use = nodes[parent.get(id)];
      if (!(use && ((use.k === "member" && use.object === id) || (use.k === "logical" && use.op === "and" && use.left === id))))
        refuse("its top level keeps this, the global object", id);
    }
    if (n.k === "call" && nodes[n.callee].k === "function") iifes.add(nodes[n.callee].fn);
  }
  // whether test node `t` (of the same function) finds `name` by typeof
  const finds = (t, name) => {
    const n = nodes[t];
    if (n.k === "binary" && (n.op === "strictEq" || n.op === "looseEq")) {
      const sides = [[n.left, n.right], [n.right, n.left]];
      if (sides.some(([x, y]) => nodes[x].k === "typeofGlobal" && nodes[x].name === name && textOf(y) !== null && textOf(y) !== UNDEFINED_KIND)) return true;
    }
    return n.k === "logical" && n.op === "and" && (finds(n.left, name) || finds(n.right, name));
  };
  // whether read `id` of `name` stands where a test finds it
  const guarded = (id, name) => {
    for (let at = id, up = parent.get(id); up !== undefined; at = up, up = parent.get(up)) {
      const n = nodes[up];
      if ((n.k === "conditional" || n.k === "if") && n.then === at && finds(n.test, name)) return true;
      if (n.k === "logical" && n.op === "and" && n.right === at && finds(n.left, name)) return true;
    }
    return false;
  };
  for (const [id, n] of nodes.entries()) {
    if (n.k === "call" && nameOf(n.callee) === DEFINE && n.args.length === 3 && nameOf(n.args[0]) === GLOBAL_OBJECT && textOf(n.args[1]) !== null) {
      declared.add(textOf(n.args[1]));
      defined.add(textOf(n.args[1]));
    }
    const read = nameOf(id);
    if (read === GLOBAL_OBJECT) {
      const call = nodes[parent.get(id)];
      if (!(call && call.k === "call" && nameOf(call.callee) === DEFINE && call.args[0] === id && iifes.has(owner.get(id))))
        refuse(`it reads ${GLOBAL_OBJECT} other than as ${DEFINE}'s first argument in a start-up function`, id);
    }
    const write = n.k === "assign" || n.k === "update" || n.k === "forIn" ? writes(n.target) : null;
    if (write !== null) { written.add(write); named.add(write); }
    if (read !== null && !guarded(id, read)) {
      if (tested.has(read) && !declared.has(read)) refuse(`it reads ${read}, a global it tests with typeof, where no typeof has found it`, id);
      named.add(read);
    }
  }
  // the internal functions, from the prologue's __declareInternal calls
  const internal = new Map();
  for (const id of ownNodes(arena, program)) {
    const n = nodes[id];
    if (!(n.k === "call" && nameOf(n.callee) === DECLARE_INTERNAL)) continue;
    const name = textOf(n.args[0]), fn = nodes[n.args[1]].fn;
    if (internal.has(name)) refuse(`it declares its internal function ${name} more than once`, id);
    if (functions[fn].captures.length || functions[fn].selfSlot !== null) refuse(`its internal function ${name} takes captures`, id);
    internal.set(name, { name, path: preludePath(fn), params: functions[fn].params, arguments: functions[fn].argumentsSlot !== null });
  }
  for (const name of internal.keys())
    if (written.has(name) || defined.has(name)) throw new Error(`prelude: it binds its internal function ${name} again`);
  const sorted = (set) => [...set].sort();
  return { declared: sorted(declared), written: sorted(written), named: sorted([...named].filter((n) => !declared.has(n))),
    internal: sorted(internal.keys()).map((name) => internal.get(name)) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === "--globals") console.log(JSON.stringify(preludeGlobals()));
  else if (process.argv[2] === "--strings") console.log(JSON.stringify(preludeStrings(process.argv[3], process.argv[4])));
  else throw new Error("usage: node frontend/prelude.mjs --strings FILE NAME | --globals");
}
