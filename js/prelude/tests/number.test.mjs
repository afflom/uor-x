// Differential test of prelude/lib/number.js against node's own
// Number.prototype.toString(radix), toFixed, toExponential, toPrecision,
// parseInt and parseFloat (the outer node's), and the Number statics.
// Random doubles over the whole binary64 range and in typical ranges, for
// every radix and every digit count. Run: node prelude/tests/number.test.mjs [N]
import vm from "node:vm";
import { loadRestricted, frontEndUnsupported } from "./restricted.mjs";

const g = loadRestricted(["number"]);
const N = Number(process.argv[2] || 100000);
const gNumber = vm.runInContext("Number", g);
const P = gNumber.prototype;
const native = { toString: Number.prototype.toString, toFixed: Number.prototype.toFixed, toExponential: Number.prototype.toExponential, toPrecision: Number.prototype.toPrecision };
const counts = Object.create(null);
let checks = 0, fails = 0;
const failures = [];

function show(v) { return typeof v === "string" ? JSON.stringify(v) : Object.is(v, -0) ? "-0" : String(v); }
function outcome(f) {
  try { return { ok: f() }; } catch (e) { return { err: e && e.constructor && e.constructor.name }; }
}
function compare(kind, label, f1, f2) {
  checks++;
  counts[kind] = (counts[kind] || 0) + 1;
  const a = outcome(f1), b = outcome(f2);
  const okA = "err" in a ? "throw " + a.err : show(a.ok), okB = "err" in b ? "throw " + b.err : show(b.ok);
  if (okA !== okB || ("ok" in a && "ok" in b && !Object.is(a.ok, b.ok))) {
    fails++;
    if (failures.length < 30) failures.push(kind + " " + label + ": got " + okA + " want " + okB);
  }
}
const bitsOf = (x) => { f64[0] = x; return u32[1].toString(16) + ":" + u32[0].toString(16); };
function method(name, x, arg, hasArg = true) {
  const lbl = show(x) + " (" + bitsOf(x) + ") " + (hasArg ? show(arg) : "");
  compare(name, lbl, () => (hasArg ? P[name].call(x, arg) : P[name].call(x)), () => (hasArg ? native[name].call(x, arg) : native[name].call(x)));
}

// ------------------------------------------------------------- inputs --
let seed = 2463534242;
function rnd() { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; }
function ri(n) { return Math.floor(rnd() * n); }
const f64 = new Float64Array(1), u32 = new Uint32Array(f64.buffer);
function fromBits(hi, lo) { u32[1] = hi; u32[0] = lo; return f64[0]; }
function randomDouble() {
  const r = ri(12);
  const sign = ri(2) ? -1 : 1;
  if (r <= 2) { let x; do { x = fromBits(ri(2 ** 32), ri(2 ** 32)); } while (x !== x); return x; } // whole range
  if (r === 3) return sign * ri(2 ** 31) / 2 ** ri(12); // binary fractions, ties
  if (r === 4) return sign * (ri(10 ** 6) + [0.5, 0.25, 0.125, 0.05, 0.005, 0.0005][ri(6)]);
  if (r === 5) return sign * Number((rnd() * 10 ** ri(8)).toFixed(ri(8))); // short decimals
  if (r === 6) return sign * rnd() * 10 ** (ri(60) - 30);
  if (r === 7) { // neighbours of powers of ten
    const p = 10 ** (ri(600) - 300); f64[0] = p; const d = ri(5) - 2;
    let lo = u32[0] + d, hi = u32[1]; if (lo < 0) { lo += 2 ** 32; hi--; } if (lo >= 2 ** 32) { lo -= 2 ** 32; hi++; }
    return sign * fromBits(hi, lo);
  }
  if (r === 8) return sign * fromBits(ri(2 ** 20), ri(2 ** 32)); // subnormals
  if (r === 9) return sign * ri(2 ** 53) * 2 ** (ri(40) - 20);
  if (r === 10) return sign * (ri(1000) + rnd());
  return sign * ri(10 ** ri(22));
}
const edges = [0, -0, NaN, Infinity, -Infinity, 1, -1, 0.5, 1.5, 2.5, -2.5, 0.1, 0.2, 0.3, 1 / 3, 2 / 3, 1e21, 1e21 - 65536, 999999999999999900000, -1e21, 1e-7, 1e-6, 123.456, 1.005, 1.255, 1.45, 8.345, 10.235,
  5e-324, 1e-323, 2.2250738585072014e-308, 2.225073858507201e-308, 1.7976931348623157e308, 9007199254740991, 9007199254740992, 9007199254740993, 2 ** 64, 2 ** 70 + 2 ** 20,
  1e23, 9.999999999999999e22, 0.000001, 0.0000001, 123e-20, 4.35, 0.045, 1.0000000000000002, 0.9999999999999999, 99.995, 0.00005, 25, 255, 1e100, 1e300, 4294967295, 4294967296, -4294967297];

// ------------------------------------------------------- edge checks --
for (const x of edges) {
  for (let r = 2; r <= 36; r++) method("toString", x, r);
  for (let f = 0; f <= 100; f++) method("toFixed", x, f);
  for (let f = 0; f <= 100; f++) method("toExponential", x, f);
  method("toExponential", x, undefined);
  method("toExponential", x, 0, false);
  for (let p = 1; p <= 100; p++) method("toPrecision", x, p);
  method("toPrecision", x, undefined);
  method("toString", x, undefined);
  method("toString", x, 0, false);
}
const oddArgs = [-1, 101, 1000, Infinity, -Infinity, NaN, 1.9, "3", null, true, { valueOf() { return 5; } }, 0, 100, 36, 37, 1, -0.5, 2.9];
for (const x of [0, -0, 1.5, NaN, Infinity, -Infinity, 123.456, -1e21, 1e25])
  for (const a of oddArgs)
    for (const name of ["toString", "toFixed", "toExponential", "toPrecision"]) method(name, x, a);
for (const name of ["toString", "toFixed", "toExponential", "toPrecision"]) {
  compare("receiver", name + " on string", () => P[name].call("1", 2), () => native[name].call("1", 2));
  compare("receiver", name + " on object", () => P[name].call({}, 2), () => native[name].call({}, 2));
  compare("receiver", name + " on Number object", () => P[name].call(new Number(12.5), 3), () => native[name].call(new Number(12.5), 3));
  compare("length", name, () => P[name].length + P[name].name, () => native[name].length + native[name].name);
}

// ----------------------------------------------------- random checks --
for (let i = 0; i < N; i++) {
  const x = randomDouble();
  method("toString", x, 2 + ri(35));
  method("toFixed", x, ri(4) === 0 ? ri(101) : ri(21));
  method("toExponential", x, ri(4) === 0 ? ri(101) : ri(21));
  if (i % 4 === 0) method("toExponential", x, undefined);
  method("toPrecision", x, ri(4) === 0 ? 1 + ri(100) : 1 + ri(21));
}
// every radix and every digit count on typical values
for (let i = 0; i < N / 10; i++) {
  const x = randomDouble();
  for (let r = 2; r <= 36; r++) method("toString", x, r);
}
for (let i = 0; i < N / 100; i++) {
  const x = randomDouble();
  for (let f = 0; f <= 100; f++) { method("toFixed", x, f); method("toExponential", x, f); if (f > 0) method("toPrecision", x, f); }
}

// ----------------------------------------------------------- parseInt --
const gParseInt = g.parseInt, gParseFloat = g.parseFloat;
function pi(s, r, hasR = true) {
  compare("parseInt", show(s) + " radix " + show(r), () => (hasR ? gParseInt(s, r) : gParseInt(s)), () => (hasR ? parseInt(s, r) : parseInt(s)));
}
const piEdges = ["", " ", "0", "-0", "+0", "-", "+", "0x", "0X1f", "-0x1F", "  \t\n ﻿  42", "42abc", "abc", "1e3", "1.9", ".5", "-.5", "Infinity", "0b11", "0o17", "08", "1_000",
  "123456789012345678901234567890", "9007199254740993", "-9007199254740993", "0x1fffffffffffff", "0x20000000000001", "0x20000000000003", "0x2000000000000080000000001", "z", "Z", "zz", "1".repeat(400), "f".repeat(300), "١"];
const radices = [undefined, 0, 2, 3, 7, 8, 10, 16, 32, 36, 37, 1, -1, 16.9, "16", NaN, 2 ** 32 + 16, -(2 ** 32) + 10, null, Infinity];
for (const s of piEdges) for (const r of radices) pi(s, r);
for (const s of piEdges) pi(s, 0, false);
for (const v of [0, -0, 1.9, -1.9, 0.0000005, 1e21, 123e-20, NaN, Infinity, null, undefined, true, {}, [12], { toString() { return "0x10"; } }, 2 ** 31, -(2 ** 31), 2 ** 31 + 0.5]) pi(v, undefined, false);
compare("parseInt", "length", () => gParseInt.length + gParseInt.name + gParseFloat.length + gParseFloat.name, () => parseInt.length + parseInt.name + parseFloat.length + parseFloat.name);
compare("parseInt", "aliases", () => gNumber.parseInt === gParseInt && gNumber.parseFloat === gParseFloat, () => Number.parseInt === parseInt && Number.parseFloat === parseFloat);
const ALL = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
for (let i = 0; i < N; i++) {
  const r = 2 + ri(35);
  const len = [1 + ri(5), 1 + ri(15), 1 + ri(40), 1 + ri(400)][ri(4)];
  let s = "";
  if (ri(5) === 0) s += [" ", "\t", "\n", " ", "　"][ri(5)];
  if (ri(4) === 0) s += ["-", "+"][ri(2)];
  if (r === 16 && ri(3) === 0) s += "0x";
  if (ri(4) === 0) s += "0".repeat(ri(5));
  for (let j = 0; j < len; j++) {
    const d = ri(r);
    s += ri(2) && d >= 10 ? ALL.charAt(d + 26) : ALL.charAt(d);
  }
  if (ri(5) === 0) s += ["z", ".5", "e5", " ", "!"][ri(5)];
  const radixArg = ri(8) === 0 ? (r === 10 ? undefined : r === 16 ? 0 : r) : r;
  pi(s, radixArg);
}
// large exact integers through every radix (round trip of toString)
for (let i = 0; i < N / 2; i++) {
  const x = Math.abs(randomDouble());
  if (!isFinite(x)) continue;
  const r = 2 + ri(35);
  const s = native.toString.call(Math.floor(x), r);
  pi(s, r);
}

// --------------------------------------------------------- parseFloat --
function pf(s) { compare("parseFloat", show(s), () => gParseFloat(s), () => parseFloat(s)); }
for (const s of ["", " ", ".", "-", "+", "-.", ".e1", "1.", "1.e5", ".5e-3", "-.5", "+.5", "1e", "1e+", "1e-", "1e+5x", "Infinity", "-Infinity", "+Infinity", "Infinityx", "infinity", "Inf", "NaN",
  "0x10", "   ﻿3.14abc", "1_0", "1e1000", "-1e1000", "1e-1000", "-0", "-0.0e7", "00012", "1.2.3", "1e2e3", "0.0000000000000000000000000000000000001", "١", "5e-324", "2.4703282292062328e-324",
  "2.4703282292062327e-324", "1".repeat(500), "0." + "0".repeat(400) + "1", "9".repeat(400) + "e-100", null, undefined, {}, [], [1.5], true, 1e21, -0])
  pf(s);
const PF = "0123456789.eE+- x";
for (let i = 0; i < N; i++) {
  let s;
  const r = ri(4);
  if (r === 0) s = String(randomDouble());
  else if (r === 1) { s = ""; for (let j = ri(20); j > 0; j--) s += PF.charAt(ri(PF.length)); }
  else if (r === 2) { s = (ri(2) ? "-" : "") + String(ri(10 ** ri(18))) + "." + String(ri(10 ** ri(18))) + "e" + (ri(2) ? "-" : "") + ri(400); }
  else { s = "0".repeat(ri(3)) + String(ri(10 ** 15)) + String(ri(10 ** 15)) + String(ri(10 ** 15)) + (ri(2) ? "." + String(ri(10 ** 15)) : "") + (ri(2) ? "e-" + ri(350) : ""); }
  pf(s);
}

// ------------------------------------------------------------ statics --
const statics = ["isInteger", "isSafeInteger", "isFinite", "isNaN"];
const staticInputs = [0, -0, 1, 1.5, -1.5, NaN, Infinity, -Infinity, 2 ** 53, 2 ** 53 - 1, -(2 ** 53 - 1), -(2 ** 53), 1e300, 5e-324, "1", null, undefined, true, {}, [], new Number(1)];
for (const k of statics) {
  for (const v of staticInputs) compare("statics", k + " " + show(v), () => gNumber[k](v), () => Number[k](v));
  compare("statics", k + " length", () => gNumber[k].length + gNumber[k].name, () => Number[k].length + Number[k].name);
}
for (let i = 0; i < N / 10; i++) {
  const x = randomDouble();
  for (const k of statics) compare("statics", k + " " + show(x), () => gNumber[k](x), () => Number[k](x));
}
for (const k of ["EPSILON", "MAX_SAFE_INTEGER", "MIN_SAFE_INTEGER", "MAX_VALUE", "MIN_VALUE", "NaN", "NEGATIVE_INFINITY", "POSITIVE_INFINITY"])
  compare("statics", k, () => JSON.stringify(Object.getOwnPropertyDescriptor(gNumber, k)) + show(gNumber[k]), () => JSON.stringify(Object.getOwnPropertyDescriptor(Number, k)) + show(Number[k]));
for (const k of ["toString", "toFixed", "toExponential", "toPrecision"])
  compare("statics", "descriptor " + k, () => { const d = Object.getOwnPropertyDescriptor(P, k); return [d.writable, d.enumerable, d.configurable].join(); }, () => { const d = Object.getOwnPropertyDescriptor(Number.prototype, k); return [d.writable, d.enumerable, d.configurable].join(); });

const bad = await frontEndUnsupported("number");
checks++;
if (bad.length) { fails++; failures.push("front end unsupported: " + JSON.stringify(bad)); }

console.log(`number: ${checks} checks, ${fails} mismatches`);
console.log("  by kind: " + Object.entries(counts).map(([k, v]) => k + " " + v).join(", "));
for (const f of failures) console.log("  " + f);
process.exit(fails ? 1 : 0);
