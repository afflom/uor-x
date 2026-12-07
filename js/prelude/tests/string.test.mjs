// Test prelude/lib/string.js (replace, replaceAll with a string to search
// for) against node's own, on edge cases and random strings over a small
// alphabet (so matches are frequent) with every replacement pattern.
//   node prelude/tests/string.test.mjs [count]
import vm from "node:vm";
import { load } from "./load.mjs";

const g = load(["string"]);
const SP = vm.runInContext("String.prototype", g), N = g.__native.stringProto;
const count = Number(process.argv[2] || 100000);
let checks = 0, fails = 0;
function check(label, s, a, b) {
  for (const k of ["replace", "replaceAll"]) {
    const got = SP[k].call(s, a, b), want = N[k].call(s, a, b);
    checks++;
    if (got !== want && ++fails <= 20) console.log("MISMATCH", k, JSON.stringify([label, s, a, b]), JSON.stringify(got), JSON.stringify(want));
  }
}
const ALPHA = "ab$&`'<>1-";
let seed = 0x9e3779b9;
const rnd = (n) => ((seed = (seed * 1664525 + 1013904223) >>> 0) % n);
const str = (max) => Array.from({ length: rnd(max + 1) }, () => ALPHA[rnd(ALPHA.length)]).join("");
for (const r of ["$$", "$&", "$`", "$'", "$0", "$1", "$01", "$<x>", "$", "x$", "$$$"])
  for (const [s, a] of [["", ""], ["abc", ""], ["abc", "b"], ["abcabc", "bc"], ["aaa", "aa"], ["abc", "z"]]) check("edge", s, a, r);
const fn = (m, at, str) => "[" + m + "@" + at + ":" + str.length + "]";
for (let i = 0; i < count; i++) {
  const s = str(12), a = str(3);
  check("random", s, a, str(6));
  check("function", s, a, fn);
}
console.log(`${checks} checks, ${fails} mismatches`);
process.exit(fails ? 1 : 0);
