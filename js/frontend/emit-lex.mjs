// The JS syntax arena (front.mjs) as a LexLean term of `Js.Syntax::Script`:
// a data term in LexLean's linked IR (scriptValue, which a unit packs:
// app/host/packed.mjs), and its spelling (scriptTerm, app/host/term.mjs).
import { build as b, term } from "../../app/host/term.mjs";

export const MODULE = "Js.Syntax";

const ctor = (name, ...args) => b.ctor(MODULE, name, args);
const named = (name) => b.type(MODULE, name);
const list = (element, items) => b.list(element, items);
// a node's numbers (node ids, slots, code units) are natural numbers
const nat = (x) => b.nat(x);
const nats = (xs) => list(b.natType, xs.map(nat));
const NATS = b.listType(b.natType);
const some = (type, v) => b.ctor(undefined, "Option.some", [v], [type]);
const none = (type) => b.ctor(undefined, "Option.none", [], [type]);
const opt = (type, v, f = nat) => (v === null || v === undefined ? none(type) : some(type, f(v)));
const bool = (v) => b.bool(v);

// UTF-16 units as a string, or null when a surrogate is unpaired
// ignoreBOM: a text that begins with U+FEFF keeps it (by default the decoder drops it)
const UTF16 = new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true });
function unitsText(units) {
  try {
    return UTF16.decode(Uint16Array.from(units));
  } catch {
    return null;
  }
}

function ref(r) {
  if (r.k === "local") return ctor("Ref.local", nat(r.slot));
  if (r.k === "capture") return ctor("Ref.capture", nat(r.index));
  return ctor("Ref.global", b.string(r.name));
}
function target(t) {
  switch (t.k) {
    case "binding": return ctor("Target.binding", ref(t.ref));
    case "member": return ctor("Target.member", nat(t.object), nats(t.key));
    case "index": return ctor("Target.index", nat(t.object), nat(t.key));
    default: return ctor("Target.unsupported", b.string(t.what));
  }
}
const UN = { neg: "neg", plus: "plus", not: "logicalNot", bitNot: "bitNot", typeOf: "typeOf", void: "void" };
const LOG = { and: "conjunction", or: "disjunction", coalesce: "coalesce" };
const binop = (op) => ctor(`BinaryOp.${op}`);

function node(n) {
  switch (n.k) {
    case "number": return ctor("Node.numberLit", nat(n.bits));
    case "text": {
      // well-formed UTF-16 is written as its text, other units one by one
      const text = unitsText(n.units);
      return text === null ? ctor("Node.textLit", nats(n.units)) : ctor("Node.stringLit", b.string(text));
    }
    case "boolean": return ctor("Node.boolLit", bool(n.value));
    case "null": return ctor("Node.nullLit");
    case "this": return ctor("Node.thisLit");
    case "read": return ctor("Node.read", ref(n.ref));
    case "typeofGlobal": return ctor("Node.typeofGlobal", b.string(n.name));
    case "array": return ctor("Node.arrayLit", nats(n.elements));
    case "object":
      return ctor("Node.objectLit", list(named("Property"), n.props.map((p) => b.record(MODULE, "Property", { key: nats(p.key), value: nat(p.value) }))));
    case "function": return ctor("Node.functionLit", nat(n.fn));
    case "unary": return ctor("Node.unary", ctor(`UnaryOp.${UN[n.op]}`), nat(n.arg));
    case "binary": return ctor("Node.binary", binop(n.op), nat(n.left), nat(n.right));
    case "logical": return ctor("Node.logical", ctor(`LogicalOp.${LOG[n.op]}`), nat(n.left), nat(n.right));
    case "conditional": return ctor("Node.conditional", nat(n.test), nat(n.then), nat(n.else));
    case "assign": return ctor("Node.assign", opt(named("BinaryOp"), n.op, binop), target(n.target), nat(n.value));
    case "update": return ctor("Node.update", ctor(`UpdateOp.${n.op}`), bool(n.prefix), target(n.target));
    case "delete": return ctor("Node.deleteProp", target(n.target));
    case "member": return ctor("Node.member", nat(n.object), nats(n.key));
    case "index": return ctor("Node.index", nat(n.object), nat(n.key));
    case "call": return ctor("Node.call", nat(n.callee), nats(n.args));
    case "callMember": {
      const key = n.key.k === "static" ? ctor("Key.static", nats(n.key.units)) : ctor("Key.computed", nat(n.key.node));
      return ctor("Node.callMember", nat(n.object), key, nats(n.args));
    }
    case "new": return ctor("Node.construct", nat(n.callee), nats(n.args));
    case "sequence": return ctor("Node.sequence", nats(n.exprs));
    case "expression": return ctor("Node.exprStmt", nat(n.expr));
    case "block": return ctor("Node.blockStmt", nats(n.body));
    case "empty": return ctor("Node.emptyStmt");
    case "if": return ctor("Node.ifStmt", nat(n.test), nat(n.then), opt(b.natType, n.else));
    case "while": return ctor("Node.whileStmt", nat(n.test), nat(n.body));
    case "doWhile": return ctor("Node.doWhileStmt", nat(n.body), nat(n.test));
    case "for": return ctor("Node.forStmt", opt(b.natType, n.init), opt(b.natType, n.test), opt(b.natType, n.update), nat(n.body));
    case "forIn": return ctor("Node.forInStmt", target(n.target), nat(n.object), nat(n.body));
    case "return": return ctor("Node.returnStmt", opt(b.natType, n.value));
    case "break": return ctor("Node.breakStmt", opt(b.stringType, n.label, b.string));
    case "continue": return ctor("Node.continueStmt", opt(b.stringType, n.label, b.string));
    case "throw": return ctor("Node.throwStmt", nat(n.value));
    case "try":
      return ctor("Node.tryStmt", nats(n.body), opt(b.natType, n.param), opt(NATS, n.handler, nats), opt(NATS, n.finalizer, nats));
    case "switch":
      return ctor("Node.switchStmt", nat(n.discriminant),
        list(named("Case"), n.cases.map((c) => b.record(MODULE, "Case", { test: opt(b.natType, c.test), body: nats(c.body) }))));
    case "labeled": return ctor("Node.labeledStmt", b.string(n.label), nat(n.body));
    case "unsupported": return ctor("Node.unsupported", b.string(n.what));
    default: throw new Error("unknown node " + n.k);
  }
}

function fn(f) {
  return b.record(MODULE, "Function", {
    name: b.string(f.name),
    params: nats(f.params),
    bindings: list(named("Binding"), f.bindings.map((x) => b.record(MODULE, "Binding", { name: b.string(x.name), captured: bool(x.captured) }))),
    captures: list(named("Capture"), f.captures.map((c) => ctor(c.from === "slot" ? "Capture.fromSlot" : "Capture.fromCapture", nat(c.index)))),
    selfSlot: opt(b.natType, f.selfSlot),
    argumentsSlot: opt(b.natType, f.argumentsSlot),
    hoisted: list(named("Hoisted"), f.hoisted.map((h) => b.record(MODULE, "Hoisted", { slot: nat(h.slot), function: nat(h.fn) }))),
    body: nats(f.body),
    line: nat(f.line),
    refused: opt(b.stringType, f.unsupported, b.string),
    // the path of the body the function's closures run, for a stub that
    // names another's body (a library object's, another module's)
    path: opt(b.stringType, f.path, b.string),
  });
}

// A definition with no parameters; axioms, when given, are its policy, the
// last member as tools/axioms.mjs reads and writes it
export const definition = (name, result, body, axioms = null) =>
  `definition{\n  name: ${name},\n  parameters: [],\n  result: ${result},\n  body: ${body}${axioms ? `,\n  axioms: [${axioms.join(", ")}]` : ""}\n}\n`;

// Definitions for one script: `<name>`, the script term, and with loads
// (paths) `<name>Loads`, the library bodies the script calls, which a host
// sends with the request's first round
export function emitScript(name, arena, loads = null) {
  const defs = [];
  if (loads !== null) defs.push(definition(`${name}Loads`, "(List String)", term(list(b.stringType, loads.map(b.string)))));
  defs.push(definition(name, `${MODULE}::Script`, scriptTerm(arena)));
  return defs.join("\n");
}

// The script as one data term (resultSlot is none: the program returns its
// result itself, see front.mjs)
export function scriptValue(arena) {
  return b.record(MODULE, "Script", {
    nodes: list(named("Node"), arena.nodes.map(node)),
    lines: nats(arena.nodes.map((n) => n.line || 0)),
    functions: list(named("Function"), arena.functions.map(fn)),
    entry: nat(arena.program),
    resultSlot: none(b.natType),
  });
}

// ... and its spelling
export const scriptTerm = (arena) => term(scriptValue(arena));

// A library object, Js.Syntax::Body: the function 0 of `unit` (library.mjs
// unitOf) under `path` (first: the host's index reads it there,
// app/host/library.mjs), with the paths it `loads`
export const bodyValue = (path, unit, loads) =>
  b.record(MODULE, "Body", { path: b.string(path), script: scriptValue(unit), loads: list(b.stringType, loads.map(b.string)) });
// ... and its spelling
export const bodyTerm = (path, unit, loads) => term(bodyValue(path, unit, loads));
