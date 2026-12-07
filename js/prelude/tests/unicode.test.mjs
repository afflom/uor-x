// Test prelude/lib/unicode.js (with prelude/lib/unicode-tables.js loaded
// first) against node's own String methods.
//   node prelude/tests/unicode.test.mjs
import vm from "node:vm";
import { load } from "./load.mjs";

const g = load(["unicode-tables", "unicode"]);
const N = g.__native.stringProto;
const GS = vm.runInContext("String", g); // the context's String (built-ins are not context properties)
const SP = GS.prototype;
const nativeFromCodePoint = String.fromCodePoint; // the outer realm's, untouched

let checks = 0, fails = 0;
const failsBy = {};
function same(a, b) {
  return a === b || (a !== a && b !== b);
}
const show = (s) => (typeof s === "string" ? JSON.stringify(Array.from(s, (c) => c.codePointAt(0).toString(16))) : String(s));
function run(label, f) {
  let got, want;
  try { got = f(true); } catch (e) { got = "throws " + e.name; }
  try { want = f(false); } catch (e) { want = "throws " + e.name; }
  checks++;
  if (!same(got, want)) {
    fails++;
    failsBy[label.split(" ")[0]] = (failsBy[label.split(" ")[0]] || 0) + 1;
    if (fails <= 30) console.log("MISMATCH", label, "got", show(got), "want", show(want));
  }
}
const m = (name) => (mine, s, ...args) => (mine ? SP[name] : N[name]).apply(s, args);

const counts = {};
function count(k, n = 1) { counts[k] = (counts[k] || 0) + n; }

// ------------------------------------------------ exhaustive: single code points
const methods = ["toUpperCase", "toLowerCase", "toLocaleUpperCase", "toLocaleLowerCase"];
const FORMS = ["NFC", "NFD", "NFKC", "NFKD"];
for (let c = 0; c <= 0x10ffff; c++) {
  const s = c >= 0xd800 && c <= 0xdfff ? String.fromCharCode(c) : nativeFromCodePoint(c);
  for (const k of methods) {
    const got = SP[k].call(s), want = N[k].call(s);
    checks++;
    if (got !== want) { fails++; failsBy[k] = (failsBy[k] || 0) + 1; if (fails <= 30) console.log("MISMATCH", k, c.toString(16), show(got), show(want)); }
  }
  for (const f of FORMS) {
    const got = SP.normalize.call(s, f), want = N.normalize.call(s, f);
    checks++;
    if (got !== want) { fails++; failsBy[f] = (failsBy[f] || 0) + 1; if (fails <= 30) console.log("MISMATCH", f, c.toString(16), show(got), show(want)); }
  }
  // code point access on the single code point
  checks++;
  if (SP.codePointAt.call(s, 0) !== N.codePointAt.call(s, 0)) { fails++; console.log("MISMATCH codePointAt", c); }
  checks++;
  if (GS.fromCodePoint(c) !== nativeFromCodePoint(c)) { fails++; console.log("MISMATCH fromCodePoint", c); }
}
count("exhaustive code points (case x4, normalize x4, codePointAt, fromCodePoint)", 0x110000);

// every pair of a mark-ish/letter code point with a following one is too
// many; instead every code point between two "A"s and after "Σ"-contexts:
for (let c = 0; c <= 0x10ffff; c++) {
  const s = c >= 0xd800 && c <= 0xdfff ? String.fromCharCode(c) : nativeFromCodePoint(c);
  for (const t of ["A" + s + "Σ", "Σ" + s, "AΣ" + s, s + "Σ", "a" + s + "Σ ", "Σ" + s + "Σ"]) {
    const got = SP.toLowerCase.call(t), want = N.toLowerCase.call(t);
    checks++;
    if (got !== want) { fails++; failsBy.sigmaContext = (failsBy.sigmaContext || 0) + 1; if (fails <= 30) console.log("MISMATCH sigma", show(t), show(got), show(want)); }
  }
}
count("exhaustive Final_Sigma contexts (6 per code point)", 0x110000);

// whitespace: every BMP code unit, alone and inside
for (let c = 0; c <= 0xffff; c++) {
  const ch = String.fromCharCode(c);
  for (const s of [ch, ch + "x" + ch, ch + ch + "x", "x" + ch + ch])
    for (const k of ["trim", "trimStart", "trimEnd", "trimLeft", "trimRight"]) run(k, (mine) => m(k)(mine, s));
}
count("BMP code units x 4 strings x 5 trim methods", 0x10000);

// ------------------------------------------------------------- random strings
let seed = 0x9e3779b9;
function rnd() {
  seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0;
  return seed / 4294967296;
}
const ri = (n) => Math.floor(rnd() * n);
const R = (a, b) => [a, b];
const pools = [
  [R(0x20, 0x7e)], [R(0x41, 0x5a), R(0x61, 0x7a)], [R(0x9, 0xd), R(0x20, 0x20), R(0xa0, 0xa0)],
  [R(0xc0, 0x24f)], [R(0xdf, 0xdf), R(0x149, 0x149), R(0x1f0, 0x1f0), R(0x130, 0x131), R(0x178, 0x17f), R(0xb5, 0xb5), R(0xff, 0xff)],
  [R(0x370, 0x3ff)], [R(0x1f00, 0x1fff)], [R(0x3a3, 0x3a3), R(0x3c2, 0x3c3), R(0x3a3, 0x3a3)],
  [R(0x400, 0x52f)], [R(0x531, 0x58f)], [R(0x10a0, 0x10ff), R(0x1c90, 0x1cbf), R(0x2d00, 0x2d2f)],
  [R(0x13a0, 0x13ff), R(0xab70, 0xabbf)],
  [R(0x300, 0x36f)], [R(0x300, 0x36f), R(0x591, 0x5c7), R(0x64b, 0x65f), R(0x1ab0, 0x1aff), R(0x1dc0, 0x1dff), R(0x20d0, 0x20ff), R(0x0951, 0x0954), R(0x0e31, 0x0e3a), R(0x0f71, 0x0f84), R(0x3099, 0x309a), R(0x1d165, 0x1d169)],
  [R(0x2019, 0x2019), R(0xad, 0xad), R(0x27, 0x27), R(0x2e, 0x2e), R(0x5f4, 0x5f4), R(0x200b, 0x200f), R(0xfe00, 0xfe0f), R(0x345, 0x345)],
  [R(0xac00, 0xd7a3)], [R(0x1100, 0x1112), R(0x1161, 0x1175), R(0x11a7, 0x11c2), R(0x3131, 0x318e)],
  [R(0x1e00, 0x1eff), R(0x212b, 0x212b), R(0x2126, 0x2126), R(0x0b47, 0x0b57), R(0x0dd9, 0x0ddf), R(0x1025, 0x102e), R(0x0f40, 0x0f75), R(0x0390, 0x0390), R(0x0344, 0x0344)],
  [R(0xfb00, 0xfb4f), R(0xff00, 0xffef), R(0x2460, 0x24ff), R(0x3300, 0x33ff), R(0x2150, 0x218f), R(0xa0, 0xbf), R(0xfdf0, 0xfdff)],
  [R(0x10400, 0x1044f), R(0x104b0, 0x104ff), R(0x1e900, 0x1e95f), R(0x16e40, 0x16e7f), R(0x10c80, 0x10cff), R(0x1d400, 0x1d7ff)],
  [R(0xd800, 0xdfff)], [R(0xd800, 0xdbff)], [R(0xdc00, 0xdfff)],
  [R(0, 0x10ffff)], [R(0, 0xffff)],
];
function randomString() {
  const len = ri(4) === 0 ? ri(40) : ri(10);
  const mainPools = [pools[ri(pools.length)], pools[ri(pools.length)], pools[ri(pools.length)]];
  let s = "";
  for (let i = 0; i < len; i++) {
    const p = mainPools[ri(3)];
    const [a, b] = p[ri(p.length)];
    const c = a + ri(b - a + 1);
    s += c >= 0xd800 && c <= 0xdfff ? String.fromCharCode(c) : nativeFromCodePoint(c);
  }
  return s;
}
const NRAND = 150000;
for (let t = 0; t < NRAND; t++) {
  const s = randomString();
  for (const k of methods) run(k + " rand", (mine) => m(k)(mine, s));
  for (const f of FORMS) run(f + " rand", (mine) => m("normalize")(mine, s, f));
  run("normalize-default rand", (mine) => m("normalize")(mine, s));
  run("isWellFormed", (mine) => m("isWellFormed")(mine, s));
  run("toWellFormed", (mine) => m("toWellFormed")(mine, s));
  const p = ri(s.length + 3) - 1;
  run("codePointAt", (mine) => m("codePointAt")(mine, s, p));
  const ai = ri(2 * s.length + 3) - s.length - 1;
  run("at", (mine) => m("at")(mine, s, ai));
  const L = ri(s.length + 12), fill = [undefined, "", "ab", "😀", "-", s][ri(6)];
  run("padStart", (mine) => m("padStart")(mine, s, L, fill));
  run("padEnd", (mine) => m("padEnd")(mine, s, L, fill));
  for (const k of ["trim", "trimStart", "trimEnd"]) run(k + " rand", (mine) => m(k)(mine, s));
}
count("random strings (4 case, 5 normalize, wellformed x2, codePointAt, at, pad x2, trim x3)", NRAND);

// normalization stress: strings of decomposable characters, their NFD
// pieces (starters and combining marks, so compositions and reorderings
// interact), and Hangul jamo / syllables
const decomposable = [], pieces = new Set();
for (let c = 0; c <= 0x10ffff; c++) {
  if (c >= 0xd800 && c <= 0xdfff) continue;
  const ch = nativeFromCodePoint(c), d = ch.normalize("NFKD");
  if (d !== ch && !(c >= 0xac00 && c <= 0xd7a3)) {
    decomposable.push(ch);
    for (const x of d) pieces.add(x);
  }
}
const pieceList = [...pieces];
const NNORM = 100000;
for (let t = 0; t < NNORM; t++) {
  const len = 1 + ri(12);
  let s = "";
  for (let i = 0; i < len; i++) {
    const k = ri(10);
    if (k < 3) s += decomposable[ri(decomposable.length)];
    else if (k < 8) s += pieceList[ri(pieceList.length)];
    else if (k < 9) s += String.fromCharCode([0x1100 + ri(19), 0x1161 + ri(21), 0x11a7 + ri(28), 0xac00 + ri(11172)][ri(4)]);
    else s += String.fromCharCode(0x300 + ri(0x70));
  }
  for (const f of FORMS) run(f + " stress", (mine) => m("normalize")(mine, s, f));
}
count("normalization stress strings x 4 forms", NNORM);

// ------------------------------------------------- localeCompare (ASCII)
function asciiString() {
  const len = ri(8);
  const alph = ["abcAB", "aAbB-_ .,", "abcxyzABCXYZ0123456789", " !\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~", "\u0000\u0001\t\n\r\u001f\u007f aA"][ri(5)];
  let s = "";
  for (let i = 0; i < len; i++) s += ri(6) === 0 ? String.fromCharCode(ri(128)) : alph[ri(alph.length)];
  return s;
}
const NCOLL = 150000;
for (let t = 0; t < NCOLL; t++) {
  const a = asciiString(), b = ri(3) === 0 ? a.toUpperCase() : ri(3) === 0 ? a + asciiString() : asciiString();
  run("localeCompare", (mine) => m("localeCompare")(mine, a, b));
}
for (let a = 0; a < 128; a++)
  for (let b = 0; b < 128; b++) {
    const x = String.fromCharCode(a), y = String.fromCharCode(b);
    run("localeCompare pair", (mine) => m("localeCompare")(mine, x, y));
    run("localeCompare pair", (mine) => m("localeCompare")(mine, "a" + x + "b", "a" + y + "B"));
  }
count("ASCII localeCompare random pairs", NCOLL);
count("ASCII localeCompare all char pairs x2", 128 * 128);

// ----------------------------------------------------------- edge cases
const edges = [
  ["toUpperCase", "ß"], ["toUpperCase", "ŉ"], ["toUpperCase", "ǰ"], ["toUpperCase", "ﬀﬃﬆ"], ["toLowerCase", "İ"],
  ["toUpperCase", "𐐨𐐩"], ["toLowerCase", "𐐀𐐁"], ["toLowerCase", "ΟΔΥΣΣΕΥΣ"], ["toLowerCase", "Σ"], ["toLowerCase", "AΣ"],
  ["toLowerCase", "AΣb"], ["toLowerCase", "A.Σ"], ["toLowerCase", "AΣ."], ["toLowerCase", "AΣ.b"], ["toLowerCase", "AͅΣ"],
  ["toLowerCase", "\ud801Σ"], ["toLowerCase", "𐐀Σ"], ["toLowerCase", "AΣ𐐀"], ["toLowerCase", "\ud800\ud801"], ["toUpperCase", "\udc00a\ud800"],
  ["toUpperCase", "ΐ"], ["toUpperCase", "ᾳ"], ["toUpperCase", "և"], ["toUpperCase", "ǅ"], ["toLowerCase", "ǅ"],
];
for (const [k, s] of edges) run(k + " edge", (mine) => m(k)(mine, s));
for (const [s, f] of [["a", "nfc"], ["a", ""], ["a", null], ["a", "NFC "], ["ẛ̣", "NFKC"], ["Å", undefined], ["", "NFD"]])
  run("normalize edge", (mine) => m("normalize")(mine, s, f));
for (const args of [[], [65], [0x10ffff], [0x110000], [-1], [1.5], [NaN], [Infinity], ["65"], [-0], [65, 0x1f600, 0xd800], [null], [undefined], [true], [[66]]])
  run("fromCodePoint edge", (mine) => (mine ? GS.fromCodePoint : nativeFromCodePoint)(...args));
for (const args of [[5], [5, "ab"], [5, ""], [-3], [NaN], [Infinity], [2 ** 29], [3.7, "xy"], ["6", 0], [6, null], [6, undefined]])
  for (const k of ["padStart", "padEnd"]) run(k + " edge", (mine) => m(k)(mine, "abc", ...args));
for (const i of [undefined, null, NaN, -0, 0.5, -0.5, -1, -3, -4, 2, 3, Infinity, -Infinity, "1", "x"])
  for (const k of ["at", "codePointAt"]) for (const s of ["a😀b", ""]) run(k + " edge", (mine) => m(k)(mine, s, i));
for (const k of ["toUpperCase", "trim", "padStart", "at", "normalize", "codePointAt", "isWellFormed", "localeCompare"])
  for (const t of [null, undefined]) run(k + " this", (mine) => (mine ? SP : N)[k].call(t));
run("toUpperCase number this", (mine) => (mine ? SP : N).toUpperCase.call(12));
run("toLocaleUpperCase en-US", (mine) => m("toLocaleUpperCase")(mine, "straße ǰ", "en-US"));
run("toLocaleLowerCase en", (mine) => m("toLocaleLowerCase")(mine, "İΣ", ["en"]));
run("trimLeft identity", (mine) => (mine ? SP : N).trimLeft === (mine ? SP : N).trimStart);
run("trimRight identity", (mine) => (mine ? SP : N).trimRight === (mine ? SP : N).trimEnd);

for (const [k, v] of Object.entries(counts)) console.log(String(v).padStart(8), k);
console.log(`${checks} checks, ${fails} mismatches`, fails ? JSON.stringify(failsBy) : "");
process.exit(fails ? 1 : 0);
