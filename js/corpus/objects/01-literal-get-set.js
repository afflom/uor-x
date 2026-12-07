function main() {
  var o = { a: 1, "b c": 2, 3: "three" };
  o.d = 4;
  o["e"] = 5;
  o.a = 10;
  var k = "b c";
  return [o.a, o[k], o[3], o["3"], o.d, o.e, o.missing, o];
}
