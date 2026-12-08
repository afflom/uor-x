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
  // NaN's bit pattern is not observable in ECMAScript except through typed
  // arrays, and V8's varies by operation, so every NaN is observed as one.
  // (typeof v === a type of one kind is a test of v's kind: no typeof is made)
  if (typeof v === "number") return v !== v ? "NaN" : "d" + __numberBits(v);
  var t = typeof v;
  if (t === "string") return "s" + v.length + ":" + v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (v === undefined) return "u";
  if (v === null) return "n";
  if (t === "function") return "f";
  if (t === "symbol") return "y" + String(v);
  for (var o = 0; o < open.length; o++) if (open[o] === v) return "<cycle>";
  var inner = open.concat([v]);
  if (v instanceof Error) return "E" + __observe(v.name, inner) + __observe(v.message, inner);
  // an object's parts, each observed once, joined at the end
  var parts = [];
  if (Array.isArray(v)) {
    for (var i = 0, n = v.length; i < n; i++) parts[i] = __observe(v[i], inner);
    return "[" + parts.join(",") + "]";
  }
  var keys = Object.keys(v);
  for (var j = 0; j < keys.length; j++) parts[j] = __observe(keys[j], inner) + ":" + __observe(v[keys[j]], inner);
  return "{" + parts.join(",") + "}";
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
