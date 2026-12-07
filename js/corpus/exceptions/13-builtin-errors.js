function main() {
  var r = [];
  function t(fn) { try { fn(); return "ok"; } catch (e) { return [e instanceof TypeError, e instanceof ReferenceError, e instanceof Error, e.name]; } }
  r.push(t(function () { null.x; }));
  r.push(t(function () { var u; u.f(); }));
  r.push(t(function () { var o = { f: 1 }; o.f(); }));
  r.push(t(function () { notDefinedAnywhere + 1; }));
  r.push(t(function () { notDefinedAnywhere2 = 1; }));
  r.push(t(function () { new (function () {}.prototype.constructor)(); }));
  r.push(t(function () { var x = 3; new x(); }));
  r.push(t(function () { "abc".length = 5; }));
  r.push(t(function () { undefined[0] = 1; }));
  r.push(t(function () { "x" in "string"; }));
  r.push(t(function () { [].reduce(function () {}); }));
  r.push(t(function () { Object.defineProperty(1, "x", {}); }));
  r.push(t(function () { Object.create(5); }));
  r.push(t(function () { "a".repeat(-1); }));
  return r;
}
