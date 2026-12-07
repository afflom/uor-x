// Differential test of prelude/lib/regexp.js against node's own RegExp and
// String methods (saved by the loader in g.__native):
//   node prelude/tests/regexp.test.mjs [randomCount] [seed]
// 1. hand-written cases: pattern, flags, subjects; every operation is run on
//    both sides and the observable results compared;
// 2. syntax: patterns that must (or must not) throw SyntaxError;
// 3. case-insensitive tables and \p{...} property sets, over code points;
// 4. random patterns over a small alphabet with random flags and subjects.
// Prints a summary; exits non-zero on any mismatch.
import vm from "node:vm";
import { load } from "./load.mjs";

const g = load(["regexp"]);
const N = g.__native;
const NRegExp = N.RegExp, NS = N.stringProto;
const MyRegExp = vm.runInContext("RegExp", g);
const S = vm.runInContext("String.prototype", g); // ours (the prelude replaced them)

let checks = 0, fails = 0;
const failures = [];
function fail(what) {
  fails++;
  if (failures.length < 60) failures.push(what);
}

// ------------------------------------------------------------ observing --

function ser(v, depth = 0) {
  if (depth > 6) return "...";
  if (v === undefined) return "u";
  if (v === null) return "n";
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number" || typeof v === "boolean") return Object.is(v, -0) ? "-0" : String(v);
  if (typeof v === "function") return "f";
  if (Array.isArray(v)) {
    let out = "[" + v.map((x) => ser(x, depth + 1)).join(",") + "]";
    const extra = Object.keys(v).filter((k) => !/^\d+$/.test(k));
    if (extra.length) out += "{" + extra.map((k) => k + ":" + ser(v[k], depth + 1)).join(",") + "}";
    return out;
  }
  if (typeof v === "object") {
    const proto = Object.getPrototypeOf(v) === null ? "null:" : "";
    return "{" + proto + Object.keys(v).map((k) => k + ":" + ser(v[k], depth + 1)).join(",") + "}";
  }
  return String(v);
}
function attempt(f) {
  try {
    return "ok " + ser(f());
  } catch (e) {
    if (e && (e.name === "RangeError" && /call stack/.test(e.message))) return "stack";
    return "throw " + (e && e.name);
  }
}

// both sides of one operation on (pattern, flags, subject)
function ops(RE, str, src, flags, subject, template) {
  const out = {};
  const mk = () => new RE(src, flags);
  let re;
  try {
    re = mk();
  } catch (e) {
    return { ctor: "throw " + e.name };
  }
  out.ctor = "ok";
  out.props = attempt(() => [re.source, re.flags, re.global, re.ignoreCase, re.multiline, re.dotAll, re.unicode, re.sticky, re.hasIndices, re.lastIndex, String(re)]);
  out.exec = attempt(() => {
    const r = mk(), seq = [];
    for (let i = 0; i < 12; i++) {
      const m = r.exec(subject);
      seq.push(m, r.lastIndex);
      if (m === null || !(r.global || r.sticky)) break;
      if (m[0] === "") r.lastIndex++;
    }
    return seq;
  });
  out.test = attempt(() => { const r = mk(); return [r.test(subject), r.lastIndex, r.test(subject), r.lastIndex]; });
  out.match = attempt(() => str.match.call(subject, mk()));
  if (flags.includes("g")) {
    out.matchAll = attempt(() => {
      const it = str.matchAll.call(subject, mk()), seq = [];
      for (let i = 0; i < 30; i++) {
        const n = it.next();
        if (n.done) break;
        seq.push(n.value);
      }
      return seq;
    });
    out.replaceAll = attempt(() => str.replaceAll.call(subject, mk(), "<$&>"));
  }
  out.replace1 = attempt(() => str.replace.call(subject, mk(), "[$&|$1|$2|$`|$'|$<n>|$$|$0|$10|$01]"));
  if (template !== undefined) out.replace2 = attempt(() => str.replace.call(subject, mk(), template));
  out.replaceFn = attempt(() => {
    const calls = [];
    const r = str.replace.call(subject, mk(), function () {
      calls.push(Array.prototype.slice.call(arguments));
      return "#" + arguments.length;
    });
    return [r, calls];
  });
  out.search = attempt(() => { const r = mk(); r.lastIndex = 2; return [str.search.call(subject, r), r.lastIndex]; });
  out.split = attempt(() => str.split.call(subject, mk()));
  out.split2 = attempt(() => str.split.call(subject, mk(), 2));
  return out;
}
function compareCase(src, flags, subject, label, template) {
  checks++;
  const a = ops(MyRegExp, S, src, flags, subject, template);
  const b = ops(NRegExp, NS, src, flags, subject, template);
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (b[k] === "stack") continue;
    if (a[k] !== b[k]) {
      fail(`${label || ""} /${src}/${flags} on ${JSON.stringify(subject)} ${k}:\n   ours: ${a[k]}\n   node: ${b[k]}`);
      return false;
    }
  }
  return true;
}

// ----------------------------------------------------- hand-written cases --
// [pattern, flags, subjects]
const CASES = [
  // literals, alternation, sequence
  ["abc", "", ["abc", "xabcx", "ab", "", "ABC"]],
  ["a|b|c", "g", ["xaybzc", "", "abc"]],
  ["ab|a", "", ["ab", "a"]],
  ["a|ab", "", ["ab"]],
  ["", "", ["", "abc"]],
  ["", "g", ["abc", ""]],
  ["(?:)", "gu", ["😀x", ""]],
  ["|a", "g", ["aaa"]],
  ["a|", "g", ["aba"]],
  // quantifiers
  ["a*", "g", ["aaa", "baaab", ""]],
  ["a+", "g", ["aaa", "baaab", "b"]],
  ["a?", "g", ["aaa", "ba"]],
  ["a*?", "g", ["aaa"]],
  ["a+?", "g", ["aaa"]],
  ["a??b", "", ["ab", "b"]],
  ["a{2}", "g", ["aaaaa"]],
  ["a{2,}", "g", ["aaaaa", "a"]],
  ["a{2,3}", "g", ["aaaaaaa"]],
  ["a{2,3}?", "g", ["aaaaaaa"]],
  ["a{0}", "g", ["aa"]],
  ["a{0,0}b", "", ["ab"]],
  ["(a{1,2}){2}", "", ["aaaa", "aaa"]],
  ["x{1", "", ["x{1"]],
  ["x{1,", "", ["x{1,"]],
  ["x{,2}", "", ["x{,2}"]],
  ["{", "", ["{"]],
  ["}", "", ["}"]],
  ["]", "", ["]"]],
  ["a{,}", "", ["a{,}"]],
  ["(a*)*", "", ["aaa", "b"]],
  ["(a*)+", "", ["aaa", "b"]],
  ["(a|ab)(c|bcd)(d*)", "", ["abcd"]],
  ["(a*)*b", "", ["aab", "aac"]],
  ["(?:a|b)*?c", "", ["ababc"]],
  ["(a)|b", "g", ["ab"]],
  ["(z)((a+)?(b+)?(c))*", "", ["zaacbbbcac"]],
  ["(a)*", "", ["aaa", ""]],
  ["(?:(a)|b)*", "", ["ab", "ba"]],
  ["(?:(a)|(b))+", "", ["abab", "aab"]],
  ["(a?)*", "", ["aa"]],
  ["(a?)+?b", "", ["aab"]],
  ["(?:a?)*?b", "", ["ab"]],
  ["(.)*?x", "", ["abx"]],
  ["(?:(\\2)(a))+", "", ["aaaa"]],
  ["(\\w+)\\s(\\w+)", "", ["John Smith"]],
  ["a{3,5}?b", "", ["aaaaab"]],
  ["(?:ab){2,}?", "g", ["abababab"]],
  // dot, flags s m
  [".", "g", ["a\nb\rc d e"]],
  [".", "gs", ["a\nb\r"]],
  ["a.b", "", ["a\nb", "axb"]],
  ["a.b", "s", ["a\nb"]],
  ["^a", "gm", ["a\na\r\na a"]],
  ["a$", "gm", ["a\na\r\na a"]],
  ["^a", "g", ["a\na"]],
  ["a$", "g", ["a\na"]],
  ["^$", "gm", ["\n\n", ""]],
  ["^", "gm", ["a\nb\n"]],
  ["$", "gm", ["a\nb\n"]],
  ["^.*$", "gm", ["ab\ncd\r\nef"]],
  // classes
  ["[abc]", "g", ["xaybzc"]],
  ["[^abc]", "g", ["xaybzc"]],
  ["[a-c]+", "g", ["abcdcba"]],
  ["[^a-c]+", "g", ["abcdcba"]],
  ["[a-]", "g", ["a-b"]],
  ["[-a]", "g", ["a-b"]],
  ["[a-b-c]", "g", ["a-bc"]],
  ["[--a]", "g", ["-0aA"]],
  ["[]", "g", ["abc"]],
  ["[^]", "g", ["a\n"]],
  ["[]a]", "", ["]a"]],
  ["[^]a]", "g", ["xa]a"]],
  ["[\\]]", "", ["]"]],
  ["[\\d]", "g", ["a1b2"]],
  ["[\\D]", "g", ["a1b2"]],
  ["[\\w-]", "g", ["a-b!"]],
  ["[\\w-z]", "g", ["a-z!"]],
  ["[a-\\d]", "g", ["a-1"]],
  ["[\\s\\S]", "g", ["a b"]],
  ["[\\b]", "", ["\b"]],
  ["[\\B]", "", ["B"]],
  ["[\\-]", "", ["-"]],
  ["[\\-]", "u", ["-"]],
  ["[\\cA]", "", ["\x01"]],
  ["[\\c1]", "", ["\x11"]],
  ["[\\c_]", "", ["\x1f"]],
  ["[\\c]", "g", ["\\c"]],
  ["[\\c-]", "g", ["\\c-"]],
  ["[\\0]", "", ["\0"]],
  ["[\\01]", "", ["\x01"]],
  ["[\\1]", "", ["\x01"]],
  ["[\\8]", "", ["8"]],
  ["[\\377]", "", ["\xff"]],
  ["[\\400]", "g", ["\x200"]],
  ["[\\x41-\\x43]", "g", ["ABCD"]],
  ["[\\u0041-\\u0043]", "g", ["ABCD"]],
  ["[\\u{41}-\\u{43}]", "gu", ["ABCD"]],
  ["[\\u{1F600}-\\u{1F64F}]", "gu", ["a😀b🙏"]],
  ["[😀]", "g", ["😀"]],
  ["[😀]", "gu", ["😀"]],
  ["[^😀]", "gu", ["😀a"]],
  ["[^a]", "gu", ["😀a"]],
  ["[\\ud83d]", "gu", ["😀\ud83d"]],
  ["[\\ud83d]", "g", ["😀\ud83d"]],
  ["[\\uD83D\\uDE00]", "gu", ["😀"]],
  ["[.]", "g", ["a."]],
  ["[$^]", "g", ["a$^"]],
  // escapes
  ["\\d+", "g", ["a12b345"]],
  ["\\D+", "g", ["a12b345"]],
  ["\\w+", "g", ["hello_world 42!"]],
  ["\\W+", "g", ["hello, world!"]],
  ["\\s+", "g", ["a \t\n\v\f\r        　﻿b᠎​"]],
  ["\\S+", "g", ["a b c"]],
  ["\\bfoo\\b", "g", ["foo foobar barfoo foo"]],
  ["\\Bo\\B", "g", ["foo boo o"]],
  ["\\b", "g", ["ab cd"]],
  ["\\B", "g", ["ab cd"]],
  ["\\cJ", "", ["\n"]],
  ["\\cj", "", ["\n"]],
  ["\\c1", "", ["\\c1"]],
  ["\\c", "", ["\\c"]],
  ["\\x41", "", ["A"]],
  ["\\x4", "", ["x4"]],
  ["\\xg", "", ["xg"]],
  ["\\u0041", "", ["A"]],
  ["\\u004", "", ["u004"]],
  ["\\u{41}", "", ["A", "u{41}"]],
  ["\\u{2}", "", ["uu"]],
  ["\\u{41}", "u", ["A"]],
  ["\\u{1F600}", "u", ["😀"]],
  ["\\uD83D\\uDE00", "u", ["😀"]],
  ["\\uD83D\\uDE00", "", ["😀"]],
  ["\\uD83D", "u", ["😀", "\ud83d"]],
  ["\\uDE00", "u", ["😀", "\ude00"]],
  ["\\uDE00", "", ["😀"]],
  ["\\0", "", ["\0"]],
  ["\\00", "", ["\0"]],
  ["\\012", "", ["\n"]],
  ["\\0123", "", ["\n3"]],
  ["\\08", "", ["\x008"]],
  ["\\1", "", ["\x01"]],
  ["\\7", "", ["\x07"]],
  ["\\8", "", ["8"]],
  ["\\9", "", ["9"]],
  ["\\18", "", ["\x018"]],
  ["\\377", "", ["\xff"]],
  ["\\400", "", ["\x200"]],
  ["(a)\\10", "", ["a\x08"]],
  ["(a)\\1", "", ["aa"]],
  ["(a)\\2", "", ["a\x02"]],
  ["(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)\\10", "", ["abcdefghijj", "abcdefghija0"]],
  ["\\a\\e\\g\\i\\j\\l\\m\\o\\q\\y\\z", "", ["aegijlmoqyz"]],
  ["\\A\\C\\E\\G\\Z\\_", "", ["ACEGZ_"]],
  ["\\/\\-\\!\\@\\#\\%\\=\\,", "", ["/-!@#%=,"]],
  ["\\k", "", ["k"]],
  ["\\k<a>", "", ["k<a>"]],
  ["\\p{L}", "", ["p{L}"]],
  ["\\P", "", ["P"]],
  ["\\$\\^\\.\\*\\+\\?\\(\\)\\[\\]\\{\\}\\|\\/\\\\", "u", ["$^.*+?()[]{}|/\\"]],
  ["\\f\\n\\r\\t\\v", "", ["\f\n\r\t\v"]],
  ["a\\Sb", "", ["a b", "axb"]],
  // groups, backreferences
  ["(a)(b)?(c)", "", ["ac", "abc"]],
  ["((a)|(b))+", "", ["ab", "ba"]],
  ["(a)|(b)", "g", ["ab"]],
  ["(a)\\1", "g", ["aaaa", "aA"]],
  ["(a)\\1", "gi", ["aA"]],
  ["\\1(a)", "", ["aa"]],
  ["(a\\1)", "", ["a"]],
  ["(?:(a)|b)\\1", "", ["b", "aa"]],
  ["(\\w)\\1+", "g", ["aabbbc ddd"]],
  ["(.)(.)\\2\\1", "", ["xabba"]],
  ["(?<x>a)\\k<x>", "", ["aa", "ab"]],
  ["\\k<x>(?<x>a)", "", ["aa"]],
  ["(?<year>\\d{4})-(?<month>\\d{2})-(?<day>\\d{2})", "gd", ["2020-01-02 and 1999-12-31"]],
  ["(?<a>.)(?<b>.)?", "g", ["xyz"]],
  ["(?<$>a)(?<_1>b)", "", ["ab"]],
  ["(?<\\u0061>a)", "", ["a"]],
  ["(?<\\u{61}b>a)", "", ["a"]],
  ["(?<été>a)", "", ["a"]],
  ["(?<𝒜>a)", "u", ["a"]],
  // lookaround
  ["a(?=b)", "g", ["abac"]],
  ["a(?!b)", "g", ["abac"]],
  ["(?=(a+))", "", ["baaabac"]],
  ["(?=(a+))a*b\\1", "", ["baaabac"]],
  ["(?!(a))\\1b", "", ["b"]],
  ["(.*?)a(?!(a+)b\\2c)\\2(.*)", "", ["baaabaac"]],
  ["(?<=\\$)\\d+(\\.\\d*)?", "", ["$10.53", "x10"]],
  ["(?<!\\$)\\d+", "g", ["$10 20"]],
  ["(?<=(\\d+)(\\d+))$", "", ["1053"]],
  ["(?<=\\1(a))b", "", ["aab", "ab"]],
  ["(?<=(?<x>a)b)c", "", ["abc"]],
  ["(?<=a|bc)d", "g", ["ad bcd cd"]],
  ["(?<=^|,)\\w", "g", ["a,b,c"]],
  ["(?<=a*)b", "g", ["aab b"]],
  ["(?<=(a*?))b", "", ["aab"]],
  ["(?<=(a+?))b", "", ["aab"]],
  ["(?<=([ab]+)([bc]+))$", "", ["abbc"]],
  ["(?<=\\b)x", "g", ["x ax"]],
  ["(?<!^)x", "g", ["xxx"]],
  ["(?<=😀)a", "u", ["😀a"]],
  ["(?<=.)a", "gu", ["😀a"]],
  ["(?<=\\ude00)a", "u", ["😀a"]],
  ["(?<=\\ude00)a", "", ["😀a"]],
  ["(?<=(.)\\1)x", "", ["aax", "abx"]],
  ["(?<=\\1(.))x", "", ["aax", "abx"]],
  ["(?=a)*b", "", ["ab", "b"]],
  ["(?=a){2}a", "", ["a"]],
  ["(?!a)?b", "", ["b"]],
  ["(?=(a))?", "", ["a"]],
  ["(?=(a))*", "", ["a"]],
  ["(?=(a)){1,2}", "", ["a"]],
  // case insensitivity
  ["abc", "i", ["ABC", "aBc"]],
  ["[a-z]+", "gi", ["Hello WORLD"]],
  ["[A-Z]+", "gi", ["Hello world"]],
  ["[^a-z]+", "gi", ["Hello WORLD 12"]],
  ["é", "i", ["É"]],
  ["ſ", "i", ["s", "S", "ſ"]],
  ["ſ", "iu", ["s", "S", "ſ"]],
  ["s", "iu", ["ſ"]],
  ["k", "iu", ["K"]],
  ["k", "i", ["K"]],
  ["K", "i", ["k", "K"]],
  ["K", "iu", ["k", "K"]],
  ["[a-z]", "iu", ["K", "ſ"]],
  ["[a-z]", "i", ["K", "ſ"]],
  ["\\w", "iu", ["K", "ſ"]],
  ["\\w", "i", ["K", "ſ"]],
  ["\\W", "iu", ["K", "ſ", "s", "k", "!"]],
  ["[\\W]", "iu", ["K", "ſ", "s", "k"]],
  ["[^\\W]", "iu", ["K", "ſ", "s", "k"]],
  ["\\b", "iu", ["ſ"]],
  ["\\bs", "giu", ["aſ s"]],
  ["ß", "i", ["ẞ", "SS"]],
  ["ß", "iu", ["ẞ"]],
  ["ẞ", "iu", ["ß"]],
  ["σ", "i", ["Σ", "ς"]],
  ["ς", "iu", ["Σ", "σ"]],
  ["ΐ", "iu", ["ΐ"]],
  ["İ", "i", ["i", "I"]],
  ["ı", "iu", ["i", "I"]],
  ["ǅ", "i", ["Ǆ", "ǆ"]],
  ["ǅ", "iu", ["Ǆ", "ǆ"]],
  ["𐐀", "iu", ["𐐨"]],
  ["𐐀", "i", ["𐐨"]],
  ["[𐐀-𐐅]", "iu", ["𐐪"]],
  ["(a)\\1", "iu", ["aA"]],
  ["(ſ)\\1", "iu", ["ſs"]],
  ["(ſ)\\1", "i", ["ſs"]],
  ["Ꭰ", "iu", ["ꭰ"]],
  ["Ꭰ", "i", ["ꭰ"]],
  ["\\u{10400}", "iu", ["𐐨"]],
  // unicode mode
  [".", "gu", ["😀a\ud83d"]],
  [".", "g", ["😀"]],
  ["^.$", "u", ["😀"]],
  ["^.$", "", ["😀"]],
  ["😀+", "", ["😀\ude00"]],
  ["😀+", "u", ["😀😀"]],
  ["\\S", "gu", ["😀"]],
  ["\\W", "gu", ["😀"]],
  ["[^x]", "gu", ["😀"]],
  ["\\udc00", "gu", ["𐀀", "\udc00"]],
  ["\\ud800", "gu", ["𐀀", "\ud800"]],
  ["(?:)", "g", ["😀"]],
  ["x*", "gu", ["😀"]],
  ["(.)\\1", "u", ["😀😀"]],
  // unicode properties
  ["\\p{L}+", "gu", ["abc DEF é中 123"]],
  ["\\p{Lu}", "gu", ["aBcDÉ"]],
  ["\\p{Ll}", "gu", ["aBcDé"]],
  ["\\P{L}+", "gu", ["ab12!?cd"]],
  ["\\p{N}+", "gu", ["a123٣½"]],
  ["\\p{Nd}+", "gu", ["a123٣½"]],
  ["\\p{P}+", "gu", ["a,b.c!?"]],
  ["\\p{S}+", "gu", ["a+b$c€"]],
  ["\\p{Script=Latin}+", "gu", ["abcαβа"]],
  ["\\p{Script=Greek}+", "gu", ["abcαβа"]],
  ["\\p{sc=Cyrillic}+", "gu", ["abcαβа"]],
  ["\\p{Script=Han}+", "gu", ["abc中文"]],
  ["\\p{scx=Hira}+", "gu", ["あー"]],
  ["\\p{General_Category=Decimal_Number}", "gu", ["1a٣"]],
  ["\\p{gc=Lu}", "gu", ["aB"]],
  ["[\\p{L}\\p{N}]+", "gu", ["ab12!"]],
  ["[^\\p{L}]+", "gu", ["ab12!"]],
  ["\\p{Lu}", "giu", ["aB"]],
  ["\\P{Lu}", "giu", ["aB"]],
  ["\\p{Any}", "gu", ["a😀"]],
  ["\\p{ASCII}+", "gu", ["abé"]],
  ["\\p{Assigned}", "gu", ["a͸"]],
  ["\\p{Emoji_Presentation}", "gu", ["a😀"]],
  ["\\p{White_Space}+", "gu", ["a \t　b"]],
  ["\\p{Alphabetic}+", "gu", ["ab1é"]],
  ["\\p{Lowercase}+", "giu", ["aB"]],
  // sticky and global, lastIndex
  ["a", "y", ["aab", "ba"]],
  ["a", "gy", ["aaba"]],
  ["", "y", ["abc"]],
  ["b", "y", ["ab"]],
  ["\\d", "gy", ["12a3"]],
  ["^a", "y", ["aa"]],
  ["^a", "my", ["a\na"]],
  // indices
  ["a(b)?(c)", "d", ["xac"]],
  ["(?<x>a)|(?<y>b)", "dg", ["ab"]],
  ["(?<=(a))b", "d", ["ab"]],
  // replace patterns
  ["(\\w+)\\s(\\w+)", "", ["John Smith"]],
  ["(x)?y", "g", ["yxy"]],
  ["(?<n>b)", "g", ["abcb"]],
  // split
  [",", "", ["a,b,,c", ",", ""]],
  ["(,)", "", ["a,b"]],
  ["\\s*", "", ["a b  c"]],
  ["", "", ["abc", ""]],
  ["(?:)", "u", ["a😀b"]],
  ["a*?", "", ["abc"]],
  ["(a)|(b)", "", ["xaybz"]],
  ["x*", "", ["", "axbxxc"]],
  ["$", "", ["abc"]],
  ["^", "m", ["a\nb"]],
  // backtracking
  ["^(a+)+$", "", ["aaaaaaaaaaaaab"]],
  ["(a|b|ab)*c", "", ["abababc"]],
  ["^(?:a|ab)(?:c|bcd)(?:d*)$", "", ["abcd"]],
  ["((a)|b)+", "", ["aab"]],
  ["(?:x(a)|y(b))*", "", ["xaybxa"]],
  ["(a)|\\1b", "", ["b"]],
  ["(?:(?=(\\w))\\1)+", "", ["abc"]],
  ["(?<=(ab)+)c", "", ["ababc"]],
  ["(?<=(a|b)+)c", "", ["abc"]],
  ["(?<=(a\\w){2})c", "", ["axayc"]],
  ["(ab)*?c", "", ["ababc"]],
  ["(ab){2}", "g", ["ababab"]],
  ["(?:a\\w)+", "", ["abacad"]],
  ["(a.)+?$", "", ["abacad"]],
  ["(\\d\\d)*", "", ["12345"]],
  ["(x\\ud83d)+", "u", ["x\ud83d\ude00x\ud83d"]],
];

// patterns that must throw (or not) the same way as node; [pattern, flags]
const SYNTAX = [
  ["(", ""], [")", ""], ["a)", ""], ["(?", ""], ["(?a)", ""], ["(?<a", ""], ["(?<>a)", ""], ["(?<1a>a)", ""],
  ["(?<a>a)(?<a>b)", ""], ["[", ""], ["[a", ""], ["[z-a]", ""], ["[\\d-z]", "u"], ["[a-\\d]", "u"], ["*", ""],
  ["+a", ""], ["?", ""], ["a**", ""], ["a++", ""], ["a???", ""], ["a{2,1}", ""], ["{1}", ""], ["{1,2}", ""],
  ["a{1}{2}", ""], ["^*", ""], ["$+", ""], ["\\b*", ""], ["\\B{2}", ""], ["(?<=a)*", ""], ["(?<!a)+", ""],
  ["(?=a)*", "u"], ["(?!a)+", "u"], ["\\", ""], ["a\\", ""], ["[\\", ""], ["\\1", "u"], ["(a)\\2", "u"],
  ["\\k<a>", "u"], ["\\k", "u"], ["(?<a>.)\\k", ""], ["(?<a>.)\\k<b>", ""], ["(?<a>.)\\k<a", ""], ["\\k<a>(?<b>.)", ""],
  ["[\\k](?<a>)", ""], ["[\\k]", ""], ["\\k", ""], ["{", "u"], ["}", "u"], ["]", "u"], ["a{", "u"], ["a{1", "u"],
  ["\\c", "u"], ["\\c1", "u"], ["\\x1", "u"], ["\\u12", "u"], ["\\u{110000}", "u"], ["\\u{}", "u"], ["\\a", "u"],
  ["\\-", "u"], ["[\\-]", "u"], ["\\00", "u"], ["\\01", "u"], ["[\\1]", "u"], ["[\\B]", "u"], ["[\\c1]", "u"],
  ["\\p{L}", "u"], ["\\p{Foo}", "u"], ["\\p{L", "u"], ["\\p", "u"], ["\\p{Script=Foo}", "u"], ["\\p{sc=Latn}", "u"],
  ["\\p{scx=Latin}", "u"], ["\\p{gc=Latin}", "u"], ["\\p{Script}", "u"], ["\\p{Latin}", "u"], ["\\p{Lu=Lu}", "u"],
  ["\\p{General_Category=L}", "u"], ["\\p{Alphabetic=Yes}", "u"], ["\\p{ASCII_Hex_Digit}", "u"], ["\\p{digit}", "u"],
  ["\\p{punct}", "u"], ["\\p{Combining_Mark}", "u"], ["\\p{LC}", "u"], ["\\p{Cased_Letter}", "u"],
  ["\\p{sc=Zyyy}", "u"], ["\\p{scx=Qaai}", "u"], ["\\p{Script=Qaac}", "u"], ["\\p{SLatin}", "u"], ["\\p{XLatn}", "u"],
  ["\\p{gc=Alpha}", "u"], ["\\P{Any}", "u"], ["[\\p{L}-z]", "u"], ["\\p{ any}", "u"],
  ["a", "gg"], ["a", "x"], ["a", "v"], ["a", "dgimsuy"], ["a", "G"], ["a", " "],
  ["a{2147483648}", ""], ["a{2147483648,2147483647}", ""], ["a{99999999999999999999}", ""],
  ["(?:a", ""], ["(?=a", ""], ["(?<=a", ""], ["a|*", ""], ["(*)", ""], ["(|)", ""], ["()", ""],
  ["[]]", "u"], ["[^]", "u"], ["(?<a>a)|(?<b>b)", ""], ["(?<\\u0030>a)", ""], ["(?<a\\u0030>a)", ""],
  ["(?<\\x61>a)", ""], ["(?<a-b>a)", ""], ["\\u{1F600}", ""], ["[\\u{1F600}]", ""], ["\\8", "u"], ["[\\8]", "u"],
  ["😀{2}", "u"], ["(?i:a)", ""], ["(?-i:a)", ""], ["\\p{Lu}", ""], ["[a-\\s]", ""], ["\\c0", ""],
];

for (const [src, flags, subjects] of CASES) for (const s of subjects) compareCase(src, flags, s, "case");
const handCount = checks;

let syntaxChecks = 0;
for (const [src, flags] of SYNTAX) {
  syntaxChecks++;
  const a = attempt(() => { new MyRegExp(src, flags); return 1; });
  const b = attempt(() => { new NRegExp(src, flags); return 1; });
  // node accepts the v flag; this library does not implement it
  if (flags.includes("v")) {
    if (a !== "throw SyntaxError") fail(`syntax /${src}/${flags}: v must be refused, got ${a}`);
    continue;
  }
  if (a !== b) fail(`syntax /${src}/${flags}: ours ${a}, node ${b}`);
}

// ------------------------------------------------------ object behaviour --

function evalBoth(code) {
  checks++;
  const a = attempt(() => vm.runInContext(code, g));
  const nctx = vm.createContext({});
  const b = attempt(() => vm.runInContext(code.replace(/\bRegExp\b/g, "RegExp"), nctx));
  if (a !== b) fail(`eval ${code}\n   ours: ${a}\n   node: ${b}`);
}
const MISC = [
  `var r = new RegExp("a","g"); [RegExp(r) === r, new RegExp(r) === r, RegExp(r, "i") === r, String(RegExp(r, "i"))]`,
  `var r = new RegExp("a/b\\n", "gimsuyd"); [r.source, r.flags, String(r), r.toString()]`,
  `[RegExp.prototype.source, RegExp.prototype.flags, RegExp.prototype.global, String(RegExp.prototype)]`,
  `[new RegExp().source, new RegExp(undefined).source, new RegExp(undefined, undefined).flags, new RegExp(null).source, new RegExp(123).source]`,
  `[RegExp("a", undefined).flags, RegExp("[/]").source, RegExp("\\\\/").source, RegExp("\\n").source, RegExp("\\\\\\n").source]`,
  `var r = new RegExp("a"); [Object.keys(r), Object.getOwnPropertyDescriptor(r, "lastIndex").writable, Object.getOwnPropertyDescriptor(r, "lastIndex").enumerable, typeof Object.getOwnPropertyDescriptor(RegExp.prototype, "global").get]`,
  `var r = new RegExp("a", "g"); r.lastIndex = 5; [r.exec("aaaaaa").index, r.lastIndex, r.exec("aaaaaa"), r.lastIndex]`,
  `var r = new RegExp("a", "g"); r.lastIndex = -3; [r.exec("aa").index, r.lastIndex]`,
  `var r = new RegExp("a", "g"); r.lastIndex = "1"; [r.exec("aa").index, r.lastIndex]`,
  `var r = new RegExp("a"); r.lastIndex = 1; [r.exec("aa").index, r.lastIndex]`,
  `var r = new RegExp("a", "y"); r.lastIndex = 1; [r.test("ba"), r.lastIndex, r.test("ba"), r.lastIndex]`,
  `var r = new RegExp(".", "gu"); r.lastIndex = 1; var m = r.exec("\\ud83d\\ude00"); [m.index, m[0].length, r.lastIndex]`,
  `var r = new RegExp("\\\\udc00", "gu"); r.lastIndex = 1; [r.exec("\\ud83d\\udc00"), r.lastIndex]`,
  `var m = new RegExp("(?<a>x)(y)").exec("xy"); [Object.keys(m), Object.getPrototypeOf(m.groups) === null, m.groups.a, m.length]`,
  `var m = new RegExp("(?<a>x)(y)", "d").exec("zxy"); [Object.keys(m), m.indices, Object.keys(m.indices), m.indices.groups.a]`,
  `var m = new RegExp("x").exec("x"); [m.groups, "groups" in m, "indices" in m]`,
  `try { RegExp.prototype.exec.call({}, "a") } catch (e) { e instanceof TypeError }`,
  `try { RegExp.prototype.global } catch (e) { "t" }`,
  `try { Object.getOwnPropertyDescriptor(RegExp.prototype, "global").get.call({}) } catch (e) { e.name }`,
  `try { RegExp.prototype.test.call(1, "a") } catch (e) { e.name }`,
  `try { new RegExp("a", "gg") } catch (e) { e.name }`,
  `try { "a".matchAll(new RegExp("a")) } catch (e) { e.name }`,
  `try { "a".replaceAll(new RegExp("a"), "b") } catch (e) { e.name }`,
  `try { String.prototype.match.call(null, "a") } catch (e) { e.name }`,
  `try { String.prototype.replace.call(undefined, "a", "b") } catch (e) { e.name }`,
  `"aaa".replaceAll("a", "$&$&")`,
  `"aaa".replaceAll("", "-")`,
  `"".replaceAll("", "-")`,
  `"abc".replaceAll("b", function (m, p, s) { return [m, p, s].join("|") })`,
  `"abcb".replace("b", "[$&$\`$'$$$1$<x>]")`,
  `"abc".replace("", "-")`,
  `"abc".replace("x", "-")`,
  `"a.b.c".replace(".", "!")`,
  `"aNaN".replace(NaN, "!")`,
  `"undefined".replace(undefined, "!")`,
  `"abc".replace("b", 12)`,
  `"abc".match("b")`,
  `"a.c".match(".")`,
  `"abc".match()`,
  `"abc".match(undefined)`,
  `"abc".match(null)`,
  `"a1b2".search("\\\\d")`,
  `"abc".search()`,
  `"null".search(null)`,
  `"a+b".split("+")`,
  `"a,b,c".split(",", 2)`,
  `"abc".split("")`,
  `"abc".split()`,
  `"abc".split(undefined, 0)`,
  `"a,b".split(new RegExp(","), -1)`,
  `"a,b".split(new RegExp(","), 0)`,
  `"a,b,c".split(new RegExp(","), 4294967298)`,
  `"a,b,c".split(new RegExp("(,)"), 2)`,
  `"abc".split(new RegExp(""), 2)`,
  `"".split(new RegExp(""))`,
  `"".split(new RegExp("a"))`,
  `var it = "a1b2".matchAll(new RegExp("\\\\d", "g")); var a = it.next(), b = it.next(), c = it.next(); [a.value[0], a.value.index, b.value[0], c.done, c.value, it.next().done]`,
  `var it = "a1b2".matchAll("\\\\d"); [it.next().value[0], it.next().value[0], it.next().done]`,
  `var r = new RegExp("\\\\d", "g"); r.lastIndex = 2; var it = "1234".matchAll(r); [it.next().value.index, r.lastIndex]`,
  `var r = new RegExp("a", "g"); r.lastIndex = 3; ["aaa".replace(r, "b"), r.lastIndex]`,
  `var r = new RegExp("a"); r.lastIndex = 3; ["aaa".replace(r, "b"), r.lastIndex]`,
  `var r = new RegExp("a", "y"); r.lastIndex = 1; ["aaa".replace(r, "b"), r.lastIndex]`,
  `var r = new RegExp("a", "g"); r.lastIndex = 3; ["aaa".search(r), r.lastIndex]`,
  `var r = new RegExp("a", "g"); r.lastIndex = 3; ["baa".match(r), r.lastIndex]`,
  `var r = new RegExp("a", "y"); ["baa".match(r), r.lastIndex]`,
  `var r = new RegExp("a", "y"); ["aab".split(r), r.lastIndex]`,
  `"x".replace(new RegExp("x"), function () { return arguments.length })`,
  `"x".replace(new RegExp("(?<n>x)"), function () { var g = arguments[arguments.length - 1]; return typeof g + g.n })`,
  `"abc".replace(new RegExp("(?<n>b)"), "[$<n>][$<m>][$<n]")`,
  `"abc".replace(new RegExp("(b)"), "[$<n>]")`,
  `"abc".replace(new RegExp("b"), "$")`,
  `"abc".replace(new RegExp("b"), "$$$")`,
  `"abc".replace(new RegExp("(b)"), "$11$1$01$001")`,
  `"abcdefghijkl".replace(new RegExp("(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)"), "$11-$10-$1-$12-$011-$100")`,
  `var r = new RegExp("a", "g"); r.exec = function (s) { return null }; ["aaa".replace(r, "b"), r.test("a")]`,
  `var r = new RegExp("a"); r.exec = function (s) { return { 0: "zz", length: 1, index: 1 } }; ["xaaa".replace(r, "b"), r.test("q")]`,
  `var r = new RegExp("b"); r.compile("c", "g"); [r.source, r.flags, r.lastIndex, "abc".replace(r, "!")]`,
  `var r = new RegExp("(a)|b", "g"); var out = []; var m; while ((m = r.exec("ab")) !== null) out.push(m[1], m.index); out`,
  `new RegExp("a", "g") instanceof RegExp`,
  `RegExp("a") instanceof RegExp`,
  `RegExp.prototype.constructor === RegExp`,
  `typeof RegExp.prototype.exec`,
  `new RegExp("^[\\\\w.+-]+@[\\\\w-]+\\\\.[\\\\w.]+$").test("foo.bar@example.com")`,
  `"2020-01-02".replace(new RegExp("(\\\\d+)-(\\\\d+)-(\\\\d+)"), "$3/$2/$1")`,
  `"aaaa".replace(new RegExp("a*?", "g"), "-")`,
  `"\\ud83d\\ude00".replace(new RegExp("", "gu"), "-")`,
  `"\\ud83d\\ude00".replace(new RegExp("", "g"), "-")`,
  `"\\ud83d\\ude00".split(new RegExp("", "u"))`,
  `"\\ud83d\\ude00".split(new RegExp(""))`,
  `"\\ud83d\\ude00".match(new RegExp("", "gu"))`,
  `var s = ""; for (var i = 0; i < 3000; i++) s += "ab"; s.replace(new RegExp("a", "g"), "").length`,
  `var s = ""; for (var i = 0; i < 20000; i++) s += "a"; [new RegExp("a*").exec(s)[0].length, new RegExp("a*?$").exec(s)[0].length, new RegExp("[ab]+").exec(s)[0].length]`,
  `var s = ""; for (var i = 0; i < 2000; i++) s += "a"; new RegExp("(?:a)+").exec(s)[0].length`,
  `var s = ""; for (var i = 0; i < 20000; i++) s += "ab"; [new RegExp("(ab)+").exec(s)[1], new RegExp("(?:ab)*c|b").exec(s).index, new RegExp("(a\\w)*?$").exec(s)[0].length]`,
];
for (const code of MISC) evalBoth(code);

// -------------------------------------------- tables: case, properties --

let tableChecks = 0;
function tableCheck(src, flags, subject) {
  tableChecks++;
  let a, b;
  try { a = new MyRegExp(src, flags).test(subject); } catch (e) { a = "throw " + e.name; }
  try { b = new NRegExp(src, flags).test(subject); } catch (e) { b = "throw " + e.name; }
  if (a !== b) fail(`table /${src}/${flags} on ${JSON.stringify(subject)}: ours ${a}, node ${b}`);
}
const hex4 = (c) => "\\u" + c.toString(16).padStart(4, "0");
// every code unit against its case variants, both modes
for (let c = 0; c < 0x10000; c++) {
  const s = String.fromCharCode(c);
  const variants = new Set([s.toUpperCase(), s.toLowerCase(), s.toUpperCase().toLowerCase()]);
  for (const v of variants) {
    if (v.length !== 1 || v === s) continue;
    tableCheck("^" + hex4(c) + "$", "i", v);
    tableCheck("^[" + hex4(c) + "]$", "i", v);
    if (c < 0xd800 || c > 0xdfff) tableCheck("^" + hex4(c) + "$", "iu", v);
  }
}
for (let c = 0x10000; c < 0x20000; c++) {
  const s = String.fromCodePoint(c);
  const l = s.toLowerCase(), u = s.toUpperCase();
  if (l !== s) tableCheck("^\\u{" + c.toString(16) + "}$", "iu", l);
  if (u !== s) tableCheck("^\\u{" + c.toString(16) + "}$", "iu", u);
}
// class ranges under i, over a sweep of ranges
for (let lo = 0x40; lo < 0x3000; lo += 97) {
  const hi = lo + 40;
  for (let c = lo - 50; c < hi + 50; c += 3) {
    tableCheck("^[" + hex4(lo) + "-" + hex4(hi) + "]$", "i", String.fromCharCode(c).toUpperCase().charAt(0));
    tableCheck("^[^" + hex4(lo) + "-" + hex4(hi) + "]$", "iu", String.fromCharCode(c).toLowerCase().charAt(0));
  }
}
// \p{...}: every alias, sampled code points
const aliasNames = vm.runInContext("__regexp_alias('L'); Object.keys(__regexp_palias)", g);
const samples = [];
for (let c = 0; c < 0x3000; c += 1) samples.push(c);
for (let c = 0x3000; c <= 0x10ffff; c += c < 0x30000 ? 37 : 4099) samples.push(c);
let propNames = 0;
for (const key of aliasNames) {
  let p;
  if (key.startsWith("S") && /^S[A-Z]/.test(key) && vm.runInContext("__regexp_palias[" + JSON.stringify(key) + "]", g).startsWith("sc:")) p = ["Script=" + key.slice(1), "sc=" + key.slice(1)];
  else if (/^X[A-Z]/.test(key) && vm.runInContext("__regexp_palias[" + JSON.stringify(key) + "]", g).startsWith("scx:")) p = ["Script_Extensions=" + key.slice(1), "scx=" + key.slice(1)];
  else p = [key];
  for (const name of p) {
    propNames++;
    const mine = new MyRegExp("^\\p{" + name + "}$", "u"), nat = new NRegExp("^\\p{" + name + "}$", "u");
    const step = key.length % 7 + 1; // vary the sample per property
    for (let i = key.length % step; i < samples.length; i += step) {
      tableChecks++;
      const s = String.fromCodePoint(samples[i]);
      if (mine.test(s) !== nat.test(s)) {
        fail(`property \\p{${name}} at U+${samples[i].toString(16)}: ours ${mine.test(s)}`);
        break;
      }
    }
  }
}
for (const name of ["Any", "ASCII", "Assigned"]) {
  const mine = new MyRegExp("^\\P{" + name + "}$", "u"), nat = new NRegExp("^\\P{" + name + "}$", "u");
  for (const c of samples) {
    tableChecks++;
    const s = String.fromCodePoint(c);
    if (mine.test(s) !== nat.test(s)) { fail(`property \\P{${name}} at U+${c.toString(16)}`); break; }
  }
}

// ---------------------------------------------------------------- random --

let seed = Number(process.argv[3] || 12345);
function rnd(n) {
  // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
}
const pick = (a) => a[rnd(a.length)];

function randomPattern(depth, st) {
  const k = depth === 0 ? 6 + rnd(8) : rnd(depth > 3 ? 6 : 14);
  if (k <= 2) return pick(["a", "b", "a", "b", "A", ".", "\\n", "c", "é", "K", "k", "s", "ß", "ſ"]);
  if (k === 3) {
    if (rnd(3) === 0) return pick(["\\x61", "\\u0062", "\\cA", "\\cj", "\\0", "\\01", "\\141", "\\8", "\\k", "\\p{L}", "\\P{Ll}", "[\\b]",
      "[a-\\w]", "\\-", "{", "}", "]", "a{,2}", "\\c", "[\\c1]", "[\\01-\\x62]", "\\u{62}", "\\p{Script=Latin}", "[\\p{Lu}a]",
      "(", ")", "[", "*", "\\", "a{2,1}", "(?<n9>a)", "\\k<n1>", "[\\d-]", "[^\\s\\d]", "[\\W\\d]", "[^\\D]", "\\uD83D\\uDE00", "[\\uD83D\\uDE00]"]);
    return pick(["[ab]", "[^a]", "[a-c]", "\\w", "\\W", "\\d", "\\s", "[\\w\\n]", "[^\\Wb]", "\\S", "[A-b]", "\\u{1F600}", "😀", "\\ud83d", "[\\ude00a]", "[^k]", "[à-ÿ]", "[K-L]"]);
  }
  if (k === 4) return pick(["^", "$", "\\b", "\\B"]);
  if (k === 5) {
    if (st.groups > 0 && rnd(2)) return "\\" + (1 + rnd(st.groups + 1));
    if (st.names.length && rnd(2)) return "\\k<" + pick(st.names) + ">";
    return pick(["a", "b"]);
  }
  const inner = () => randomPattern(depth + 1, st);
  switch (k) {
    case 6: case 7: { // sequence
      return inner() + inner() + (rnd(2) ? inner() : "");
    }
    case 8: return inner() + "|" + inner();
    case 9: {
      st.groups++;
      if (rnd(3) === 0) {
        const n = "n" + st.groups;
        st.names.push(n);
        return "(?<" + n + ">" + inner() + ")";
      }
      return "(" + inner() + ")";
    }
    case 10: return "(?:" + inner() + ")";
    case 11: return "(" + pick(["?=", "?!", "?<=", "?<!"]) + inner() + ")";
    default: {
      const a = inner();
      const atom = a.length === 1 || /^\(.*\)$/.test(a) && !/^\(\?<?[=!]/.test(a) ? a : "(?:" + a + ")";
      return atom + pick(["*", "+", "?", "{2}", "{0,2}", "{1,}", "*?", "+?", "??", "{1,3}?", "{0}"]);
    }
  }
}
function randomSubject() {
  const n = rnd(13);
  let s = "";
  for (let i = 0; i < n; i++) s += pick(["a", "b", "a", "b", "A", "B", "c", "\n", " ", "_", "1", "😀", "\ude00", "ſ",
    "é", "É", "K", "K", "k", "s", "S", "ß", "ẞ", "\ud83d", "{", "-", "\x01", " "]);
  return s;
}
function randomFlags() {
  let f = "";
  for (const c of "dgimsuy") if (rnd(c === "g" || c === "i" ? 2 : 4) === 0) f += c;
  return f;
}
const RANDOM = Number(process.argv[2] || 20000);
let randomChecks = 0;
for (let i = 0; i < RANDOM; i++) {
  const st = { groups: 0, names: [] };
  const src = randomPattern(0, st);
  const flags = randomFlags();
  randomChecks++;
  let template = "";
  for (let j = rnd(5); j > 0; j--) template += pick(["$&", "$1", "$2", "$3", "$10", "$01", "$00", "$0", "$<n1>", "$<n2>", "$<", "$", "$$", "$`", "$'", "x", "$<n1", "$<>", "$9", "$1$"]);
  compareCase(src, flags, randomSubject(), "random", template);
}

console.log(`hand-written cases: ${handCount} (pattern, flags, subject) triples, each ~12 operations`);
console.log(`syntax cases: ${syntaxChecks}; object/string behaviour cases: ${MISC.length}`);
console.log(`table checks (case-insensitive, \\p{} over ${propNames} property names): ${tableChecks}`);
console.log(`random patterns: ${randomChecks}`);
console.log(`mismatches: ${fails}`);
for (const f of failures) console.log("  " + f);
process.exit(fails ? 1 : 0);
