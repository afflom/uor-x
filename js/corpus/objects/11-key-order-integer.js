function main() {
  var o = {};
  o.b = 1; o["10"] = 2; o.a = 3; o["2"] = 4; o["-1"] = 5; o["01"] = 6; o["4294967295"] = 7; o["4294967294"] = 8; o[1.5] = 9; o[0] = 10;
  var ks = Object.keys(o);
  delete o.b; o.b = 11;
  var ks2 = [];
  for (var k in o) ks2.push(k);
  var lit = { z: 1, 3: 2, y: 3, 1: 4, "1e1": 5 };
  var a = ["x", "y"]; a.foo = 1; a[5] = "z";
  return [ks.join(","), ks2.join(","), Object.keys(lit).join(","), Object.keys(a).join(",")];
}
