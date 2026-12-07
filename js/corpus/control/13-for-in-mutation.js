function main() {
  var o = { a: 1, b: 2, c: 3, d: 4 };
  var seen = [];
  for (var k in o) {
    seen.push(k);
    if (k === "a") { delete o.c; o.e = 5; }
  }
  var proto = { p1: 1, shared: 2 };
  var child = Object.create(proto);
  child.own = 3; child.shared = 4;
  Object.defineProperty(child, "hidden", { value: 5, enumerable: false });
  var ks = [], own = [];
  for (var k2 in child) { ks.push(k2); if (child.hasOwnProperty(k2)) own.push(k2); }
  var arr = [10, 20, 30]; arr.extra = 1;
  var ak = [];
  for (var k3 in arr) ak.push(k3 + ":" + typeof k3);
  var none = [];
  for (var k4 in null) none.push(k4);
  for (var k5 in undefined) none.push(k5);
  for (var k6 in "hi") none.push(k6);
  return [seen.join(""), ks.join(","), own.join(","), ak.join(","), none.join(",")];
}
