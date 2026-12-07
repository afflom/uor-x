// Generates the Unicode tables of prelude/lib/regexp.js from node's own
// RegExp engine (node 22, V8), and writes them into the library between the
// markers "@generated-tables-begin" and "@generated-tables-end".
//   node prelude/tests/gen-regexp-tables.mjs
//
// 1. Case-insensitive equivalence classes, as node matches them: for the
//    non-unicode mode over code units (/x/i), and for the unicode mode over
//    code points (/x/ui, simple case folding). Candidates come from
//    toUpperCase/toLowerCase; every class is then checked and split by
//    node's own matching, and every code unit/point outside the candidates
//    is checked to match no candidate.
// 2. Unicode property escapes (\p{...}) for the unicode mode: every general
//    category, every script (Script and Script_Extensions) and the binary
//    properties of ECMA-262 table 67, each as a list of code point ranges
//    read off node's /\p{...}/u.
//
// Encoding (decoded lazily by the library): a list of non-negative integers,
// each written in base 32, most significant digit first; non-final digits
// come from CONT and the final digit from FIN.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.join(here, "../lib/regexp.js");
const FIN = "0123456789abcdefghijklmnopqrstuv";
const CONT = "ABCDEFGHIJKLMNOPQRSTUVWXYZ()*+-.";

function enc(n) {
  if (n < 0 || !Number.isInteger(n)) throw new Error("enc " + n);
  let s = FIN[n % 32];
  n = Math.floor(n / 32);
  while (n > 0) { s = CONT[n % 32] + s; n = Math.floor(n / 32); }
  return s;
}
const esc = (c) => "\\u{" + c.toString(16) + "}";

// ------------------------------------------------------------ case classes --

function caseClasses(unicode) {
  const max = unicode ? 0x10ffff : 0xffff;
  const flags = unicode ? "ui" : "i";
  const str = (c) => (unicode ? String.fromCodePoint(c) : String.fromCharCode(c));
  const single = (s) => (unicode ? ([...s].length === 1 ? s.codePointAt(0) : -1) : s.length === 1 ? s.charCodeAt(0) : -1);
  const parent = new Map();
  const find = (a) => { while (parent.get(a) !== a) a = parent.get(a); return a; };
  const add = (a) => { if (!parent.has(a)) parent.set(a, a); };
  const union = (a, b) => { add(a); add(b); const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const byString = new Map();
  for (let c = 0; c <= max; c++) {
    if (unicode && c >= 0xd800 && c <= 0xdfff) continue;
    const s = str(c);
    // characters with the same (possibly multi-character) mapping
    for (const t of ["U" + s.toUpperCase(), "L" + s.toLowerCase()]) {
      if (t.slice(1) === s) continue;
      add(c);
      if (byString.has(t)) union(c, byString.get(t));
      else byString.set(t, c);
    }
    for (const t of [s.toUpperCase(), s.toLowerCase(), s.toUpperCase().toLowerCase(), s.toLowerCase().toUpperCase()]) {
      const d = single(t);
      if (d >= 0 && d !== c) union(c, d);
    }
  }
  // components, then split them by node's matching
  const comps = new Map();
  for (const c of parent.keys()) { const r = find(c); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(c); }
  const classes = [];
  const pat = (c) => (unicode ? esc(c) : "\\u" + c.toString(16).padStart(4, "0"));
  for (const members of comps.values()) {
    members.sort((a, b) => a - b);
    const rest = members.slice();
    while (rest.length) {
      const a = rest[0];
      const re = new RegExp("^" + pat(a) + "$", flags);
      const cls = rest.filter((b) => re.test(str(b)));
      // check symmetry
      for (const b of cls) for (const d of cls) if (!new RegExp("^" + pat(b) + "$", flags).test(str(d))) throw new Error("not an equivalence " + b + " " + d);
      for (let i = rest.length - 1; i >= 0; i--) if (cls.includes(rest[i])) rest.splice(i, 1);
      if (cls.length > 1) classes.push(cls);
    }
  }
  // nothing outside the candidates matches a candidate (or anything else)
  const all = [...parent.keys()];
  const big = new RegExp("^[" + all.map(pat).join("") + "]$", flags);
  const inCand = new Set(all);
  let extra = 0;
  for (let c = 0; c <= max; c++) {
    if (inCand.has(c)) continue;
    if (big.test(str(c))) { extra++; console.error("extra " + c.toString(16)); }
  }
  if (extra) throw new Error("uncovered case-insensitive matches");
  classes.sort((x, y) => x[0] - y[0]);
  // encode: per class: delta of first member from previous first, count-2, then offsets from first
  let out = "", prev = 0;
  for (const cls of classes) {
    out += enc(cls[0] - prev) + enc(cls.length - 2);
    for (let i = 1; i < cls.length; i++) out += enc(cls[i] - cls[0]);
    prev = cls[0];
  }
  return { out, n: classes.length };
}

// -------------------------------------------------------------- properties --

const GC = {
  Lu: "Uppercase_Letter", Ll: "Lowercase_Letter", Lt: "Titlecase_Letter", Lm: "Modifier_Letter", Lo: "Other_Letter",
  Mn: "Nonspacing_Mark", Mc: "Spacing_Mark", Me: "Enclosing_Mark", Nd: "Decimal_Number", Nl: "Letter_Number",
  No: "Other_Number", Pc: "Connector_Punctuation", Pd: "Dash_Punctuation", Ps: "Open_Punctuation",
  Pe: "Close_Punctuation", Pi: "Initial_Punctuation", Pf: "Final_Punctuation", Po: "Other_Punctuation",
  Sm: "Math_Symbol", Sc: "Currency_Symbol", Sk: "Modifier_Symbol", So: "Other_Symbol", Zs: "Space_Separator",
  Zl: "Line_Separator", Zp: "Paragraph_Separator", Cc: "Control", Cf: "Format", Cs: "Surrogate", Co: "Private_Use",
  Cn: "Unassigned",
};
// composite categories: name, long name, extra alias, members
const GC_GROUPS = [
  ["L", "Letter", "", "Lu Ll Lt Lm Lo"], ["LC", "Cased_Letter", "", "Lu Ll Lt"], ["M", "Mark", "Combining_Mark", "Mn Mc Me"],
  ["N", "Number", "", "Nd Nl No"], ["P", "Punctuation", "punct", "Pc Pd Ps Pe Pi Pf Po"], ["S", "Symbol", "", "Sm Sc Sk So"],
  ["Z", "Separator", "", "Zs Zl Zp"], ["C", "Other", "", "Cc Cf Cs Co Cn"],
];
const GC_ALIAS = { Nd: "digit", Cc: "cntrl" };
const SCRIPTS = `Adlam Adlm Ahom Ahom Anatolian_Hieroglyphs Hluw Arabic Arab Armenian Armn Avestan Avst Balinese Bali Bamum Bamu
Bassa_Vah Bass Batak Batk Bengali Beng Bhaiksuki Bhks Bopomofo Bopo Brahmi Brah Braille Brai Buginese Bugi Buhid Buhd
Canadian_Aboriginal Cans Carian Cari Caucasian_Albanian Aghb Chakma Cakm Cham Cham Chorasmian Chrs Cherokee Cher Common Zyyy
Coptic Copt Cuneiform Xsux Cypriot Cprt Cypro_Minoan Cpmn Cyrillic Cyrl Deseret Dsrt Devanagari Deva Dives_Akuru Diak
Dogra Dogr Duployan Dupl Egyptian_Hieroglyphs Egyp Elbasan Elba Elymaic Elym Ethiopic Ethi Georgian Geor Glagolitic Glag
Gothic Goth Grantha Gran Greek Grek Gujarati Gujr Gunjala_Gondi Gong Gurmukhi Guru Han Hani Hangul Hang Hanifi_Rohingya Rohg
Hanunoo Hano Hatran Hatr Hebrew Hebr Hiragana Hira Imperial_Aramaic Armi Inherited Zinh Inscriptional_Pahlavi Phli
Inscriptional_Parthian Prti Javanese Java Kaithi Kthi Kannada Knda Katakana Kana Kawi Kawi Kayah_Li Kali Kharoshthi Khar
Khitan_Small_Script Kits Khmer Khmr Khojki Khoj Khudawadi Sind Lao Laoo Latin Latn Lepcha Lepc Limbu Limb Linear_A Lina
Linear_B Linb Lisu Lisu Lycian Lyci Lydian Lydi Mahajani Mahj Makasar Maka Malayalam Mlym Mandaic Mand Manichaean Mani
Marchen Marc Masaram_Gondi Gonm Medefaidrin Medf Meetei_Mayek Mtei Mende_Kikakui Mend Meroitic_Cursive Merc
Meroitic_Hieroglyphs Mero Miao Plrd Modi Modi Mongolian Mong Mro Mroo Multani Mult Myanmar Mymr Nabataean Nbat
Nag_Mundari Nagm Nandinagari Nand New_Tai_Lue Talu Newa Newa Nko Nkoo Nushu Nshu Nyiakeng_Puachue_Hmong Hmnp Ogham Ogam
Ol_Chiki Olck Old_Hungarian Hung Old_Italic Ital Old_North_Arabian Narb Old_Permic Perm Old_Persian Xpeo Old_Sogdian Sogo
Old_South_Arabian Sarb Old_Turkic Orkh Old_Uyghur Ougr Oriya Orya Osage Osge Osmanya Osma Pahawh_Hmong Hmng Palmyrene Palm
Pau_Cin_Hau Pauc Phags_Pa Phag Phoenician Phnx Psalter_Pahlavi Phlp Rejang Rjng Runic Runr Samaritan Samr Saurashtra Saur
Sharada Shrd Shavian Shaw Siddham Sidd SignWriting Sgnw Sinhala Sinh Sogdian Sogd Sora_Sompeng Sora Soyombo Soyo
Sundanese Sund Syloti_Nagri Sylo Syriac Syrc Tagalog Tglg Tagbanwa Tagb Tai_Le Tale Tai_Tham Lana Tai_Viet Tavt Takri Takr
Tamil Taml Tangsa Tnsa Tangut Tang Telugu Telu Thaana Thaa Thai Thai Tibetan Tibt Tifinagh Tfng Tirhuta Tirh Toto Toto
Ugaritic Ugar Vai Vaii Vithkuqi Vith Wancho Wcho Warang_Citi Wara Yezidi Yezi Yi Yiii Zanabazar_Square Zanb Unknown Zzzz`.split(/\s+/);
const SCRIPT_EXTRA_ALIAS = { Copt: "Qaac", Zinh: "Qaai" };
const BINARY = `ASCII_Hex_Digit AHex Alphabetic Alpha Bidi_Control Bidi_C Bidi_Mirrored Bidi_M Case_Ignorable CI Cased Cased
Changes_When_Casefolded CWCF Changes_When_Casemapped CWCM Changes_When_Lowercased CWL Changes_When_NFKC_Casefolded CWKCF
Changes_When_Titlecased CWT Changes_When_Uppercased CWU Dash Dash Default_Ignorable_Code_Point DI Deprecated Dep
Diacritic Dia Emoji Emoji Emoji_Component EComp Emoji_Modifier EMod Emoji_Modifier_Base EBase Emoji_Presentation EPres
Extended_Pictographic ExtPict Extender Ext Grapheme_Base Gr_Base Grapheme_Extend Gr_Ext Hex_Digit Hex
IDS_Binary_Operator IDSB IDS_Trinary_Operator IDST ID_Continue IDC ID_Start IDS Ideographic Ideo Join_Control Join_C
Logical_Order_Exception LOE Lowercase Lower Math Math Noncharacter_Code_Point NChar Pattern_Syntax Pat_Syn
Pattern_White_Space Pat_WS Quotation_Mark QMark Radical Radical Regional_Indicator RI Sentence_Terminal STerm
Soft_Dotted SD Terminal_Punctuation Term Unified_Ideograph UIdeo Uppercase Upper Variation_Selector VS White_Space space
XID_Continue XIDC XID_Start XIDS`.split(/\s+/);

let BIG = null, UNIT2CP = null;
function rangesOf(p) {
  if (!BIG) {
    const parts = [];
    UNIT2CP = [];
    for (let c = 0; c <= 0x10ffff; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue;
      parts.push(String.fromCodePoint(c));
      UNIT2CP.push(c);
      if (c > 0xffff) UNIT2CP.push(c);
    }
    BIG = parts.join("");
  }
  const runs = [];
  const re = new RegExp("\\p{" + p + "}+", "gu");
  let m;
  while ((m = re.exec(BIG))) runs.push([UNIT2CP[m.index], UNIT2CP[m.index + m[0].length - 1]]);
  const one = new RegExp("^\\p{" + p + "}$", "u");
  for (let c = 0xd800; c <= 0xdfff; c++) if (one.test(String.fromCharCode(c))) runs.push([c, c]);
  runs.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [lo, hi] of runs) {
    if (out.length && out[out.length - 1] + 1 >= lo) out[out.length - 1] = Math.max(out[out.length - 1], hi);
    else out.push(lo, hi);
  }
  return out;
}
function encRanges(r) {
  let s = enc(r.length / 2), prev = -1;
  for (let i = 0; i < r.length; i += 2) { s += enc(r[i] - prev - 1) + enc(r[i + 1] - r[i]); prev = r[i + 1]; }
  return s;
}

function properties() {
  // table entries: key "gc:Lu", "sc:Latn", "scx:Latn", "b:Alpha"; aliases map names to keys
  const tables = [], alias = [];
  for (const k of Object.keys(GC)) {
    tables.push(["gc:" + k, rangesOf("General_Category=" + k)]);
    alias.push(k + "=gc:" + k, GC[k] + "=gc:" + k);
    if (GC_ALIAS[k]) alias.push(GC_ALIAS[k] + "=gc:" + k);
  }
  for (const [k, long, extra, members] of GC_GROUPS) {
    const v = "gc:" + members.split(" ").join("+gc:");
    alias.push(k + "=" + v, long + "=" + v);
    if (extra) alias.push(extra + "=" + v);
  }
  for (let i = 0; i < SCRIPTS.length; i += 2) {
    const long = SCRIPTS[i], code = SCRIPTS[i + 1];
    tables.push(["sc:" + code, rangesOf("Script=" + long)]);
    tables.push(["scx:" + code, rangesOf("Script_Extensions=" + long)]);
    alias.push("S" + long + "=sc:" + code, "X" + long + "=scx:" + code);
    if (code !== long) alias.push("S" + code + "=sc:" + code, "X" + code + "=scx:" + code);
    if (SCRIPT_EXTRA_ALIAS[code]) alias.push("S" + SCRIPT_EXTRA_ALIAS[code] + "=sc:" + code, "X" + SCRIPT_EXTRA_ALIAS[code] + "=scx:" + code);
    // check aliases against node
    for (const n of [long, code, SCRIPT_EXTRA_ALIAS[code]].filter(Boolean)) new RegExp("\\p{Script=" + n + "}|\\p{sc=" + n + "}|\\p{scx=" + n + "}", "u");
  }
  for (let i = 0; i < BINARY.length; i += 2) {
    const long = BINARY[i], short = BINARY[i + 1];
    new RegExp("\\p{" + short + "}", "u");
    tables.push(["b:" + long, rangesOf(long)]);
    alias.push(long + "=b:" + long);
    if (short !== long) alias.push(short + "=b:" + long);
  }
  // keys are tested again in the library test against node
  let data = "";
  const names = [];
  for (const [k, r] of tables) { names.push(k); data += encRanges(r); }
  return { names: names.join(" "), alias: alias.join(" "), data };
}

const ci = caseClasses(false);
const cu = caseClasses(true);
console.log("non-unicode case classes:", ci.n, "chars", ci.out.length);
console.log("unicode case classes:", cu.n, "chars", cu.out.length);
const props = properties();
console.log("property data chars:", props.data.length, "aliases chars", props.alias.length);

const gen = [
  "/* @generated-tables-begin (prelude/tests/gen-regexp-tables.mjs; do not edit) */",
  "// each table is a function returning its text, so the text is built only",
  "// when the table is decoded and lives in its own library body",
  "function __regexp_T_CI() { return " + JSON.stringify(ci.out) + "; }",
  "function __regexp_T_CU() { return " + JSON.stringify(cu.out) + "; }",
  "function __regexp_T_PNAMES() { return " + JSON.stringify(props.names) + "; }",
  "function __regexp_T_PALIAS() { return " + JSON.stringify(props.alias) + "; }",
  "function __regexp_T_PDATA() { return " + JSON.stringify(props.data) + "; }",
  "/* @generated-tables-end */",
].join("\n");
const src = fs.readFileSync(LIB, "utf8");
const a = src.indexOf("/* @generated-tables-begin"), b = src.indexOf("/* @generated-tables-end */");
if (a < 0 || b < 0) throw new Error("markers not found in " + LIB);
fs.writeFileSync(LIB, src.slice(0, a) + gen + src.slice(b + "/* @generated-tables-end */".length));
console.log("wrote", LIB);
