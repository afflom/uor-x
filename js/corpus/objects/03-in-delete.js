function main() {
  var o = { a: 1, b: undefined };
  var r = ["a" in o, "b" in o, "c" in o, "toString" in o, o.hasOwnProperty("toString")];
  var d1 = delete o.a;
  var d2 = delete o.zzz;
  r.push(d1, d2, "a" in o, o.a);
  var arr = [1, 2, 3];
  r.push(0 in arr, 5 in arr, "length" in arr);
  return r;
}
