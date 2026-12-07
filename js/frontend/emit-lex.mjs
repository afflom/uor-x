// The JS syntax arena (front.mjs) written as a LexLean term of
// `Js.Syntax::Script`.

export const MODULE = "Js.Syntax";
// The title of every uor-x module: the phrase of lexlean.std.nat the members share, since a source package may
// load no titles glossary of its own (tools/project.py, TITLE, says why).
export const TITLE = "Natural number addition";

const q = (name) => `${MODULE}::${name}`;
const ctor = (name, ...args) => (args.length ? `(ctor ${q(name)} ${args.join(" ")})` : `(ctor ${q(name)})`);

// A LexLean string literal: TeX's comment sign, the C0 and C1 controls and
// the Unicode line and paragraph separators (which LexLean refuses) as \uXXXX
// (Unicode: C0 is U+0000..U+001F, C1 with DEL is U+007F..U+009F; the
// separators are U+2028 and U+2029, as ECMA-262's LineTerminator names them).
const C0_END = " ".codePointAt(0); // U+0020, the first code point past C0
const DELETE = 0x7f, C1_END = 0xa0, LINE_SEPARATOR = 0x2028, PARAGRAPH_SEPARATOR = 0x2029;
const HEX = "0123456789abcdef".length; // the digit glyphs a \u escape is written in
const UNIT_MAX = new Uint16Array([-1])[0]; // the largest UTF-16 code unit
const ESCAPE_DIGITS = UNIT_MAX.toString(HEX).length; // \uXXXX holds one unit
const escaped = (ch, c) => ch === "%" || c < C0_END || (c >= DELETE && c < C1_END) || c === LINE_SEPARATOR || c === PARAGRAPH_SEPARATOR;
export function lexString(text) {
  let out = '"';
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (escaped(ch, c)) out += "\\u" + c.toString(HEX).padStart(ESCAPE_DIGITS, "0");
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
const nats = (xs) => list("Nat", xs.map(String));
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
      return ctor("Node.objectLit", list(q("Property"), n.props.map((p) => `(record ${q("Property")} {key := ${nats(p.key)}, value := ${p.value}})`)));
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
        list(q("Case"), n.cases.map((c) => `(record ${q("Case")} {test := ${opt("Nat", c.test)}, body := ${nats(c.body)}})`)));
    case "labeled": return ctor("Node.labeledStmt", lexString(n.label), n.body);
    case "unsupported": return ctor("Node.unsupported", lexString(n.what));
    default: throw new Error("unknown node " + n.k);
  }
}

function fn(f) {
  const bindings = list(q("Binding"), f.bindings.map((b) => `(record ${q("Binding")} {name := ${lexString(b.name)}, captured := ${b.captured}})`));
  const captures = list(q("Capture"), f.captures.map((c) => (c.from === "slot" ? ctor("Capture.fromSlot", c.index) : ctor("Capture.fromCapture", c.index))));
  const hoisted = list(q("Hoisted"), f.hoisted.map((h) => `(record ${q("Hoisted")} {slot := ${h.slot}, function := ${h.fn}})`));
  return `(record ${q("Function")} {name := ${lexString(f.name)}, params := ${nats(f.params)}, bindings := ${bindings}, captures := ${captures}, selfSlot := ${opt("Nat", f.selfSlot)}, argumentsSlot := ${opt("Nat", f.argumentsSlot)}, hoisted := ${hoisted}, body := ${nats(f.body)}, line := ${f.line}, refused := ${opt("String", f.unsupported, lexString)}})`;
}

// A definition with no parameters; axioms, when given, are the ones Lean
// observes for it (authoring/axioms.json), which `lexlean verify` checks
export const definition = (name, result, body, axioms = null) =>
  `definition{\n  name: ${name},\n  parameters: [],\n  result: ${result},\n  body: ${body}${axioms ? `,\n  axioms: [${axioms.join(", ")}]` : ""}\n}\n`;

// Definitions for one script: `<name>`, the script term, and with loads
// (paths) `<name>Loads`, the library bodies the script calls, which a host
// sends with the request's first round
export function emitScript(name, arena, loads = null) {
  const defs = [];
  if (loads !== null) defs.push(definition(`${name}Loads`, "(List String)", list("String", loads.map(lexString))));
  defs.push(definition(name, q("Script"), scriptTerm(arena)));
  return defs.join("\n");
}

// The script as one term (resultSlot is none: the program returns its
// result itself, see front.mjs)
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
