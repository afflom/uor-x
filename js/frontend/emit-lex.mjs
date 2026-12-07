// The JS syntax arena (front.mjs) written as a LexLean term of
// `JsSyntax::Script`. Lists longer than CHUNK are cut into definitions of
// at most CHUNK items, joined by a balanced tree of appends, so that no term
// nests deeper than about CHUNK + log2(n) whatever the program's size
// (LexLean reads a module to a fixed nesting depth).

export const MODULE = "Js.Syntax";
export const CHUNK = 48;

const q = (name) => `${MODULE}::${name}`;
const ctor = (name, ...args) => (args.length ? `(ctor ${q(name)} ${args.join(" ")})` : `(ctor ${q(name)})`);

// A LexLean string literal: TeX's comment sign, the C0 and C1 controls and
// the Unicode line and paragraph separators (which LexLean refuses) as \uXXXX
export function lexString(text) {
  let out = '"';
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "%" || c < 0x20 || (c >= 0x7f && c < 0xa0) || c === 0x2028 || c === 0x2029) out += "\\u" + c.toString(16).padStart(4, "0");
    else out += ch;
  }
  return out + '"';
}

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

function list(type, items) {
  let out = `(nil ${type})`;
  for (let i = items.length - 1; i >= 0; i--) out = `(cons ${items[i]} ${out})`;
  return out;
}
// a long list of naturals (string literal codes, a function's statements)
// is hoisted into chunk definitions joined by appends, like the arena lists
let hoistNats = null, hoistList = null;
const nats = (xs) => (xs.length > CHUNK && hoistNats ? hoistNats(xs.map(String)) : list("Nat", xs.map(String)));
// any other long list: kind names the append definition in Js.Syntax
const longList = (kind, type, items) => (items.length > CHUNK && hoistList ? hoistList(kind, type, items) : list(type, items));
const some = (type, v) => `(ctor Option.some [${type}] ${v})`;
const none = (type) => `(ctor Option.none [${type}])`;
const opt = (type, v, f = String) => (v === null || v === undefined ? none(type) : some(type, f(v)));

function ref(r) {
  if (r.k === "local") return ctor("Ref.local", r.slot);
  if (r.k === "capture") return ctor("Ref.capture", r.index);
  return ctor("Ref.global", lexString(r.name));
}
function target(t) {
  switch (t.k) {
    case "binding": return ctor("Target.binding", ref(t.ref));
    case "member": return ctor("Target.member", t.object, nats(t.key));
    case "index": return ctor("Target.index", t.object, t.key);
    default: return ctor("Target.unsupported", lexString(t.what));
  }
}
const UN = { neg: "neg", plus: "plus", not: "logicalNot", bitNot: "bitNot", typeOf: "typeOf", void: "void" };
const LOG = { and: "conjunction", or: "disjunction", coalesce: "coalesce" };
const binop = (op) => ctor(`BinaryOp.${op}`);

function node(n) {
  switch (n.k) {
    case "number": return ctor("Node.numberLit", n.bits);
    case "text": {
      // well-formed UTF-16 is written as its text, other units one by one
      const text = unitsText(n.units);
      return text === null ? ctor("Node.textLit", nats(n.units)) : ctor("Node.stringLit", lexString(text));
    }
    case "boolean": return ctor("Node.boolLit", n.value ? "true" : "false");
    case "null": return ctor("Node.nullLit");
    case "this": return ctor("Node.thisLit");
    case "read": return ctor("Node.read", ref(n.ref));
    case "typeofGlobal": return ctor("Node.typeofGlobal", lexString(n.name));
    case "array": return ctor("Node.arrayLit", nats(n.elements));
    case "object":
      return ctor("Node.objectLit", longList("Properties", q("Property"), n.props.map((p) => `(record ${q("Property")} {key := ${nats(p.key)}, value := ${p.value}})`)));
    case "function": return ctor("Node.functionLit", n.fn);
    case "unary": return ctor("Node.unary", ctor(`UnaryOp.${UN[n.op]}`), n.arg);
    case "binary": return ctor("Node.binary", binop(n.op), n.left, n.right);
    case "logical": return ctor("Node.logical", ctor(`LogicalOp.${LOG[n.op]}`), n.left, n.right);
    case "conditional": return ctor("Node.conditional", n.test, n.then, n.else);
    case "assign": return ctor("Node.assign", opt(q("BinaryOp"), n.op, binop), target(n.target), n.value);
    case "update": return ctor("Node.update", ctor(`UpdateOp.${n.op}`), n.prefix ? "true" : "false", target(n.target));
    case "delete": return ctor("Node.deleteProp", target(n.target));
    case "member": return ctor("Node.member", n.object, nats(n.key));
    case "index": return ctor("Node.index", n.object, n.key);
    case "call": return ctor("Node.call", n.callee, nats(n.args));
    case "callMember": {
      const key = n.key.k === "static" ? ctor("Key.static", nats(n.key.units)) : ctor("Key.computed", n.key.node);
      return ctor("Node.callMember", n.object, key, nats(n.args));
    }
    case "new": return ctor("Node.construct", n.callee, nats(n.args));
    case "sequence": return ctor("Node.sequence", nats(n.exprs));
    case "expression": return ctor("Node.exprStmt", n.expr);
    case "block": return ctor("Node.blockStmt", nats(n.body));
    case "empty": return ctor("Node.emptyStmt");
    case "if": return ctor("Node.ifStmt", n.test, n.then, opt("Nat", n.else));
    case "while": return ctor("Node.whileStmt", n.test, n.body);
    case "doWhile": return ctor("Node.doWhileStmt", n.body, n.test);
    case "for": return ctor("Node.forStmt", opt("Nat", n.init), opt("Nat", n.test), opt("Nat", n.update), n.body);
    case "forIn": return ctor("Node.forInStmt", target(n.target), n.object, n.body);
    case "return": return ctor("Node.returnStmt", opt("Nat", n.value));
    case "break": return ctor("Node.breakStmt", opt("String", n.label, lexString));
    case "continue": return ctor("Node.continueStmt", opt("String", n.label, lexString));
    case "throw": return ctor("Node.throwStmt", n.value);
    case "try":
      return ctor("Node.tryStmt", nats(n.body), opt("Nat", n.param), opt("(List Nat)", n.handler, nats), opt("(List Nat)", n.finalizer, nats));
    case "switch":
      return ctor("Node.switchStmt", n.discriminant,
        longList("Cases", q("Case"), n.cases.map((c) => `(record ${q("Case")} {test := ${opt("Nat", c.test)}, body := ${nats(c.body)}})`)));
    case "labeled": return ctor("Node.labeledStmt", lexString(n.label), n.body);
    case "unsupported": return ctor("Node.unsupported", lexString(n.what));
    default: throw new Error("unknown node " + n.k);
  }
}

function fn(f) {
  const bindings = longList("Bindings", q("Binding"), f.bindings.map((b) => `(record ${q("Binding")} {name := ${lexString(b.name)}, captured := ${b.captured}})`));
  const captures = longList("Captures", q("Capture"), f.captures.map((c) => (c.from === "slot" ? ctor("Capture.fromSlot", c.index) : ctor("Capture.fromCapture", c.index))));
  const hoisted = longList("Hoisteds", q("Hoisted"), f.hoisted.map((h) => `(record ${q("Hoisted")} {slot := ${h.slot}, function := ${h.fn}})`));
  return `(record ${q("Function")} {name := ${lexString(f.name)}, params := ${nats(f.params)}, bindings := ${bindings}, captures := ${captures}, selfSlot := ${opt("Nat", f.selfSlot)}, argumentsSlot := ${opt("Nat", f.argumentsSlot)}, hoisted := ${hoisted}, body := ${nats(f.body)}, line := ${f.line}, refused := ${opt("String", f.unsupported, lexString)}})`;
}

// A definition with no parameters; axioms, when given, are the ones Lean
// observes for it (authoring/axioms.json), which `lexlean verify` checks
export const definition = (name, result, body, axioms = null) =>
  `definition{\n  name: ${name},\n  parameters: [],\n  result: ${result},\n  body: ${body}${axioms ? `,\n  axioms: [${axioms.join(", ")}]` : ""}\n}\n`;

// A list as definitions `<name>0`, `<name>1`, ... of at most CHUNK items,
// pushed to defs, joined by a balanced tree of Js.Syntax::append<appendKind>;
// gives the term of the whole list.
export function chunkedList(defs, name, type, appendKind, items) {
  const parts = [];
  for (let i = 0; i < items.length || parts.length === 0; i += CHUNK) {
    const dn = `${name}${parts.length}`;
    defs.push(definition(dn, `(List ${type})`, list(type, items.slice(i, i + CHUNK))));
    parts.push(dn);
  }
  const join = (xs) => (xs.length === 1 ? `(${xs[0]})` : `(${q("append" + appendKind)} ${join(xs.slice(0, xs.length >> 1))} ${join(xs.slice(xs.length >> 1))})`);
  return join(parts);
}

// Definitions for one script, named `<name>Nodes<i>`, ..., and `<name>`;
// with loads (paths), also `<name>Loads`: the library bodies the script
// calls, which a host sends with the request's first round
export function emitScript(name, arena, loads = null) {
  const defs = [];
  const chunked = (kind, type, items, appendKind = kind) => chunkedList(defs, `${name}${kind}`, type, appendKind, items);
  let hoisted = 0;
  hoistNats = (xs) => chunked("Codes" + hoisted++ + "_", "Nat", xs, "Lines");
  hoistList = (kind, type, items) => chunked(kind + hoisted++ + "_", type, items, kind);
  const nodes = chunked("Nodes", q("Node"), arena.nodes.map(node));
  const lines = chunked("Lines", "Nat", arena.nodes.map((n) => String(n.line || 0)));
  const functions = chunked("Functions", q("Function"), arena.functions.map(fn));
  if (loads !== null)
    defs.push(definition(`${name}Loads`, "(List String)", chunked("LoadList", "String", loads.map(lexString), "Texts")));
  defs.push(definition(name, q("Script"), `(record ${q("Script")} {nodes := ${nodes}, lines := ${lines}, functions := ${functions}, entry := ${arena.program}, resultSlot := ${none("Nat")}})`));
  hoistNats = null;
  hoistList = null;
  return defs.join("\n");
}

// The script as one self-contained term, nothing hoisted: the form a κ
// object takes (frontend/library.mjs), read by a decoder, not by LexLean.
// (resultSlot is none in both: the program returns its result itself, see
// front.mjs)
export function scriptTerm(arena) {
  const fields = [
    `nodes := ${list(q("Node"), arena.nodes.map(node))}`,
    `lines := ${list("Nat", arena.nodes.map((n) => String(n.line || 0)))}`,
    `functions := ${list(q("Function"), arena.functions.map(fn))}`,
    `entry := ${arena.program}`,
    `resultSlot := ${none("Nat")}`,
  ];
  return `(record ${q("Script")} {${fields.join(", ")}})`;
}

export const natList = (xs) => list("Nat", xs.map(String));
