// Generate prelude/lib/unicode-tables.js from node itself (node 22, V8 + ICU).
// Every table is derived by probing node's own String methods over all code
// points; nothing is read from the Unicode Character Database files.
//   node prelude/tests/gen-unicode-tables.mjs
// The output file defines one global, __unicode_data, whose fields are
// functions returning compact strings, decoded lazily by
// prelude/lib/unicode.js (load the tables file first, then unicode.js). A
// table's text is built only when it is decoded, and in the uor-x library it
// is its own body, loaded only by a run that decodes it.
//
// Number encoding: the alphabet ALPH is printable ASCII past the quote
// ('#' to '~') without the backslash, so a table is a JS string literal with
// nothing to escape. A digit is a glyph's place in it; half the glyphs end a
// number and the other half continue it (more digits follow), so numbers are
// written in base BASE, half the alphabet. Signed numbers are zigzag encoded
// (0, -1, 1, -2, ... -> 0, 1, 2, 3, ...).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, "../lib/unicode-tables.js");

let ALPH = "";
for (let c = "#".charCodeAt(0); c <= "~".charCodeAt(0); c++) if (c !== "\\".charCodeAt(0)) ALPH += String.fromCharCode(c);
const BASE = Math.floor(ALPH.length / 2);

function num(n) {
  if (!(Number.isInteger(n) && n >= 0)) throw new Error("bad number " + n);
  const digits = [];
  do { digits.unshift(n % BASE); n = Math.floor(n / BASE); } while (n > 0);
  let s = "";
  for (let i = 0; i < digits.length; i++) s += ALPH[i === digits.length - 1 ? digits[i] : BASE + digits[i]];
  return s;
}
const zz = (n) => (n >= 0 ? 2 * n : -2 * n - 1);
const snum = (n) => num(zz(n));

const MAX = 0x10ffff; // the last code point (Unicode 2.4)
const str = (c) => String.fromCodePoint(c);
const cps = (s) => Array.from(s, (ch) => ch.codePointAt(0));
const isSur = (c) => c >= 0xd800 && c <= 0xdfff;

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
  let out = "", prev = 0;
  for (const r of runs) {
    out += num(r.s - prev) + num(r.n * 2 + (r.k - 1)) + snum(r.d);
    prev = r.s + (r.n - 1) * r.k + 1;
  }
  let mout = "";
  prev = 0;
  for (const [c, rc] of multi) {
    mout += num(c - prev) + num(rc.length);
    for (const x of rc) mout += snum(x - c);
    prev = c + 1;
  }
  return { runs: out, multi: mout, nSingles: singles.length, nRuns: runs.length, nMulti: multi.length };
}

// ranges of code points satisfying pred: (gap, length) pairs
function rangeTable(lo, hi, pred) {
  let out = "", prev = 0, n = 0;
  for (let c = lo; c <= hi; c++) {
    if (!pred(c)) continue;
    let e = c;
    while (e + 1 <= hi && pred(e + 1)) e++;
    out += num(c - prev) + num(e - c + 1);
    prev = e + 1; n++;
    c = e;
  }
  return { s: out, n };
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
let cccOut = "", prev = 0, cccRuns = 0;
{
  const ms = marks.slice().sort((a, b) => a - b);
  for (let i = 0; i < ms.length; ) {
    let j = i;
    while (j + 1 < ms.length && ms[j + 1] === ms[j] + 1 && rank.get(ms[j + 1]) === rank.get(ms[i])) j++;
    cccOut += num(ms[i] - prev) + num(j - i + 1) + num(rank.get(ms[i]));
    prev = ms[j] + 1; cccRuns++;
    i = j + 1;
  }
}

// decomposition maps: record = gap, L, then L column deltas (each element
// relative to the same column of the previous record, else to the code
// point); L = 0 is a run: count, delta (count consecutive code points each
// mapping to cp + delta).
function seqTable(map) {
  const keys = [...map.keys()].sort((a, b) => a - b);
  let out = "", prev = 0, prevSeq = [];
  for (let i = 0; i < keys.length; ) {
    const c = keys[i], s = map.get(c);
    if (s.length === 1) {
      let j = i;
      while (j + 1 < keys.length && keys[j + 1] === keys[j] + 1 && map.get(keys[j + 1]).length === 1 &&
        map.get(keys[j + 1])[0] - keys[j + 1] === s[0] - c) j++;
      if (j > i) {
        out += num(c - prev) + num(0) + num(j - i + 1) + snum(s[0] - c);
        prev = keys[j] + 1; prevSeq = [map.get(keys[j])[0]];
        i = j + 1;
        continue;
      }
    }
    out += num(c - prev) + num(s.length);
    for (let k = 0; k < s.length; k++) out += snum(s[k] - (k < prevSeq.length ? prevSeq[k] : c));
    prev = c + 1; prevSeq = s;
    i++;
  }
  return out;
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
pairs.sort((a, b) => a[0] - b[0]);
let pairOut = "";
{
  let pc = 0, pf = 0, pm = 0;
  for (const [c, f, m] of pairs) {
    pairOut += num(c - pc) + snum(f - pf) + snum(m - pm);
    pc = c + 1; pf = f; pm = m;
  }
}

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
let collOut = "";
for (let c = 0; c < ASCII_LIMIT; c++) collOut += num(prim[c]) + num(tert[c]);

// ------------------------------------------------------------ write --
const upper = caseTable("toUpperCase"), lower = caseTable("toLowerCase");
const casedT = rangeTable(0, MAX, cased), ignT = rangeTable(0, MAX, ignorable);
const wsT = rangeTable(0, MAX, isWS);
const nfdOut = seqTable(nfd), nfkdOut = seqTable(nfkd);

const fields = {
  upper: upper.runs, upperMulti: upper.multi, lower: lower.runs, lowerMulti: lower.multi,
  cased: casedT.s, ignorable: ignT.s, space: wsT.s,
  ccc: cccOut, nfd: nfdOut, nfkd: nfkdOut, compose: pairOut, collate: collOut,
};
let text = `// GENERATED by prelude/tests/gen-unicode-tables.mjs from node ${process.version}
// (ICU ${process.versions.icu}, Unicode ${process.versions.unicode}). Do not edit.
// Load before prelude/lib/unicode.js. Encoding: see the generator.
// upper/lower: case runs (${upper.nRuns}/${lower.nRuns} runs for ${upper.nSingles}/${lower.nSingles} code points),
// upperMulti/lowerMulti: ${upper.nMulti}/${lower.nMulti} multi-code-point results,
// cased/ignorable: Final_Sigma classes (${casedT.n}/${ignT.n} ranges), space: ${wsT.n} ranges,
// ccc: ${cccRuns} runs over ${marks.length} marks in ${nRanks} class ranks,
// nfd/nfkd: ${nfd.size}/${nfkd.size} decompositions, compose: ${pairs.length} pairs,
// collate: ASCII primary and tertiary weights.
var __unicode_data = {
`;
const keys = Object.keys(fields);
keys.forEach((k, i) => {
  text += `  ${k}: function () { return ${JSON.stringify(fields[k])}; }${i < keys.length - 1 ? "," : ""}\n`;
});
text += "};\n";
fs.writeFileSync(OUT, text);
const width = Math.max(...keys.map((k) => k.length));
for (const k of keys) console.log(k.padEnd(width), fields[k].length);
console.log("total file bytes", Buffer.byteLength(text));
