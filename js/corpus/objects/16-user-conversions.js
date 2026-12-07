function main() {
  var log = [];
  var a = { valueOf: function () { log.push("a.valueOf"); return 2; } };
  var b = { toString: function () { log.push("b.toString"); return "B"; } };
  var c = { valueOf: function () { return {}; }, toString: function () { log.push("c.toString"); return "7"; } };
  var bad = { valueOf: function () { return {}; }, toString: function () { return {}; } };
  var r = [a + 1, a * b === a * b, "" + b, a + b, c - 1, String(b), [a, b].join("-"), a < 3, a == 2, b == "B"];
  try { bad + 1; r.push("no"); } catch (e) { r.push(e instanceof TypeError); }
  var thrower = { valueOf: function () { throw new RangeError("v"); } };
  try { thrower + 1; } catch (e) { r.push(e.name); }
  var o = {}; o[b] = 5; r.push(Object.keys(o).join());
  r.push(log.join(","));
  for (var i = 0; i < 3; i++) r.push(a + i);
  return r;
}
