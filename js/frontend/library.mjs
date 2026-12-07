// The prelude as κ objects. No unit carries the prelude: each of its
// functions is an object of its own, Js.Syntax::Body: the syntax of that one
// function with its nodes numbered from 0, under its path js/pf<i>. A unit
// that calls a prelude function stops with Outcome.effect "uor.load" [its
// path]; the host answers with that object, which is lowered on load
// (Js.Lower::lowerLibrary), so a run reaches only the prelude functions it
// calls.
//   node frontend/library.mjs   writes
//     library/pf<i>.term          the objects: each the bytes of one
//                                 self-contained Js.Syntax::Body term, which
//                                 the host stores as they are (κ of the file)
//     library/index.json          [{path, file, loads}] per object, the host's
//                                 index (app/host/library.mjs)
//     src/Js/Library.lex.tex      the same objects as LexLean builds them (long
//                                 lists cut into definitions), and pf<i>, each
//                                 lowered, for the runner and verification
//     harness/runner/JsLibrary.lean  the runner's table of pf<i> by path
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { preludeArena } from "./prelude.mjs";
import { emitScript, scriptTerm, natList, lexString, chunkedList } from "./emit-lex.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");

// the node ids a node holds, by kind (the fields emit-wire.mjs writes as nodes)
function targetNodes(t) {
  if (t.k === "member") return [t.object];
  if (t.k === "index") return [t.object, t.key];
  return [];
}
const opt = (v) => (v === null || v === undefined ? [] : [v]);
function childNodes(n) {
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
// the same node with its node ids (and function indices) renumbered
function renumber(n, node, fn) {
  const t = (x) => (x.k === "member" ? { ...x, object: node(x.object) } : x.k === "index" ? { ...x, object: node(x.object), key: node(x.key) } : x);
  const o = (v) => (v === null || v === undefined ? v : node(v));
  switch (n.k) {
    case "array": return { ...n, elements: n.elements.map(node) };
    case "object": return { ...n, props: n.props.map((p) => ({ ...p, value: node(p.value) })) };
    case "function": return { ...n, fn: fn(n.fn) };
    case "unary": return { ...n, arg: node(n.arg) };
    case "binary": case "logical": return { ...n, left: node(n.left), right: node(n.right) };
    case "conditional": return { ...n, test: node(n.test), then: node(n.then), else: node(n.else) };
    case "assign": return { ...n, target: t(n.target), value: node(n.value) };
    case "update": case "delete": return { ...n, target: t(n.target) };
    case "member": return { ...n, object: node(n.object) };
    case "index": return { ...n, object: node(n.object), key: node(n.key) };
    case "call": case "new": return { ...n, callee: node(n.callee), args: n.args.map(node) };
    case "callMember": return { ...n, object: node(n.object), key: n.key.k === "static" ? n.key : { ...n.key, node: node(n.key.node) }, args: n.args.map(node) };
    case "sequence": return { ...n, exprs: n.exprs.map(node) };
    case "expression": return { ...n, expr: node(n.expr) };
    case "block": return { ...n, body: n.body.map(node) };
    case "if": return { ...n, test: node(n.test), then: node(n.then), else: o(n.else) };
    case "while": return { ...n, test: node(n.test), body: node(n.body) };
    case "doWhile": return { ...n, body: node(n.body), test: node(n.test) };
    case "for": return { ...n, init: o(n.init), test: o(n.test), update: o(n.update), body: node(n.body) };
    case "forIn": return { ...n, target: t(n.target), object: node(n.object), body: node(n.body) };
    case "return": return { ...n, value: o(n.value) };
    case "throw": return { ...n, value: node(n.value) };
    case "try": return { ...n, body: n.body.map(node), handler: n.handler && n.handler.map(node), finalizer: n.finalizer && n.finalizer.map(node) };
    case "switch": return { ...n, discriminant: node(n.discriminant), cases: n.cases.map((c) => ({ test: o(c.test), body: c.body.map(node) })) };
    case "labeled": return { ...n, body: node(n.body) };
    default: return n;
  }
}

// the nodes of function i of the arena alone (not those of the functions it
// creates), children first, as the front end writes them
function ownNodes(arena, i) {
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

// function i of the arena alone: its nodes, itself as function 0 and the
// functions it creates as 1...; paths gives each of those its index in the
// prelude, which names its body
export function unitOf(arena, i, order = ownNodes(arena, i)) {
  const f = arena.functions[i];
  const index = new Map(order.map((id, k) => [id, k]));
  const inner = [];
  const fnIndex = (g) => {
    let k = inner.indexOf(g);
    if (k < 0) { inner.push(g); k = inner.length - 1; }
    return k + 1;
  };
  const node = (id) => index.get(id);
  const nodes = order.map((id) => renumber(arena.nodes[id], node, fnIndex));
  const self = { ...f, body: f.body.map(node), hoisted: f.hoisted.map((h) => ({ ...h, fn: fnIndex(h.fn) })) };
  // a function this one creates needs only what a closure of it takes
  const stub = (g) => ({ ...arena.functions[g], bindings: [], body: [], hoisted: [] });
  return { nodes, functions: [self, ...inner.map(stub)], program: 0, paths: [i, ...inner] };
}

const pathOf = (i) => `js/pf${i}`;
const unitsText = (units) => String.fromCharCode(...units);
const globalName = (nodes, id) => (nodes[id].k === "read" && nodes[id].ref.k === "global" ? nodes[id].ref.name : null);

// what each function's slots, the globals and the members G.k of globals are
// bound to: function indices, or null once anything else is stored there
function bindingsOf(arena, owns) {
  const { nodes, functions } = arena;
  const text = (id) => (nodes[id].k === "text" ? unitsText(nodes[id].units) : null);
  const fnOf = (id) => (nodes[id].k === "function" ? nodes[id].fn : null);
  const parent = new Array(functions.length).fill(null);
  const slots = functions.map(() => new Map());
  const globals = new Map();
  const members = new Map();
  const bind = (map, key, fn) => {
    if (map.has(key) && map.get(key) === null) return;
    if (fn === null) map.set(key, null);
    else map.set(key, [...(map.get(key) || []), fn]);
  };
  owns.forEach((ids, f) => {
    for (const h of functions[f].hoisted) { parent[h.fn] = f; bind(slots[f], h.slot, h.fn); }
    for (const id of ids) {
      const n = nodes[id];
      if (n.k === "function") parent[n.fn] = f;
      if (n.k === "assign" && n.target.k === "binding") {
        const r = n.target.ref;
        if (r.k === "local") bind(slots[f], r.slot, fnOf(n.value));
        else if (r.k === "global") bind(globals, r.name, fnOf(n.value));
      }
      if (n.k === "call" && globalName(nodes, n.callee) === "__declareFunction" && n.args.length === 2 && text(n.args[0]) !== null)
        bind(globals, text(n.args[0]), fnOf(n.args[1]));
      if (n.k === "call" && globalName(nodes, n.callee) === "__define" && n.args.length === 3 && globalName(nodes, n.args[0]) !== null && text(n.args[1]) !== null)
        bind(members, `${globalName(nodes, n.args[0])}.${text(n.args[1])}`, fnOf(n.args[2]));
    }
  });
  return { parent, slots, globals, members };
}

// the functions the nodes ids of function f call, as `callee` resolves a
// callee node, plus G.k (...) through `member`
function callsOf(nodes, ids, callee, member) {
  const out = new Set();
  for (const id of ids) {
    const n = nodes[id];
    if (n.k === "call" || n.k === "new") callee(n.callee).forEach((g) => out.add(g));
    if (n.k === "callMember" && n.key.k === "static") {
      const key = unitsText(n.key.units);
      if (key === "call" || key === "apply") callee(n.object).forEach((g) => out.add(g));
      if (globalName(nodes, n.object) !== null) member(`${globalName(nodes, n.object)}.${key}`).forEach((g) => out.add(g));
    }
  }
  return out;
}

// The prelude functions each one calls by a name or literal the syntax fixes:
// an immediately called function, a local or captured variable or a global
// only ever bound to functions (__declareFunction "name" f, or an assignment
// of function literals), f.call / f.apply of one of those, and G.k (...) of a
// global G whose k the prelude defines (__define G "k" f). A body lists
// them as its loads, so the host sends them with it: the closure a run needs
// arrives in one round, not one round per call. A call through any other
// value is still answered by uor.load when it is reached.
function staticCallees(arena, owns, { parent, slots, globals, members }) {
  const { nodes, functions } = arena;
  // a slot of function f, or of the function that made it, through captures
  const slotOf = (f, ref) => {
    while (ref.k === "capture") {
      const c = functions[f].captures[ref.index];
      if (!c || parent[f] === null) return null;
      f = parent[f];
      ref = c.from === "slot" ? { k: "local", slot: c.index } : { k: "capture", index: c.index };
    }
    return ref.k === "local" ? slots[f].get(ref.slot) || null : null;
  };
  const callee = (f) => (id) => {
    const n = nodes[id];
    if (n.k === "function") return [n.fn];
    if (n.k !== "read") return [];
    if (n.ref.k === "global") return globals.get(n.ref.name) || [];
    return slotOf(f, n.ref) || [];
  };
  return owns.map((ids, f) => {
    const out = callsOf(nodes, ids, callee(f), (key) => members.get(key) || []);
    out.delete(f);
    return [...out].sort((x, y) => x - y);
  });
}

// The prelude bodies a program unit calls by the name of a prelude global
// (G (...), G.k (...)), as paths, for the unit to name beside its script: a
// host that sends the closure of every path a request names then answers a
// run in one round.
let prelude = null;
export function unitLoads(arena) {
  if (prelude === null) {
    const p = preludeArena();
    prelude = bindingsOf(p, p.functions.map((_, i) => ownNodes(p, i)));
  }
  const { globals, members } = prelude;
  const called = callsOf(arena.nodes, arena.nodes.keys(),
    (id) => (globalName(arena.nodes, id) !== null ? globals.get(globalName(arena.nodes, id)) || [] : []),
    (key) => members.get(key) || []);
  return [...called].sort((x, y) => x - y).map(pathOf);
}

// a library object's term: Js.Syntax::Body, its path first (the host's index
// reads it there, app/host/library.mjs)
const bodyTerm = (i, script, paths, loads) =>
  `(record Js.Syntax::Body {path := ${lexString(pathOf(i))}, script := ${script}, paths := ${paths}, loads := ${loads}})`;
const listTerm = (type, items) => items.reduceRight((acc, x) => `(cons ${x} ${acc})`, `(nil ${type})`);

const DEFINITION = "definition{\n  name: ";

export function libraryModule() {
  const arena = preludeArena();
  if (arena.program !== 0) throw new Error("the prelude's top level is not its function 0");
  const defs = [], objects = [];
  const owns = arena.functions.map((_, i) => ownNodes(arena, i));
  const callees = staticCallees(arena, owns, bindingsOf(arena, owns));
  // a long list is cut into definitions, as emitScript cuts its own
  const chunked = (name, type, append, items) => chunkedList(defs, name, type, append, items);
  for (let i = 0; i < arena.functions.length; i++) {
    const unit = unitOf(arena, i, owns[i]);
    const loads = callees[i].map((g) => lexString(pathOf(g)));
    defs.push(emitScript(`pf${i}Syntax`, unit));
    const paths = chunked(`pf${i}Paths`, "Nat", "Lines", unit.paths);
    const loadList = chunked(`pf${i}Loads`, "String", "Texts", loads);
    defs.push(`definition{\n  name: pf${i}Source,\n  parameters: [],\n  result: Js.Syntax::Body,\n  body: ${bodyTerm(i, `(pf${i}Syntax)`, paths, loadList)}\n}\n`);
    defs.push(`definition{\n  name: pf${i},\n  parameters: [],\n  result: UorXCore.Syntax::Body,\n  body: (Js.Lower::lowerLibrary (pf${i}Source))\n}\n`);
    objects.push({ file: `pf${i}.term`, path: pathOf(i), loads: callees[i].map(pathOf),
                   text: bodyTerm(i, scriptTerm(unit), natList(unit.paths), listTerm("String", loads)) });
  }
  const head = "\\begin{lexlean}{Js.Library}\n\\useglossary{lexlean.std.bool@1.2.0}\n\\useglossary{lexlean.std.nat@1.2.0}\n" +
    "\\importmodule{UorXCore.Syntax}\n\\importmodule{Js.Syntax}\n\\importmodule{Js.Lower}\n\\title{Natural number addition}\n\\begin{semanticmodule}\n";
  const table = "-- Generated by frontend/library.mjs: the library objects by path, as the\n" +
    "-- host's index gives them.\nimport UorXJs.Js.Library\nimport Std.Data.HashMap\n\n" +
    "def libraryTable : Std.HashMap String UorXCore.Syntax.Body := Std.HashMap.ofList [\n" +
    arena.functions.map((_, i) => `  ("js/pf${i}", UorXJs.Js.Library.pf${i})`).join(",\n") + "]\n";
  // the axioms Lean observes for each definition (harness/runner/axioms.sh),
  // which `lexlean verify` checks as its policy
  const axiomsFile = path.join(root, "authoring/axioms.json");
  const axioms = fs.existsSync(axiomsFile) ? JSON.parse(fs.readFileSync(axiomsFile, "utf8")) : {};
  const body = defs.join("\n").split(DEFINITION).map((part, k) => {
    if (k === 0) return part;
    const name = part.slice(0, part.indexOf(","));
    const end = part.lastIndexOf("\n}\n");
    return axioms[name] ? `${part.slice(0, end)},\n  axioms: [${axioms[name].join(", ")}]${part.slice(end)}` : part;
  }).join(DEFINITION);
  return { text: head + body + "\\end{semanticmodule}\n\\end{lexlean}\n", table, objects };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { text, table, objects } = libraryModule();
  fs.writeFileSync(path.join(root, "src/Js/Library.lex.tex"), text);
  fs.writeFileSync(path.join(root, "harness/runner/JsLibrary.lean"), table);
  // the κ objects, one file each, replaced as a whole
  const dir = path.join(root, "library");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir);
  for (const o of objects) fs.writeFileSync(path.join(dir, o.file), o.text);
  // the index a host reads: each object's path, its file and the paths it loads
  const index = objects.map((o) => ({ path: o.path, file: o.file, loads: o.loads }));
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(index, null, 1) + "\n");
  console.log("wrote src/Js/Library.lex.tex and library/:", objects.length, "objects,", objects.reduce((n, o) => n + o.text.length, 0), "bytes");
}
