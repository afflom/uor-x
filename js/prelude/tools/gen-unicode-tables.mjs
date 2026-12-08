// Generate prelude/lib/unicode-tables.js from node itself (node 22, V8 + ICU).
// Every table is derived by probing node's own String methods over all code
// points; nothing is read from the Unicode Character Database files.
//   node prelude/tools/gen-unicode-tables.mjs
// The output file defines one global, __unicode_data, whose fields are
// functions returning texts, decoded lazily by prelude/lib/unicode.js (load
// the tables file first, then unicode.js). A table's text is built only when
// it is decoded, and in the uor-x library it is its own body, loaded only by
// a run that decodes it.
//
// Chunks: a table of records keyed by code point (all but collate) is its
// records cut into chunks, and its function returns an array: the first key
// of each chunk (as gaps), then each chunk's text. A lookup decodes the
// starts and the one chunk its key falls in, the first time it reaches it,
// so a run decodes what it looks up, not the whole table (the lookup itself
// is a native binary search, __lastAtMost).
//
// The starts are decimal numerals separated by SEP, which unicode.js splits
// with String.prototype.split (a native) and reads each with ToNumber. A
// chunk's text is its numbers as UTF-16 code units, which unicode.js reads
// all at once with __codeUnits (a native), so decoding a chunk runs no
// JavaScript per record: the count n of its records, their keys less its
// first key, then the table's columns (see each table). A number n is the
// unit BIAS + n, below END: U+3400 to U+9FFF are CJK ideographs and the
// Yijing hexagrams, starters without decompositions, so a text of them is
// one NFC leaves as it is (LexLean's sources are NFC) and well-formed. A
// code point is two numbers, its quotient and remainder by the span of
// numbers (halves). No text is scanned in JavaScript.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, "../lib/unicode-tables.js");

const SEP = ","; // unicode.js's __unicode_SEP
// a number, then the separator; a text drops its last separator (ended)
function num(n) {
  if (!Number.isInteger(n)) throw new Error("bad number " + n);
  return String(n) + SEP;
}
const ended = (t) => t.slice(0, -SEP.length);

const MAX = 0x10ffff; // the last code point (Unicode 2.4)
const BIAS = 0x3400, END = 0xa000; // unicode.js's __unicode_BIAS and __unicode_SPAN
const SPAN = END - BIAS;
const str = (c) => String.fromCodePoint(c);
const cps = (s) => Array.from(s, (ch) => ch.codePointAt(0));
const isSur = (c) => c >= 0xd800 && c <= 0xdfff;

// A table of records (in the order of their keys) in chunks of units: the
// gaps between the chunks' first keys, then each chunk's text, its numbers
// the count of its records, their keys less its first key, then what columns
// gives for its records and that key. A chunk takes records while each of
// its numbers is below SPAN and it holds at most size numbers, size the
// square root of the table's numbers times UNITS_PER_NUMBER: a chunk's units
// are read natively, about that many for the cost of one decimal number the
// starts are read as, so both costs are alike.
const UNITS_PER_NUMBER = 50;
function unitChunked(records, keyOf, columns) {
  const numbersOf = (chunk) => {
    const base = keyOf(chunk[0]);
    return [chunk.length, ...chunk.map((r) => keyOf(r) - base), ...columns(chunk, base)];
  };
  const size = Math.sqrt(numbersOf(records).length * UNITS_PER_NUMBER);
  const fits = (chunk) => {
    const numbers = numbersOf(chunk);
    return numbers.length <= size && numbers.every((n) => Number.isInteger(n) && n >= 0 && n < SPAN);
  };
  const chunks = [];
  for (const r of records) {
    const last = chunks[chunks.length - 1];
    if (last && fits([...last, r])) last.push(r);
    else {
      if (!fits([r])) throw new Error("a record past the numbers a chunk holds at " + keyOf(r).toString(16));
      chunks.push([r]);
    }
  }
  let starts = "", prev = 0;
  for (const chunk of chunks) {
    starts += num(keyOf(chunk[0]) - prev);
    prev = keyOf(chunk[0]);
  }
  const texts = chunks.map((chunk) => String.fromCharCode(...numbersOf(chunk).map((n) => BIAS + n)));
  for (const t of texts) if (t.normalize("NFC") !== t) throw new Error("a chunk's text is not NFC");
  return [ended(starts), ...texts];
}
// a code point as two numbers, its quotient and remainder by SPAN
const halves = (c) => [Math.floor(c / SPAN), c % SPAN];

// -------------------------------------------------------- case mapping --
// single-code-point results become runs (start, count, stride, delta);
// longer results are listed explicitly.
function caseTable(method) {
  const singles = [], multi = [];
  for (let c = 0; c <= MAX; c++) {
    if (isSur(c)) continue;
    const r = str(c)[method]();
    const rc = cps(r);
    if (rc.length === 1 && rc[0] === c) continue;
    if (rc.length === 1) singles.push([c, rc[0] - c]);
    else multi.push([c, rc]);
  }
  // runs: consecutive entries with the same delta and a constant stride 1 or 2
  const runs = [];
  for (const [c, d] of singles) {
    const r = runs[runs.length - 1];
    if (r && r.d === d && (r.n === 1 ? c - r.s <= 2 : c === r.s + r.n * r.k)) {
      if (r.n === 1) r.k = c - r.s;
      r.n++;
    } else runs.push({ s: c, n: 1, k: 1, d });
  }
  // runs: the runs' starts (the keys), then their last code points (less
  // the chunk's first key), their strides, and the code point each start
  // maps to (halves)
  const runsOf = (rs, base) => [...rs.map((r) => r.s + (r.n - 1) * r.k - base), ...rs.map((r) => r.k), ...rs.flatMap((r) => halves(r.s + r.d))];
  return { runs: unitChunked(runs, (r) => r.s, runsOf), multi: textTable(new Map(multi)),
    nSingles: singles.length, nRuns: runs.length, nMulti: multi.length };
}

// ranges of code points satisfying pred: (gap, length) pairs
function rangeTable(lo, hi, pred) {
  const ranges = [];
  for (let c = lo; c <= hi; c++) {
    if (!pred(c)) continue;
    let e = c;
    while (e + 1 <= hi && pred(e + 1)) e++;
    ranges.push([c, e]);
    c = e;
  }
  // the ranges' starts (the keys), then their last code points (less the
  // chunk's first key)
  return { s: unitChunked(ranges, ([c]) => c, (rs, base) => rs.map(([, e]) => e - base)), n: ranges.length };
}

// Final_Sigma context classes, as ICU applies them: a code point is
// case-ignorable if "A" c "Σ" still ends in final sigma but c "Σ" alone does
// not; it is cased (and not ignorable) if c "Σ" ends in final sigma.
const SIG = "Σ";
const endsFinal = (s) => s.toLowerCase().endsWith("ς");
const cased = (c) => !isSur(c) && endsFinal(str(c) + SIG);
const ignorable = (c) => !isSur(c) && !cased(c) && endsFinal("A" + str(c) + SIG);

// ------------------------------------------------------- whitespace --
const isWS = (c) => !isSur(c) && str(c).trim() === "";

// ---------------------------------------------------- normalization --
const isHangulSyl = (c) => c >= 0xac00 && c <= 0xd7a3;
const nfd = new Map(), nfkd = new Map();
const stable = []; // code points with NFD(c) == c
for (let c = 0; c <= MAX; c++) {
  if (isSur(c)) continue;
  const s = str(c);
  const d = s.normalize("NFD"), kd = s.normalize("NFKD");
  if (!isHangulSyl(c)) {
    if (d !== s) nfd.set(c, cps(d));
    if (kd !== d) nfkd.set(c, cps(kd));
  }
  if (d === s) stable.push(c);
}

// canonical combining classes, as ranks: the order of classes is recovered
// from canonical reordering (a b -> b a iff ccc(a) > ccc(b) > 0)
const R1 = "̴", R240 = "ͅ";
const marks = stable.filter((c) => {
  const s = str(c);
  return (s + R1).normalize("NFD") === R1 + s || (R240 + s).normalize("NFD") === s + R240;
});
function cmpMark(a, b) {
  const A = str(a), B = str(b);
  if ((A + B).normalize("NFD") === B + A) return 1;
  if ((B + A).normalize("NFD") === A + B) return -1;
  return 0;
}
const sortedMarks = marks.slice().sort((a, b) => cmpMark(a, b) || a - b);
const rank = new Map();
let r = 0;
for (let i = 0; i < sortedMarks.length; i++) {
  if (i === 0 || cmpMark(sortedMarks[i - 1], sortedMarks[i]) !== 0) r++;
  rank.set(sortedMarks[i], r);
}
// check the ranks are a consistent total preorder
for (let i = 0; i < sortedMarks.length; i++)
  for (let j = i + 1; j < sortedMarks.length; j++) {
    const a = sortedMarks[i], b = sortedMarks[j];
    const want = Math.sign(rank.get(a) - rank.get(b));
    if (cmpMark(a, b) !== want) throw new Error("ccc order inconsistent " + a.toString(16) + " " + b.toString(16));
  }
const nRanks = r;
// runs of marks of one rank: gap, length, rank
const cccRunList = [];
{
  const ms = marks.slice().sort((a, b) => a - b);
  for (let i = 0; i < ms.length; ) {
    let j = i;
    while (j + 1 < ms.length && ms[j + 1] === ms[j] + 1 && rank.get(ms[j + 1]) === rank.get(ms[i])) j++;
    cccRunList.push([ms[i], ms[j], rank.get(ms[i])]);
    i = j + 1;
  }
}
const cccRuns = cccRunList.length;
// the runs' starts (the keys), then their last code points (less the chunk's
// first key) and their ranks
const cccOut = unitChunked(cccRunList, ([c]) => c, (rs, base) => [...rs.map(([, e]) => e - base), ...rs.map(([, , k]) => k)]);

// a map from code points to sequences of them (decompositions, case
// mappings of more than one code point): the code points (the keys), then
// n + 1 bounds, where in the chunk's numbers each one's sequence starts and
// where the last ends, then the sequences' code points (halves)
function textTable(map) {
  const keys = [...map.keys()].sort((a, b) => a - b);
  return unitChunked(keys, (c) => c, (cs) => {
    const texts = cs.map((c) => map.get(c).flatMap(halves));
    const bounds = [], first = 1 + cs.length + cs.length + 1;
    let at = first;
    for (const t of texts) {
      bounds.push(at);
      at += t.length;
    }
    bounds.push(at);
    return [...bounds, ...texts.flat()];
  });
}

// primary composites and their pairs: c is a primary composite if it is
// NFC-stable and canonically decomposes; its pair (f, m) satisfies
// NFC(f m) == c with f a single NFC code point.
const pairs = [];
for (const [c, d] of nfd) {
  const s = str(c);
  if (s.normalize("NFC") !== s || d.length < 2) continue;
  let found = null;
  for (let k = d.length - 1; k >= 1 && !found; k--) {
    const rest = d.slice(0, k).concat(d.slice(k + 1));
    const f = cps(String.fromCodePoint(...rest).normalize("NFC"));
    if (f.length !== 1) continue;
    if ((str(f[0]) + str(d[k])).normalize("NFC") === s) found = [f[0], d[k]];
  }
  if (!found) throw new Error("no pair for " + c.toString(16));
  pairs.push([c, found[0], found[1]]);
}
// keyed by the first code point f: the firsts (the keys), then n + 1 bounds,
// where in the chunk's numbers each first's pairs start and where the last
// ends, then each pair: the second m and the composite c (halves)
const firsts = new Map();
for (const [c, f, m] of pairs) {
  if (!firsts.has(f)) firsts.set(f, []);
  firsts.get(f).push([m, c]);
}
const pairOut = unitChunked([...firsts.keys()].sort((a, b) => a - b), (f) => f, (fs, base) => {
  const bounds = [], first = 1 + fs.length + fs.length + 1;
  let at = first;
  for (const f of fs) {
    bounds.push(at);
    at += 2 * 2 * firsts.get(f).length;
  }
  bounds.push(at);
  return [...bounds, ...fs.flatMap((f) => firsts.get(f).flatMap(([m, c]) => [...halves(m), ...halves(c)]))];
});

// ----------------------------------------------- ASCII collation --
// each ASCII code unit: primary class (0 = ignorable) and tertiary (0, 1)
const col = new Intl.Collator();
const base = new Intl.Collator(undefined, { sensitivity: "base" });
const ASCII_LIMIT = 0x80; // ASCII is a 7-bit code
const ascii = [];
for (let c = 0; c < ASCII_LIMIT; c++) ascii.push(c);
const ign = (c) => col.compare(String.fromCharCode(c), "") === 0;
const nonIgn = ascii.filter((c) => !ign(c));
nonIgn.sort((a, b) => base.compare(String.fromCharCode(a), String.fromCharCode(b)) || col.compare(String.fromCharCode(a), String.fromCharCode(b)));
const prim = new Array(ASCII_LIMIT).fill(0), tert = new Array(ASCII_LIMIT).fill(0);
{
  let p = 0;
  for (let i = 0; i < nonIgn.length; i++) {
    const c = nonIgn[i];
    if (i === 0 || base.compare(String.fromCharCode(nonIgn[i - 1]), String.fromCharCode(c)) !== 0) p++;
    prim[c] = p;
  }
  // tertiary: within a primary class, rank by full comparison
  for (let i = 0; i < nonIgn.length; i++) {
    const c = nonIgn[i];
    let t = 0;
    for (let j = 0; j < i; j++) {
      const d = nonIgn[j];
      if (prim[d] === prim[c] && col.compare(String.fromCharCode(d), String.fromCharCode(c)) < 0) t++;
    }
    tert[c] = t;
  }
}
// two units per code, each its weight offset by COLLATE_ZERO (unicode.js's
// __unicode_COLLATE_ZERO), read with __codeUnits
const COLLATE_ZERO = "0".charCodeAt(0);
let collOut = "";
for (let c = 0; c < ASCII_LIMIT; c++) collOut += String.fromCharCode(COLLATE_ZERO + prim[c], COLLATE_ZERO + tert[c]);
if ([...collOut].some((ch) => isSur(ch.charCodeAt(0)))) throw new Error("a collation weight is past the code units a text holds");

// ------------------------------------------------------------ write --
const upper = caseTable("toUpperCase"), lower = caseTable("toLowerCase");
const casedT = rangeTable(0, MAX, cased), ignT = rangeTable(0, MAX, ignorable);
const wsT = rangeTable(0, MAX, isWS);
const nfdOut = textTable(nfd), nfkdOut = textTable(nfkd);

const fields = {
  upper: upper.runs, upperMulti: upper.multi, lower: lower.runs, lowerMulti: lower.multi,
  cased: casedT.s, ignorable: ignT.s, space: wsT.s,
  ccc: cccOut, nfd: nfdOut, nfkd: nfkdOut, compose: pairOut, collate: collOut,
};
// a text as a JavaScript string literal of printable ASCII: any other unit
// as its \\u escape
const PRINTABLE = [" ".charCodeAt(0), "~".charCodeAt(0)];
const HEX = 16, ESCAPE_DIGITS = 4;
const quote = (t) => '"' + Array.from({ length: t.length }, (_, i) => {
  const ch = t[i], u = t.charCodeAt(i);
  if (ch === '"' || ch === "\\") return "\\" + ch;
  return u >= PRINTABLE[0] && u <= PRINTABLE[1] ? ch : "\\u" + u.toString(HEX).padStart(ESCAPE_DIGITS, "0");
}).join("") + '"';
let text = `// GENERATED by prelude/tools/gen-unicode-tables.mjs from node ${process.version}
// (ICU ${process.versions.icu}, Unicode ${process.versions.unicode}). Do not edit.
// Load before prelude/lib/unicode.js. Encoding: see the generator.
// upper/lower: case runs (${upper.nRuns}/${lower.nRuns} runs for ${upper.nSingles}/${lower.nSingles} code points),
// upperMulti/lowerMulti: ${upper.nMulti}/${lower.nMulti} multi-code-point results,
// cased/ignorable: Final_Sigma classes (${casedT.n}/${ignT.n} ranges), space: ${wsT.n} ranges,
// ccc: ${cccRuns} runs over ${marks.length} marks in ${nRanks} class ranks,
// nfd/nfkd: ${nfd.size}/${nfkd.size} decompositions, compose: ${pairs.length} pairs,
// collate: ASCII primary and tertiary weights, as units.
var __unicode_data = {
`;
const keys = Object.keys(fields);
keys.forEach((k, i) => {
  const value = Array.isArray(fields[k]) ? `[\n    ${fields[k].map(quote).join(",\n    ")},\n  ]` : quote(fields[k]);
  text += `  ${k}: function () { return ${value}; }${i < keys.length - 1 ? "," : ""}\n`;
});
text += "};\n";
fs.writeFileSync(OUT, text);
const width = Math.max(...keys.map((k) => k.length));
const sizes = (t) => (Array.isArray(t) ? `${t.slice(1).join("").length} (${t.slice(1).map(quote).join("").length} written) in ${t.length - 1} chunks` : t.length);
for (const k of keys) console.log(k.padEnd(width), sizes(fields[k]));
console.log("total file bytes", Buffer.byteLength(text));
