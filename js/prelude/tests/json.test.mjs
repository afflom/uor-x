// Differential test of prelude/lib/json.js against node's own JSON:
// edge cases, then random values (strings with control characters and lone
// surrogates, numbers over the whole binary64 range, nesting, toJSON,
// getters), stringified with random replacers and spaces; random texts
// (valid, and corrupted) parsed with and without revivers.
// Run: node prelude/tests/json.test.mjs [N]
import { loadRestricted, frontEndUnsupported } from "./restricted.mjs";

const g = loadRestricted(["json"]);
const J = g.JSON;
const N = Number(process.argv[2] || 100000);
let checks = 0, fails = 0;
const failures = [];

// structural equality across realms: same key order, Object.is leaves,
// arrays vs objects
function same(a, b, depth = 0) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i] || !same(a[ka[i]], b[kb[i]], depth + 1)) return false;
  return (Object.getPrototypeOf(a) === null) === (Object.getPrototypeOf(b) === null);
}
function show(v) {
  try {
    return typeof v === "string" ? JSON.stringify(v) : Object.is(v, -0) ? "-0" : typeof v === "object" ? JSON.stringify(v) : String(v);
  } catch (e) { return "<" + typeof v + ">"; }
}
function fail(msg) {
  fails++;
  if (failures.length < 25) failures.push(msg);
}
function outcome(f) {
  try { return { ok: f() }; } catch (e) { return { err: e && e.constructor && e.constructor.name }; }
}
function compare(label, f1, f2) {
  checks++;
  const a = outcome(f1), b = outcome(f2);
  if ("err" in a || "err" in b) {
    if (a.err !== b.err) fail(label + ": got " + ("err" in a ? a.err : show(a.ok)) + " want " + ("err" in b ? b.err : show(b.ok)));
  } else if (!same(a.ok, b.ok)) fail(label + ": got " + show(a.ok) + " want " + show(b.ok));
}

// -------------------------------------------------------- edge cases --
const edgeTexts = ["", " ", "1", "-0", "-", "01", "1.", ".1", "1e", "1e+", "1E-5", "-1.5e300", "1e400", "-1e-400", "0.0000001", "123456789012345678901234567890",
  "true", "tru", "false", "null", "nul", "NULL", '"', '"abc', '"a\\"', '"\\u12"', '"\\u12g4"', '"\\uABCD\\uabcd"', '"\\ud800"', '"\\x41"', '"\\a"', '"\\/"', '"\t"', '"\u007f"', '" "',
  "[]", "[", "[1,]", "[,1]", "[1 2]", "[1,2", "{}", "{", '{"a"}', '{"a":}', '{"a":1,}', '{a:1}', "{'a':1}", '{"a":1 "b":2}', '{"__proto__":1}', '{"__proto__":{"x":1}}',
  '{"a":1,"a":2}', '{"b":1,"a":2,"1":3,"0":4,"-1":5,"4294967295":6,"4294967294":7}', " \t\n\r[ 1 , { \"x\" : [ ] } ] \r\n", "  1", "1 2", "[1]x", "﻿1", '"\u0000"',
  "[[[[[[[[[[[[[[[[[[[[1]]]]]]]]]]]]]]]]]]]", "-01", "+1", "Infinity", "NaN", "0x10", "1_000", "2e-324", "5e-324", "1.7976931348623157e308", "1.7976931348623159e308"];
for (const t of edgeTexts) {
  compare("parse " + show(t), () => J.parse(t), () => JSON.parse(t));
  compare("parse+reviver " + show(t), () => { const log = []; const r = J.parse(t, function (k, v, c) { log.push(k, v, Object.keys(c), c.source); return v; }); return [r, log]; },
    () => { const log = []; const r = JSON.parse(t, function (k, v, c) { log.push(k, v, Object.keys(c), c.source); return v; }); return [r, log]; });
}
for (const v of [undefined, null, 1, true, {}, [], { toString() { return "[7]"; } }, 12.5, -0])
  compare("parse nonstring " + show(v), () => J.parse(v), () => JSON.parse(v));

const edgeValues = [undefined, null, true, false, 0, -0, NaN, Infinity, -Infinity, 1e21, 1e-7, 5e-324, "", "a\"b\\c", "\u0000\u001f\u007f  ",
  "\ud800", "\udc00", "𐀀", "\udc00\ud800", "x\ud83d", "\ud83dx\ude00", [], {}, [undefined, function () {}, Symbol("s")], { a: undefined, b: function () {}, c: Symbol("s") },
  { toJSON() { return 5; } }, { toJSON(k) { return "key:" + k; } }, [{ toJSON(k) { return "key:" + k; } }], { a: { toJSON: 1 } }, new Date(0), new Number(3), new String("s"), new Boolean(false),
  Object.create(null), Object.create({ inherited: 1 }), [1, [2, [3, [4]]]], { "1": 1, b: 2, "0": 0, a: 3 }, function () {}, Symbol("x"), { [Symbol("k")]: 1, k: 2 },
  { __proto__: { p: 1 }, own: 2 }, [, 1], { get g() { return 7; } }];
const spaces = [undefined, null, 0, -1, 1, 2, 4, 10, 11, 100, 2.7, NaN, Infinity, "", " ", "\t", "--", "abcdefghijklmnop", new Number(3), new String("ab"), true, {}];
for (const v of edgeValues) {
  for (const sp of spaces) compare("stringify " + show(v) + " space " + show(sp), () => J.stringify(v, null, sp), () => JSON.stringify(v, null, sp));
  compare("stringify " + show(v) + " replacer fn", () => { const log = []; const r = J.stringify(v, function (k, x) { log.push(k, typeof x); return x; }); return [r, log]; },
    () => { const log = []; const r = JSON.stringify(v, function (k, x) { log.push(k, typeof x); return x; }); return [r, log]; });
}
const replacerLists = [[], ["a"], ["b", "a", "b"], [1, "1", 0], [new String("a"), new Number(1), {}, null, true, undefined], ["c", "a"]];
for (const rl of replacerLists) {
  const v = { a: 1, b: { a: 2, c: 3, 1: 4 }, c: [{ a: 5, b: 6 }], 1: "one", 0: "zero" };
  compare("stringify replacer list " + show(rl), () => J.stringify(v, rl), () => JSON.stringify(v, rl));
  compare("stringify replacer list sp " + show(rl), () => J.stringify(v, rl, 2), () => JSON.stringify(v, rl, 2));
}
compare("cycle", () => { const o = { a: 1 }; o.self = o; return J.stringify(o); }, () => { const o = { a: 1 }; o.self = o; return JSON.stringify(o); });
compare("cycle array", () => { const o = [1]; o.push([o]); return J.stringify(o); }, () => { const o = [1]; o.push([o]); return JSON.stringify(o); });
compare("repeated not cycle", () => { const x = { a: 1 }; return J.stringify([x, x, { x: x }]); }, () => { const x = { a: 1 }; return JSON.stringify([x, x, { x: x }]); });
compare("bigint", () => J.stringify({ a: 1n }), () => JSON.stringify({ a: 1n }));
compare("replacer this", () => { const log = []; J.stringify({ a: [1] }, function (k, v) { log.push(Object.keys(this).join("|")); return v; }); return log; },
  () => { const log = []; JSON.stringify({ a: [1] }, function (k, v) { log.push(Object.keys(this).join("|")); return v; }); return log; });
compare("replacer replaces", () => J.stringify({ a: 1, b: "x", c: [1, 2] }, (k, v) => (typeof v === "number" ? v * 2 : k === "b" ? undefined : v), 1),
  () => JSON.stringify({ a: 1, b: "x", c: [1, 2] }, (k, v) => (typeof v === "number" ? v * 2 : k === "b" ? undefined : v), 1));
compare("getter order", () => { const log = []; J.stringify({ get a() { log.push("a"); return 1; }, get b() { log.push("b"); return { get c() { log.push("c"); return 2; } }; } }); return log; },
  () => { const log = []; JSON.stringify({ get a() { log.push("a"); return 1; }, get b() { log.push("b"); return { get c() { log.push("c"); return 2; } }; } }); return log; });
compare("toJSON throws", () => J.stringify({ toJSON() { throw new RangeError("x"); } }), () => JSON.stringify({ toJSON() { throw new RangeError("x"); } }));
compare("lengths", () => [J.parse.length, J.stringify.length, J.rawJSON.length, J.isRawJSON.length, J.parse.name, J.stringify.name, Object.keys(J).length],
  () => [JSON.parse.length, JSON.stringify.length, JSON.rawJSON.length, JSON.isRawJSON.length, JSON.parse.name, JSON.stringify.name, Object.keys(JSON).length]);
for (const t of ["1", "-0", '"s"', "null", "true", "1e400", "", " 1", "1 ", "{}", "[]", "[1]", "{\"a\":1}", "1x", "\t1", '"\\ud800"'])
  compare("rawJSON " + show(t), () => { const r = J.rawJSON(t); return [r.rawJSON, Object.keys(r), Object.getPrototypeOf(r), J.isRawJSON(r), J.stringify([r, { k: r }])]; },
    () => { const r = JSON.rawJSON(t); return [r.rawJSON, Object.keys(r), Object.getPrototypeOf(r), JSON.isRawJSON(r), JSON.stringify([r, { k: r }])]; });
compare("isRawJSON", () => [J.isRawJSON({ rawJSON: "1" }), J.isRawJSON(1), J.isRawJSON(null)], () => [JSON.isRawJSON({ rawJSON: "1" }), JSON.isRawJSON(1), JSON.isRawJSON(null)]);
// revivers that change things
const revivers = [
  ["drop numbers", (k, v) => (typeof v === "number" ? undefined : v)],
  ["double", (k, v) => (typeof v === "number" ? v * 2 : v)],
  ["replace siblings", function (k, v) { if (k === "a" && this.b !== undefined) this.b = 99; if (k === "0" && Array.isArray(this)) { this[1] = "changed"; this.push("added"); } return v; }],
  ["same sibling value", function (k, v) { if (k === "a") this.b = this.b; if (k === "0" && Array.isArray(this) && this.length > 1) this[1] = JSON.parse(JSON.stringify(this[1])); return v; }],
  ["delete sibling", function (k, v) { if (k === "a") delete this.b; if (k === "0" && Array.isArray(this)) this.length = 1; return v; }],
  ["replace with object", (k, v) => (k === "a" ? { z: [1] } : v)],
  ["add key", function (k, v) { if (k === "a") this.zz = 5; return v; }],
  ["log context", (k, v, c) => [k, Object.keys(c).join(), c.source === undefined ? "u" : c.source, typeof v]],
];
const reviveTexts = ['{"a":1,"b":2,"c":[3,4.50,"x"]}', '[1,[2,3],{"a":0,"b":-0}]', '{"b":1.0,"a":[10,20,30],"c":{"a":true,"b":null}}', '[["a"],1e2,"s"]', '{"a":1,"a":2,"b":3}'];
for (const [name, rv] of revivers)
  for (const t of reviveTexts) {
    compare("revive " + name + " " + t, () => { const log = []; const r = J.parse(t, function (k, v, c) { const out = rv.call(this, k, v, c); log.push(k, show(v), c.source); return out; }); return [r, log]; },
      () => { const log = []; const r = JSON.parse(t, function (k, v, c) { const out = rv.call(this, k, v, c); log.push(k, show(v), c.source); return out; }); return [r, log]; });
  }

// --------------------------------------------------------- random ----
let seed = 987654321;
function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
function ri(n) { return Math.floor(rnd() * n); }
const f64 = new Float64Array(1), u32 = new Uint32Array(f64.buffer);
function randomDouble() {
  const r = ri(6);
  if (r === 0) { u32[0] = ri(2 ** 32); u32[1] = ri(2 ** 32); return f64[0]; }
  if (r === 1) return ri(2000) - 1000;
  if (r === 2) return (rnd() - 0.5) * 10 ** (ri(40) - 20);
  if (r === 3) return [0, -0, NaN, Infinity, -Infinity, 5e-324, 1e21, 1e-7, 2 ** 53][ri(9)];
  if (r === 4) return Number((rnd() * 1000).toFixed(ri(5)));
  return ri(2 ** 31) * (rnd() < 0.5 ? -1 : 1);
}
function randomString() {
  const n = ri(12);
  let s = "";
  for (let i = 0; i < n; i++) {
    const r = ri(10);
    if (r < 4) s += String.fromCharCode(32 + ri(95));
    else if (r === 4) s += String.fromCharCode(ri(32));
    else if (r === 5) s += String.fromCharCode(0xd800 + ri(2048));
    else if (r === 6) s += "😀";
    else if (r === 7) s += ['"', "\\", "/", " ", "\u007f", "é"][ri(6)];
    else s += String.fromCharCode(ri(65536));
  }
  return s;
}
function randomKey() {
  const r = ri(5);
  if (r === 0) return String(ri(20));
  if (r === 1) return ["__proto__", "constructor", "toJSON", "length", "", "a", "b"][ri(7)];
  return randomString();
}
function randomValue(depth) {
  const r = ri(depth > 3 ? 5 : 9);
  if (r === 0) return randomDouble();
  if (r === 1) return randomString();
  if (r === 2) return [true, false, null, undefined][ri(4)];
  if (r === 3) return ri(10);
  if (r === 4) return ri(3) === 0 ? function () {} : randomString();
  if (r === 5 || r === 6) {
    const a = [];
    for (let i = ri(5); i > 0; i--) a.push(randomValue(depth + 1));
    return a;
  }
  const o = {};
  for (let i = ri(5); i > 0; i--) {
    const k = randomKey();
    if (k === "__proto__") Object.defineProperty(o, k, { value: randomValue(depth + 1), enumerable: true, writable: true, configurable: true });
    else if (k === "toJSON" && ri(2)) o[k] = function (key) { return "toJSON(" + key + ")"; };
    else o[k] = randomValue(depth + 1);
  }
  return o;
}
let strCount = 0, parseCount = 0;
for (let i = 0; i < N; i++) {
  const v = randomValue(0);
  const sp = spaces[ri(spaces.length)];
  const mode = ri(4);
  let mine, nat;
  if (mode === 0) { mine = J.stringify(v, null, sp); nat = JSON.stringify(v, null, sp); }
  else if (mode === 1) {
    const rl = [];
    for (let j = ri(4); j > 0; j--) rl.push(ri(3) ? randomKey() : ri(20));
    mine = J.stringify(v, rl, sp); nat = JSON.stringify(v, rl, sp);
  } else if (mode === 2) {
    const rf = (k, x) => (typeof x === "number" ? -x : typeof x === "string" && x.length > 5 ? undefined : x);
    mine = J.stringify(v, rf, sp); nat = JSON.stringify(v, rf, sp);
  } else { mine = J.stringify(v); nat = JSON.stringify(v); }
  checks++; strCount++;
  if (mine !== nat) { fail("random stringify " + i + ": got " + show(mine) + " want " + show(nat)); continue; }
  if (nat === undefined) continue;
  // parse it back, then a corrupted copy
  let text = nat;
  compare("random parse " + i, () => J.parse(text), () => JSON.parse(text));
  parseCount++;
  if (ri(2) === 0) compare("random parse reviver " + i, () => { const log = []; const r = J.parse(text, function (k, x, c) { log.push(k, c.source); return typeof x === "number" ? undefined : x; }); return [r, log]; },
    () => { const log = []; const r = JSON.parse(text, function (k, x, c) { log.push(k, c.source); return typeof x === "number" ? undefined : x; }); return [r, log]; });
  const p = ri(text.length + 1);
  const junk = [" ", ",", "]", "}", "[", "{", '"', "\\", ":", "0", "-", "e", ".", "\u0001", "n", "\n", "\\u", "1"][ri(18)];
  const bad = ri(2) ? text.slice(0, p) + junk + text.slice(p) : text.slice(0, p) + text.slice(p + 1);
  compare("random parse corrupted " + i + " " + show(bad), () => J.parse(bad), () => JSON.parse(bad));
  parseCount += 2;
}
// random number texts
for (let i = 0; i < N; i++) {
  let t = (ri(2) ? "-" : "") + (ri(4) ? String(ri(10 ** ri(18))) : "0");
  if (ri(2)) t += "." + String(ri(10 ** (1 + ri(20)))).padStart(ri(5), "0");
  if (ri(2)) t += ["e", "E"][ri(2)] + ["", "+", "-"][ri(3)] + String(ri(400));
  compare("number text " + t, () => J.parse(t), () => JSON.parse(t));
}

const bad = await frontEndUnsupported("json");
checks++;
if (bad.length) fail("front end unsupported: " + JSON.stringify(bad));

console.log(`json: ${checks} checks (${strCount} random stringify, ${parseCount} random parse, ${N} number texts), ${fails} mismatches`);
for (const f of failures) console.log("  " + f);
process.exit(fails ? 1 : 0);
