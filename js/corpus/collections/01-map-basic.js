function main() {
  var r = [];
  var m = new Map();
  r.push(m.size, m.set("a", 1) === m, m.size);
  m.set(1, "one").set("1", "string one").set(true, "t").set(null, "n").set(undefined, "u");
  r.push(m.get(1), m.get("1"), m.get(true), m.get(null), m.get(undefined), m.get("missing"), m.size);
  r.push(m.has(1), m.has(2), m.delete(1), m.delete(1), m.has(1), m.size);
  m.set("a", 100);
  var seen = [];
  m.forEach(function (v, k, self) { seen.push(String(k) + "=" + String(v) + (self === m ? "" : "!")); });
  r.push(seen.join(" "));
  m.clear();
  r.push(m.size, m.get("a"));
  var m2 = new Map([["x", 1], ["y", 2], ["x", 3]]);
  r.push(m2.size, m2.get("x"));
  return r;
}
