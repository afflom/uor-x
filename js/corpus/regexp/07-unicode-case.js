function main() {
  var r = [];
  var smile = "😀";
  r.push(/^.$/.test(smile), /^.$/u.test(smile), (smile + "x").match(/./gu).length, (smile + "x").match(/./g).length);
  r.push(/\u{1F600}/u.test(smile), /\u{61}/.test("a"), /\u{2}/.test("uu"), /[\u{1F600}-\u{1F64F}]/u.test(smile));
  r.push(smile.split(/(?:)/u).length, smile.split(/(?:)/).length, smile.replace(/(?:)/gu, "-").length);
  r.push(/HELLO/i.test("hello"), /[a-z]+/i.exec("ABC def")[0], /ſ/i.test("s"), /ſ/iu.test("s"));
  r.push(/K/i.test("k"), /K/iu.test("k"), /\w/iu.test("ſ"), /\w/i.test("ſ"));
  r.push(/ß/iu.test("ẞ"), /σ/i.test("ς"), /(a)\1/i.test("aA"));
  r.push("café 中文 123".match(/\p{L}+/gu), "a1٣".match(/\p{Nd}/gu).length);
  r.push(/\p{Script=Greek}/u.test("α"), /\p{Script=Greek}/u.test("a"), /\P{Lu}/u.test("A"));
  r.push("École".match(/\p{Lu}/u)[0], /\s/.test(" "), /\s/.test("​"), /\s/.test("﻿"));
  return r;
}
