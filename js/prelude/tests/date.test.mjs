// Differential test of prelude/lib/date.js against node's own Date, with
// the local time zone UTC: Date.parse on the toString/toUTCString/
// toISOString forms of random times, on corrupted copies and on random
// token soups (V8's legacy parser), the constructor and Date.UTC on random
// arguments, every getter, every setter with random arguments, and every
// string method. Run: node prelude/tests/date.test.mjs [N]
process.env.TZ = "UTC";
import vm from "node:vm";
import { loadRestricted, frontEndUnsupported } from "./restricted.mjs";

const g = loadRestricted(["date"]);
let clock = 1700000000123;
g.__host = (name, ...args) => {
  if (name === "Date.now") return clock;
  throw new Error("host call " + name);
};
vm.runInContext("var __host = this.__host;", g);
const D = vm.runInContext("Date", g);
const N = Number(process.argv[2] || 100000);
const counts = Object.create(null);
let checks = 0, fails = 0;
const failures = [];

function show(v) { return typeof v === "string" ? JSON.stringify(v) : Object.is(v, -0) ? "-0" : Array.isArray(v) ? "[" + v.map(show).join(",") + "]" : String(v); }
function outcome(f) {
  try { return { ok: f() }; } catch (e) { return { err: e && e.constructor && e.constructor.name }; }
}
function same(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  return false;
}
function compare(kind, label, f1, f2) {
  checks++;
  counts[kind] = (counts[kind] || 0) + 1;
  const a = outcome(f1), b = outcome(f2);
  const bad = "err" in a || "err" in b ? a.err !== b.err : !same(a.ok, b.ok);
  if (bad) {
    fails++;
    if (failures.length < 30) failures.push((kind + " " + label + ": got " + ("err" in a ? "throw " + a.err : show(a.ok)) + " want " + ("err" in b ? "throw " + b.err : show(b.ok))).slice(0, 600));
  }
}

let seed = 88172645;
function rnd() { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; }
function ri(n) { return Math.floor(rnd() * n); }
function pick(a) { return a[ri(a.length)]; }
function randomTime() {
  const r = ri(6);
  if (r === 0) return Math.round((rnd() * 2 - 1) * 8.64e15);
  if (r === 1) return Math.round((rnd() * 2 - 1) * 4e12);
  if (r === 2) return Math.round(rnd() * 2e12);
  if (r === 3) return pick([0, -1, 1, 8.64e15, -8.64e15, 8.64e15 - 1, -8.64e15 + 1, 951782400000, 946684799999, -62198755200000, -62135596800000, 253402300799999, 253402300800000]);
  if (r === 4) return Date.UTC(ri(400) + 1800, ri(12), 1 + ri(31), ri(24), ri(60), ri(60), ri(1000));
  return Math.round((rnd() * 2 - 1) * 1e14);
}
const getters = ["getDate", "getDay", "getFullYear", "getHours", "getMilliseconds", "getMinutes", "getMonth", "getSeconds", "getTime", "getTimezoneOffset", "getUTCDate", "getUTCDay",
  "getUTCFullYear", "getUTCHours", "getUTCMilliseconds", "getUTCMinutes", "getUTCMonth", "getUTCSeconds", "valueOf", "getYear", "toString", "toDateString", "toTimeString", "toUTCString",
  "toGMTString", "toJSON", "toLocaleString", "toLocaleDateString", "toLocaleTimeString"];
function allGetters(d) { return getters.map((k) => d[k]()).concat([outcome(() => d.toISOString()).ok]); }

// ---------------------------------------------------------- edge cases --
compare("misc", "lengths", () => [D.length, D.name, D.UTC.length, D.parse.length, D.now.length, D.prototype.setHours.length, D.prototype.setFullYear.length, D.prototype.toJSON.length, Object.keys(D.prototype).length, D.prototype.toGMTString === D.prototype.toUTCString],
  () => [Date.length, Date.name, Date.UTC.length, Date.parse.length, Date.now.length, Date.prototype.setHours.length, Date.prototype.setFullYear.length, Date.prototype.toJSON.length, Object.keys(Date.prototype).length, Date.prototype.toGMTString === Date.prototype.toUTCString]);
compare("misc", "Date.now", () => D.now(), () => clock);
compare("misc", "new Date()", () => new D().getTime(), () => clock);
compare("misc", "Date()", () => D(1, 2, 3), () => new Date(clock).toString());
compare("misc", "Date.UTC()", () => D.UTC(), () => Date.UTC());
compare("misc", "Date.parse()", () => D.parse(), () => Date.parse());
compare("misc", "invalid", () => allGetters(new D(NaN)), () => allGetters(new Date(NaN)));
compare("misc", "toISOString invalid", () => new D(NaN).toISOString(), () => new Date(NaN).toISOString());
compare("misc", "getTime on {}", () => D.prototype.getTime.call({}), () => Date.prototype.getTime.call({}));
compare("misc", "toString on proto", () => D.prototype.toString.call(D.prototype), () => Date.prototype.toString.call(Date.prototype));
compare("misc", "toJSON generic", () => D.prototype.toJSON.call({ valueOf() { return 1; }, toISOString() { return "iso"; } }), () => Date.prototype.toJSON.call({ valueOf() { return 1; }, toISOString() { return "iso"; } }));
compare("misc", "toJSON generic inf", () => D.prototype.toJSON.call({ valueOf() { return Infinity; }, toISOString() { return "iso"; } }), () => Date.prototype.toJSON.call({ valueOf() { return Infinity; }, toISOString() { return "iso"; } }));
compare("misc", "toJSON no toISOString", () => D.prototype.toJSON.call({ valueOf() { return 1; } }), () => Date.prototype.toJSON.call({ valueOf() { return 1; } }));
compare("misc", "toJSON null", () => D.prototype.toJSON.call(null), () => Date.prototype.toJSON.call(null));
compare("misc", "copy", () => new D(new D(12345)).getTime(), () => new Date(new Date(12345)).getTime());
compare("misc", "object arg", () => new D({ valueOf() { return 5; }, toString() { return "1970"; } }).getTime(), () => new Date({ valueOf() { return 5; }, toString() { return "1970"; } }).getTime());
compare("misc", "object arg string", () => new D({ valueOf() { return {}; }, toString() { return "2001-02-03"; } }).getTime(), () => new Date({ valueOf() { return {}; }, toString() { return "2001-02-03"; } }).getTime());
compare("misc", "arg kinds", () => [null, true, false, "", "  ", undefined, 1.9, -1.9, -0, 8.64e15 + 1, "0", "12", [2020], [2020, 1]].map((v) => new D(v).getTime()),
  () => [null, true, false, "", "  ", undefined, 1.9, -1.9, -0, 8.64e15 + 1, "0", "12", [2020], [2020, 1]].map((v) => new Date(v).getTime()));
compare("misc", "toLocale with args", () => new D(0).toLocaleString("de-DE"), () => { throw new Error(); });
compare("misc", "setters arg conversion order", () => { const log = []; const o = (n) => ({ valueOf() { log.push(n); return n; } }); const d = new D(NaN); d.setHours(o(1), o(2)); d.setFullYear(o(3), o(4)); d.setMonth(o(5), o(6)); return log.join(); },
  () => { const log = []; const o = (n) => ({ valueOf() { log.push(n); return n; } }); const d = new Date(NaN); d.setHours(o(1), o(2)); d.setFullYear(o(3), o(4)); d.setMonth(o(5), o(6)); return log.join(); });
compare("misc", "subclass", () => { function S() { D.call(this, 5); } S.prototype = Object.create(D.prototype); return D.prototype.getTime.call(new S()); }, () => { class S extends Date { constructor() { super(5); } } return new S().getTime(); });

// ----------------------------------------------------------- random ----
const ARGS = [0, 1, -1, 11, 12, 13, -13, 0.5, -0.5, 1.9, 24, 59, 60, 61, 99, 100, 1000, 999, -1000, 1e6, -1e6, 1e6 + 1, 1e7, -1e7, 1e7 + 1, 1e8, 1e15, NaN, Infinity, -Infinity, -0, 1970, 2000, 1899, 275760, -271821, 275761, "5", null, undefined, true];
function randomArg() { return ri(3) ? ri(2) ? ri(200) - 100 : ri(3000) : pick(ARGS); }
for (let i = 0; i < N; i++) {
  const t = randomTime();
  compare("getters", String(t), () => allGetters(new D(t)), () => allGetters(new Date(t)));
  // constructor and Date.UTC with 2..8 arguments
  const n = 2 + ri(7), args = [];
  for (let j = 0; j < n; j++) args.push(randomArg());
  if (ri(2)) args[0] = 1900 + ri(200);
  compare("constructor", show(args), () => new D(...args).getTime(), () => new Date(...args).getTime());
  const un = ri(8), uargs = args.slice(0, un);
  compare("UTC", show(uargs), () => D.UTC(...uargs), () => Date.UTC(...uargs));
  // a setter
  const setter = pick(["setDate", "setFullYear", "setHours", "setMilliseconds", "setMinutes", "setMonth", "setSeconds", "setTime", "setUTCDate", "setUTCFullYear", "setUTCHours",
    "setUTCMilliseconds", "setUTCMinutes", "setUTCMonth", "setUTCSeconds", "setYear"]);
  const sargs = [];
  for (let j = ri(5); j > 0; j--) sargs.push(randomArg());
  const t2 = ri(10) === 0 ? NaN : t;
  compare("setters", setter + " " + t2 + " " + show(sargs), () => { const d = new D(t2); const r = d[setter](...sargs); return [r, d.getTime()]; },
    () => { const d = new Date(t2); const r = d[setter](...sargs); return [r, d.getTime()]; });
}

// --------------------------------------------------------------- parse --
let parseValid = 0;
function parse(label, s) { if (!isNaN(Date.parse(s))) parseValid++; compare("parse", label + " " + show(s), () => D.parse(s), () => Date.parse(s)); }
const fixed = ["", " ", "2020", "2020-01", "2020-01-01", "2020-1-1", "2020-01-01T00:00", "2020-01-01T00:00Z", "2020-01-01T24:00", "2020-01-01T24:00:01", "2020-01-01T23:59:59.9999999999",
  "2020-01-01T00:00:00.123+05:30", "2020-01-01T00:00:00-0800", "2020-01-01T00:00:00+2400", "2020-02-30", "2020-13-01", "+002020-01-01", "-002020-01-01", "-000000-01-01", "+275760-09-13T00:00:00Z",
  "+275760-09-13T00:00:00.001Z", "-271821-04-20T00:00:00Z", "-271821-04-19T23:59:59.999Z", "-271821-04-19T23:59:59.999-01:00", "Jan 1 2000", "1 Jan 2000", "January 1, 2000 10:00 PM", "2000 Jan 1",
  "Tue Jan 02 2024 03:04:05 GMT+0000 (Coordinated Universal Time)", "Tue, 02 Jan 2024 03:04:05 GMT", "1/2/2024, 3:04:05 AM", "1/2/2024", "12/31/99", "12/31/49 23:59", "1/2/3", "2024/1/2",
  "Mon, 25 Dec 1995 13:30:00 +0430", "Dec 25, 1995 1:30 PM EST", "Thu, 01 Jan 1970 00:00:00 GMT-0500", "2000-01-01 PST", "2000-01-01T00:00:00 PST", "12:00 1/1/2000", "noon", "today",
  "Sat Sep 13 275760 00:00:00 GMT+0000", "Tue Apr 20 -271821 00:00:00 GMT+0000", "Fri Jan 01 -0001 00:00:00 GMT+0000", "2000-01-01T00:00:00.5", "2000-01-01T00:00:00.", "2000-01-01T00:00:00,5",
  "2000-01-01t00:00:00z", "2000-01-01 00:00:00Z", "2000-01-01T00:00:00 Z", "  2000-01-01", "2000-01-01  ", "(comment) Jan 1 2000", "Jan 1 2000 (comment (nested)) 10:00", "Jan (1) 2000",
  "Jan 1 2000 10:00:00 +5", "Jan 1 2000 10:00:00 +05", "Jan 1 2000 10:00:00 +050", "Jan 1 2000 10:00:00 +05:30", "Jan 1 2000 10:00:00 +0530 (IST)", "Jan 1 2000 10:00:00 GMT+357913:00",
  "Jan 1 2000 10:00:00 GMT+1193046:28", "Jan 1 2000 10:00:00 GMT+596523:14:08", "Jan 1 2000 10:00:00 GMT+999999999", "Jan 1 2000 25:00", "Jan 1 2000 24:00", "Jan 1 2000 12:00 AM", "Jan 1 2000 13:00 PM",
  "Jan 1 2000 0:00 am", "Jan 32 2000", "Feb 29 2001", "Janua 1 2000", "Jabber 1 2000", "Ja 1 2000", "1 2 3 4", "2000-01-01T00:00:00.000+00:00Z", "1e3", "-1", "+1", "0", "00", "000", "0000",
  "Z", "T", "2000T", "2000-01-01T", "\u00002000", "2000\u0000-01-01x", "2000-01-01 ", " 2000-01-01", "Jan 1 2000", "1.5.2000", "2000.1.5", "5.1", "10:00:00.123 Jan 1 2000",
  "10:00:00.1234567 Jan 1 2000", "10:00:00.0001234567891 Jan 1 2000", "10::00 Jan 1 2000", "10:00: Jan 1 2000", "Jan 1 2000 10:00 UT", "Jan 1 2000 10:00 UTC+1", "Jan 1 2000 10:00 Z+1",
  "Jan 1 2000 10:00 -", "Jan 1 2000 10:00 +", "-Jan 1 2000", "Jan 1 2000)", "Jan 1, 2000, 10:00", "Jan-1-2000", "1-Jan-2000", "2000-Jan-1", "Mon Jan 1", "Mon", "1000000-01-01", "Jan 1 1000000",
  "Jan 1 999999", "Jan 1 275760", "Sep 13 275760 00:00:01 GMT", "Sep 13 275760 00:00:00 GMT-0100", "Apr 19 -271821", "Jan 1 -1", "1/1/-1"];
for (const s of fixed) parse("fixed", s);
const WORDS = ["Jan", "feb", "MARCH", "apr", "May", "jun", "July", "aug", "Sept", "oct", "Nov", "December", "Mon", "Tue", "wednesday", "am", "PM", "UT", "UTC", "GMT", "Z", "z", "EST", "edt", "CST", "cdt",
  "MST", "mdt", "PST", "pdt", "T", "t", "x", "abc", "Coordinated", "Universal", "Time", "été", "_", "[", "~"];
const SYMS = [" ", " ", " ", ":", ":", "-", "+", ".", "/", ",", "(", ")", "(x)", "(Coordinated Universal Time)", "\t", "\n", " ", "'", "#", " "];
function num() {
  const len = pick([1, 1, 2, 2, 2, 3, 4, 4, 4, 6, 7, 10]);
  let s = "";
  for (let i = 0; i < len; i++) s += String(ri(10));
  return s;
}
for (let i = 0; i < N; i++) {
  const t = randomTime();
  const d = new Date(t);
  const forms = [d.toString(), d.toUTCString(), isNaN(t) ? "x" : d.toISOString(), d.toDateString(), d.toTimeString(), d.toLocaleString(), d.toLocaleDateString(), d.toISOString().slice(0, 10), d.toISOString().slice(0, 16), d.toISOString().slice(0, 19)];
  const s = pick(forms);
  parse("form", s);
  // corrupt it
  const p = ri(s.length + 1);
  const junk = pick(SYMS.concat(WORDS, [num(), num()]));
  const bad = ri(3) === 0 ? s.slice(0, p) + s.slice(p + 1 + ri(3)) : s.slice(0, p) + junk + s.slice(p);
  parse("corrupt", bad);
  // token soup
  let soup = "";
  for (let j = 1 + ri(8); j > 0; j--) {
    const r = ri(10);
    soup += r < 4 ? num() : r < 7 ? pick(SYMS) : pick(WORDS);
  }
  parse("soup", soup);
  // ISO-ish
  let iso = pick(["", "+", "-"]) + (ri(4) ? num() : String(ri(10000)).padStart(4, "0"));
  if (ri(4)) iso += "-" + String(ri(14)).padStart(2, "0");
  if (ri(3)) iso += "-" + String(ri(33)).padStart(2, "0");
  if (ri(3)) iso += pick(["T", "t", " "]) + String(ri(26)).padStart(2, "0") + ":" + String(ri(61)).padStart(2, "0");
  if (ri(2)) iso += ":" + String(ri(61)).padStart(2, "0");
  if (ri(2)) iso += "." + num();
  if (ri(2)) iso += pick(["Z", "z", "+", "-", "+05:30", "-0800", "+24:00", "+1", "GMT", " PST"]) ;
  parse("iso", iso);
}

const badFront = await frontEndUnsupported("date");
checks++;
if (badFront.length) { fails++; failures.push("front end unsupported: " + JSON.stringify(badFront)); }

console.log(`date: ${checks} checks, ${fails} mismatches`);
console.log("  by kind: " + Object.entries(counts).map(([k, v]) => k + " " + v).join(", ") + " (" + parseValid + " parse inputs valid in node)");
for (const f of failures) console.log("  " + f);
process.exit(fails ? 1 : 0);
