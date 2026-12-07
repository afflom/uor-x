function main() {
  var r = [];
  var m = new Map();
  m.set(NaN, "nan");
  r.push(m.get(NaN), m.has(0 / 0), m.size);
  m.set(-0, "zero");
  r.push(m.get(0), m.get(-0), m.has(+0));
  var keys = m.keys();
  keys.next();
  var k = keys.next().value;
  r.push(k, 1 / k);
  var s = new Set([NaN, NaN, 0, -0, "0", 0]);
  r.push(s.size, s.has(-0), s.has("0"));
  var o1 = {}, o2 = {};
  var om = new Map([[o1, "first"], [o2, "second"]]);
  r.push(om.get(o1), om.get(o2), om.get({}), om.size);
  var f = function () {};
  om.set(f, "fn");
  r.push(om.get(f), Object.keys(o1).length, JSON.stringify(o1));
  return r;
}
