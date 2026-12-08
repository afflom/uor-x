// Generate prelude/lib/unicode-tables.js from node itself (node 22, V8 + ICU).
// Every table is derived by probing node's own String methods over all code
// points; nothing is read from the Unicode Character Database files.
//   node prelude/tools/gen-unicode-tables.mjs
// The output file defines one global, __unicode_data, whose fields are
// functions returning compact strings, decoded lazily by
// prelude/lib/unicode.js (load the tables file first, then unicode.js). A
// table's text is built only when it is decoded, and in the uor-x library it
// is its own body, loaded only by a run that decodes it.
//
// Chunks: a table of records keyed by code point (all but collate) is its
// records cut into chunks, and its function returns an array: the first key
// of each chunk (as gaps), then each chunk's text. A lookup decodes the
// starts and the one chunk its key falls in, the first time it reaches it,
// so a run decodes what it looks up, not the whole table. That is the
// starts' numbers and one chunk's records, least when both are the square
// root of the records' number: the size of a chunk. Each chunk is encoded
// on its own (gaps and deltas from zero), so a chunk decodes as a whole
// table does.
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

// a table of records (in the order of their keys) as chunks: the gaps
// between the chunks' first keys, then each chunk as encode writes it
function chunked(records, keyOf, encode) {
  const size = Math.ceil(Math.sqrt(records.length));
  const chunks = [];
  for (let i = 0; i < records.length; i += size) chunks.push(records.slice(i, i + size));
  let starts = "", prev = 0;
  for (const chunk of chunks) {
    starts += num(keyOf(chunk[0]) - prev);
    prev = keyOf(chunk[0]);
  }
  return [starts, ...chunks.map(encode)];
}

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
  const runsOf = (rs) => {
    let out = "", prev = 0;
    for (const r of rs) {
      out += num(r.s - prev) + num(r.n * 2 + (r.k - 1)) + snum(r.d);
      prev = r.s + (r.n - 1) * r.k + 1;
    }
    return out;
  };
  const multiOf = (ms) => {
    let out = "", prev = 0;
    for (const [c, rc] of ms) {
      out += num(c - prev) + num(rc.length);
      for (const x of rc) out += snum(x - c);
      prev = c + 1;
    }
    return out;
  };
  return { runs: chunked(runs, (r) => r.s, runsOf), multi: chunked(multi, ([c]) => c, multiOf),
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
  const rangesOf = (rs) => {
    let out = "", prev = 0;
    for (const [c, e] of rs) {
      out += num(c - prev) + num(e - c + 1);
      prev = e + 1;
    }
    return out;
  };
  return { s: chunked(ranges, ([c]) => c, rangesOf), n: ranges.length };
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
const cccOut = chunked(cccRunList, ([c]) => c, (rs) => {
  let out = "", prev = 0;
  for (const [c, e, k] of rs) {
    out += num(c - prev) + num(e - c + 1) + num(k);
    prev = e + 1;
  }
  return out;
});

// decomposition maps: record = gap, L, then L column deltas (each element
// relative to the same column of the previous record, else to the code
// point); L = 0 is a run: count, delta (count consecutive code points each
// mapping to cp + delta).
function seqTable(map) {
  const keys = [...map.keys()].sort((a, b) => a - b);
  // records: a run { c, n, d } or one sequence { c, seq }
  const records = [];
  for (let i = 0; i < keys.length; ) {
    const c = keys[i], s = map.get(c);
    if (s.length === 1) {
      let j = i;
      while (j + 1 < keys.length && keys[j + 1] === keys[j] + 1 && map.get(keys[j + 1]).length === 1 &&
        map.get(keys[j + 1])[0] - keys[j + 1] === s[0] - c) j++;
      if (j > i) {
        records.push({ c, n: j - i + 1, d: s[0] - c });
        i = j + 1;
        continue;
      }
    }
    records.push({ c, seq: s });
    i++;
  }
  return chunked(records, (r) => r.c, (rs) => {
    let out = "", prev = 0, prevSeq = [];
    for (const { c, n, d, seq } of rs) {
      if (seq === undefined) {
        out += num(c - prev) + num(0) + num(n) + snum(d);
        prev = c + n; prevSeq = [c + n - 1 + d];
        continue;
      }
      out += num(c - prev) + num(seq.length);
      for (let k = 0; k < seq.length; k++) out += snum(seq[k] - (k < prevSeq.length ? prevSeq[k] : c));
      prev = c + 1; prevSeq = seq;
    }
    return out;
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
// keyed by the pair, one number: f * CODE_POINTS + m; record = f's gap,
// m's and c's deltas
const CODE_POINTS = MAX + 1;
const pairKey = ([, f, m]) => f * CODE_POINTS + m;
pairs.sort((a, b) => pairKey(a) - pairKey(b));
const pairOut = chunked(pairs, pairKey, (ps) => {
  let out = "", pc = 0, pf = 0, pm = 0;
  for (const [c, f, m] of ps) {
    out += num(f - pf) + snum(m - pm) + snum(c - pc);
    pc = c; pf = f; pm = m;
  }
  return out;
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
let text = `// GENERATED by prelude/tools/gen-unicode-tables.mjs from node ${process.version}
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
  const value = Array.isArray(fields[k]) ? `[\n    ${fields[k].map((t) => JSON.stringify(t)).join(",\n    ")},\n  ]` : JSON.stringify(fields[k]);
  text += `  ${k}: function () { return ${value}; }${i < keys.length - 1 ? "," : ""}\n`;
});
text += "};\n";
fs.writeFileSync(OUT, text);
const width = Math.max(...keys.map((k) => k.length));
const sizes = (t) => (Array.isArray(t) ? `${t.slice(1).join("").length} in ${t.length - 1} chunks` : t.length);
for (const k of keys) console.log(k.padEnd(width), sizes(fields[k]));
console.log("total file bytes", Buffer.byteLength(text));
