function drain(it) {
  var out = [];
  for (var step = it.next(); !step.done; step = it.next()) out.push(step.value);
  return out;
}
function main() {
  var r = [];
  var m = new Map([["a", 1], ["b", 2], ["c", 3]]);
  r.push(JSON.stringify(drain(m.entries())), drain(m.keys()).join(), drain(m.values()).join());
  var it = m.keys();
  r.push(it.next().value);
  m.delete("b");
  m.set("d", 4);
  r.push(drain(it).join());
  var done = m.values();
  drain(done);
  m.set("e", 5);
  var last = done.next();
  r.push(last.done, last.value, Object.keys(last).join());
  var s = new Set([1, 2, 3]);
  var visited = [];
  s.forEach(function (v) {
    visited.push(v);
    if (v === 1) { s.delete(2); s.add(4); }
    if (v === 4) s.add(1);
  });
  r.push(visited.join());
  var c = new Set(["x", "y"]);
  var ci = c.values();
  ci.next();
  c.clear();
  c.add("z");
  r.push(drain(ci).join());
  r.push(JSON.stringify(drain(new Set(["p", "q"]).entries())));
  return r;
}
