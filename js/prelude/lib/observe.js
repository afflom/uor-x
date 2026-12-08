// The observer: one canonical string for a program's outcome. It is ES5 so
// that it runs through the same front end and lowering as the program, and
// natively in node, and the two strings are compared byte for byte. It is
// part of the prelude, so the realm every program starts from already holds
// it; prelude/observe.js, put after each corpus program, calls it.
// A number is observed by its binary64 bit pattern (__numberBits), so the
// comparison never depends on Number::toString. An object is observed in
// full; one that contains itself is observed as "<cycle>" where it recurs.
// `open` lists the objects being observed, outermost first.
function __observe(v, open) {
  if (v === undefined) return "u";
  if (v === null) return "n";
  var t = typeof v;
  if (t === "boolean") return v ? "true" : "false";
  // NaN's bit pattern is not observable in ECMAScript except through typed
  // arrays, and V8's varies by operation, so every NaN is observed as one.
  if (t === "number") return v !== v ? "NaN" : "d" + __numberBits(v);
  if (t === "string") return "s" + v.length + ":" + v;
  if (t === "function") return "f";
  if (t === "symbol") return "y" + String(v);
  for (var o = 0; o < open.length; o++) if (open[o] === v) return "<cycle>";
  var inner = open.concat([v]);
  if (v instanceof Error) return "E" + __observe(v.name, inner) + __observe(v.message, inner);
  var out;
  if (Array.isArray(v)) {
    out = "[";
    for (var i = 0; i < v.length; i++) {
      if (i > 0) out = out + ",";
      out = out + __observe(v[i], inner);
    }
    return out + "]";
  }
  var keys = Object.keys(v);
  out = "{";
  for (var j = 0; j < keys.length; j++) {
    if (j > 0) out = out + ",";
    out = out + __observe(keys[j], inner) + ":" + __observe(v[keys[j]], inner);
  }
  return out + "}";
}
// The program's main()'s outcome, observed; a thenable result is "pending"
// until it settles, after the job queue has run (the host runs it when the
// script ends), and then observed into the program's global `__result`
function __observeMain() {
  var v;
  try {
    v = main();
  } catch (e) {
    return "throw " + __observe(e, []);
  }
  if ((typeof v === "object" || typeof v === "function") && v !== null && typeof v.then === "function") {
    v.then(
      function (x) { __result = "return " + __observe(x, []); },
      function (e) { __result = "throw " + __observe(e, []); }
    );
    return "pending";
  }
  return "return " + __observe(v, []);
}
