function main() {
  var r = [];
  var re = /(\d+)-(\d+)/;
  var m = re.exec("call 555-1234 now");
  r.push(m[0], m[1], m[2], m.index, m.input, m.length, m.groups);
  r.push(re.test("12-34"), re.test("abc"), /^abc$/.test("abc"), /^abc$/.test("abcd"));
  r.push(re.source, re.flags, re.global, re.ignoreCase, re.multiline, re.lastIndex);
  var f = /a\/b[/]/gimsuy;
  r.push(f.source, f.flags, f.global, f.ignoreCase, f.multiline, f.dotAll, f.unicode, f.sticky, f.hasIndices, String(f));
  r.push(String(new RegExp("")), String(new RegExp("\n")), new RegExp("a", "d").flags);
  r.push(/x/.exec("abc"), /(a)|(b)/.exec("b"));
  var s = RegExp("a+", "g");
  r.push(s instanceof RegExp, RegExp(s) === s, new RegExp(s) === s, new RegExp(s, "i").flags, new RegExp(s).source);
  // each evaluation of a literal is a new object
  var objs = [];
  for (var i = 0; i < 2; i++) objs.push(/q/g);
  r.push(objs[0] === objs[1]);
  return r;
}
