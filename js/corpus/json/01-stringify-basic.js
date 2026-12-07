function main() {
  var r = [];
  r.push(JSON.stringify({ a: 1, b: "two", c: [true, false, null], d: { e: -0, f: 1e21, g: 0.1 } }));
  r.push(JSON.stringify([undefined, function () {}, NaN, Infinity, -Infinity]));
  r.push(JSON.stringify({ u: undefined, f: function () {}, n: null }));
  r.push(JSON.stringify("plain"), JSON.stringify(42), JSON.stringify(null), JSON.stringify(undefined), JSON.stringify(true));
  r.push(JSON.stringify({ 2: "b", 1: "a", z: 1, y: 2, 10: "c" }));
  r.push(JSON.stringify([[], {}, [[]], { a: {} }]));
  return r;
}
