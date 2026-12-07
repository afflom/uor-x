// The JS syntax arena written as a flat token stream that the Lean runner
// (leanrun/JsRun.lean) decodes into `UorXJs.Js.Syntax.Script`. A fast path
// for running the corpus: the same values the LexLean term denotes, without
// elaborating a large literal. Tokens are decimal naturals separated by
// spaces; strings are a count then code points; Option is 0 | 1 x; a list
// is a count then items; a constructor is its index then its fields.
const out = [];
const nat = (n) => out.push(String(n));
const str = (s) => { const cps = [...s].map((c) => c.codePointAt(0)); nat(cps.length); cps.forEach(nat); };
const list = (xs, f) => { nat(xs.length); xs.forEach(f); };
const opt = (v, f) => { if (v === null || v === undefined) nat(0); else { nat(1); f(v); } };
const nats = (xs) => list(xs, nat);
const UN = ["neg", "plus", "not", "bitNot", "typeOf", "void"];
const BIN = "add sub mul div rem exp looseEq looseNe strictEq strictNe lt le gt ge bitAnd bitOr bitXor shl shr ushr instanceOf hasIn".split(" ");
const LOG = ["and", "or", "coalesce"];
const NODE = "number text boolean null this read typeofGlobal array object function unary binary logical conditional assign update delete member index call callMember new sequence expression block empty if while doWhile for forIn return break continue throw try switch labeled unsupported".split(" ");
const idx = (table, k) => { const i = table.indexOf(k); if (i < 0) throw new Error("unknown " + k); return i; };

function ref(r) {
  if (r.k === "local") { nat(0); nat(r.slot); }
  else if (r.k === "capture") { nat(1); nat(r.index); }
  else { nat(2); str(r.name); }
}
function target(t) {
  switch (t.k) {
    case "binding": nat(0); ref(t.ref); break;
    case "member": nat(1); nat(t.object); nats(t.key); break;
    case "index": nat(2); nat(t.object); nat(t.key); break;
    default: nat(3); str(t.what);
  }
}
function node(n) {
  nat(idx(NODE, n.k));
  switch (n.k) {
    case "number": nat(n.bits); break;
    case "text": nats(n.units); break;
    case "boolean": nat(n.value ? 1 : 0); break;
    case "null": case "this": case "empty": break;
    case "read": ref(n.ref); break;
    case "typeofGlobal": str(n.name); break;
    case "array": nats(n.elements); break;
    case "object": list(n.props, (p) => { nats(p.key); nat(p.value); }); break;
    case "function": nat(n.fn); break;
    case "unary": nat(idx(UN, n.op)); nat(n.arg); break;
    case "binary": nat(idx(BIN, n.op)); nat(n.left); nat(n.right); break;
    case "logical": nat(idx(LOG, n.op)); nat(n.left); nat(n.right); break;
    case "conditional": nat(n.test); nat(n.then); nat(n.else); break;
    case "assign": opt(n.op, (o) => nat(idx(BIN, o))); target(n.target); nat(n.value); break;
    case "update": nat(n.op === "increment" ? 0 : 1); nat(n.prefix ? 1 : 0); target(n.target); break;
    case "delete": target(n.target); break;
    case "member": nat(n.object); nats(n.key); break;
    case "index": nat(n.object); nat(n.key); break;
    case "call": nat(n.callee); nats(n.args); break;
    case "callMember":
      nat(n.object);
      if (n.key.k === "static") { nat(0); nats(n.key.units); } else { nat(1); nat(n.key.node); }
      nats(n.args); break;
    case "new": nat(n.callee); nats(n.args); break;
    case "sequence": nats(n.exprs); break;
    case "expression": nat(n.expr); break;
    case "block": nats(n.body); break;
    case "if": nat(n.test); nat(n.then); opt(n.else, nat); break;
    case "while": nat(n.test); nat(n.body); break;
    case "doWhile": nat(n.body); nat(n.test); break;
    case "for": opt(n.init, nat); opt(n.test, nat); opt(n.update, nat); nat(n.body); break;
    case "forIn": target(n.target); nat(n.object); nat(n.body); break;
    case "return": opt(n.value, nat); break;
    case "break": case "continue": opt(n.label, str); break;
    case "throw": nat(n.value); break;
    case "try": nats(n.body); opt(n.param, nat); opt(n.handler, nats); opt(n.finalizer, nats); break;
    case "switch": nat(n.discriminant); list(n.cases, (c) => { opt(c.test, nat); nats(c.body); }); break;
    case "labeled": str(n.label); nat(n.body); break;
    case "unsupported": str(n.what); break;
    default: throw new Error("unknown node " + n.k);
  }
}
function fn(f) {
  str(f.name); nats(f.params);
  list(f.bindings, (b) => { str(b.name); nat(b.captured ? 1 : 0); });
  list(f.captures, (c) => { nat(c.from === "slot" ? 0 : 1); nat(c.index); });
  opt(f.selfSlot, nat); opt(f.argumentsSlot, nat);
  list(f.hoisted, (h) => { nat(h.slot); nat(h.fn); });
  nats(f.body); nat(f.line || 0); opt(f.unsupported, str);
}
export function emitWire(arena) {
  out.length = 0;
  list(arena.nodes, node);
  list(arena.nodes, (n) => nat(n.line || 0));
  list(arena.functions, fn);
  nat(arena.program);
  const program = arena.functions[arena.program];
  const r = -1; // the program returns its result itself (see front.mjs)
  opt(r < 0 ? null : r, nat);
  return out.join(" ");
}
