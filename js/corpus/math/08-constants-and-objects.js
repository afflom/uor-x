function main() {
  var names = ["E", "LN10", "LN2", "LOG10E", "LOG2E", "PI", "SQRT1_2", "SQRT2"];
  var out = [];
  for (var i = 0; i < names.length; i++) {
    var d = Object.getOwnPropertyDescriptor(Math, names[i]);
    out.push([names[i], d.value, d.writable, d.enumerable, d.configurable]);
  }
  var err;
  try { Math.PI = 3; } catch (e) { err = e; }
  out.push([err instanceof TypeError, Math.PI]);
  var fns = ["sin", "atan2", "pow", "hypot", "imul", "fround", "log1p", "random"];
  for (var j = 0; j < fns.length; j++) {
    var f = Math[fns[j]], fd = Object.getOwnPropertyDescriptor(Math, fns[j]);
    out.push([f.name, f.length, typeof f, fd.writable, fd.enumerable, fd.configurable]);
  }
  out.push(Object.keys(Math).length);
  var order = [];
  function v(tag, x) { return { valueOf: function () { order.push(tag); return x; } }; }
  out.push([Math.atan2(v("y", 1), v("x", -1)), Math.max(v("a", 1), v("b", 2)), Math.hypot(v("p", 3), v("q", 4)), order.join(",")]);
  var thrown;
  try { Math.sin({ valueOf: function () { throw new RangeError("no"); } }); } catch (e) { thrown = e.name; }
  out.push(thrown);
  return out;
}
