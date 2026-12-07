function main() {
  var r = [];
  var v = JSON.parse(' { "a" : [1, 2.5, -0, 1e400, "s\\u0041\\n"], "b": {"c": null, "d": true}, "a2": false } ');
  r.push(v.a[0], v.a[1], v.a[2], v.a[3], v.a[4], v.b.c, v.b.d, v.a2, Object.keys(v).join());
  r.push(JSON.parse('"\\ud800"').length, JSON.parse("123456789012345678901234567890"), JSON.parse("0.1"), JSON.parse("-1.5e-7"));
  var dup = JSON.parse('{"x": 1, "x": 2, "10": "ten", "2": "two"}');
  r.push(dup.x, Object.keys(dup).join());
  var proto = JSON.parse('{"__proto__": {"p": 1}}');
  r.push(Object.keys(proto).join(), proto.p, Object.getPrototypeOf(proto) === Object.prototype);
  var bad = ["", "{", "[1,]", "{\"a\":1,}", "01", "1.", ".5", "+1", "'s'", "\"\t\"", "nul", "[1] x", "\"\\x41\"", "NaN", "{a:1}"];
  for (var i = 0; i < bad.length; i++) {
    try { JSON.parse(bad[i]); r.push("parsed " + bad[i]); } catch (e) { r.push(e instanceof SyntaxError); }
  }
  r.push(JSON.parse(" \t\r\n7 \n"), JSON.parse(null), JSON.parse(12));
  return r;
}
