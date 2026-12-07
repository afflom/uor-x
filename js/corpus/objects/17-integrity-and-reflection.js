function main() {
  var r = [];
  function t(f) { try { return f(); } catch (e) { return e.name + ":" + e.message; } }
  var a = Object.freeze([1, 2, 3]);
  r.push(t(function () { a.push(4); }), t(function () { a.pop(); }), t(function () { a[0] = 9; }), t(function () { a.length = 0; }), t(function () { delete a[0]; }));
  var s = Object.seal([1, 2]);
  r.push(t(function () { s.push(1); }), t(function () { delete s[1]; }), t(function () { s[0] = 5; return s[0]; }));
  var o = Object.freeze({ x: 1, y: { z: 2 } });
  r.push(t(function () { o.x = 2; }), t(function () { o.w = 2; }), Object.isFrozen(o), Object.isSealed(o), Object.isExtensible(o), Object.isFrozen(o.y));
  var p = Object.preventExtensions({ q: 1 });
  r.push(t(function () { Object.defineProperty(p, "z", { value: 1 }); }), t(function () { p.q = 7; return p.q; }), Object.isSealed(p), Object.isFrozen({}), Object.isFrozen(Object.preventExtensions({})));
  r.push(Object.getOwnPropertyNames(function f(a, b) {}).join(), Object.getOwnPropertyNames([1, 2]).join(), Object.getOwnPropertyNames("ab").join());
  r.push(JSON_like(Object.entries({ a: 1, b: [2] })), Object.values({ a: 1, b: 2 }).join(), JSON_like(Object.assign({ a: 1 }, null, { b: 2 }, { a: 3 })));
  r.push(JSON_like(Object.fromEntries([["x", 1], ["y", 2]])), Object.is(0, -0), Object.is(NaN, NaN), ({ a: 1 }).propertyIsEnumerable("a"), [].propertyIsEnumerable("length"), Array.prototype.isPrototypeOf([]));
  function add(a, b, c) { return this.k + a + b + c; }
  var b = add.bind({ k: 1 }, 2);
  r.push(b(3, 4), b.length, b.name);
  function P(x) { this.x = x; }
  var BP = P.bind(null, 5); var inst = new BP();
  r.push(inst.x, inst instanceof P);
  r.push(Array.from("héllo").join("|"), Array.from({ length: 3 }, function (_, i) { return i * 2; }).join(), Array.of(7, 8).join());
  var sp = [1, 2, 3, 4, 5]; var rm = sp.splice(1, 2, "a", "b", "c");
  r.push(sp.join(), rm.join(), [1, 2, 3].splice(-1).join(), [1, [2, [3, [4]]]].flat(2).length, [1, 2].flatMap(function (x) { return [x, x * 10]; }).join());
  r.push([1, 2, 3, 4].findLast(function (x) { return x % 2; }), [1, 2, 3].findLastIndex(function (x) { return x > 5; }), [1, 2, 3].at(-1), [1, 2, 3, 4, 5].copyWithin(0, 3).join(), [3, 1, 2].toSorted().join(), [1, 2, 3].with(1, 9).join(), [1, 2].toReversed().join());
  r.push(2 ** 10, 10 ** -5, 3 ** 35, 5.6 ** 4, 2 ** -1, Math.pow(2, 0.5));
  return r;
}
function JSON_like(v) {
  if (Array.isArray(v)) return "[" + v.map(JSON_like).join(",") + "]";
  if (typeof v === "object" && v) return "{" + Object.keys(v).map(function (k) { return k + ":" + JSON_like(v[k]); }).join(",") + "}";
  return String(v);
}
