// Differential test of prelude/lib/collections.js against node's own Map,
// Set, WeakMap and WeakSet: edge cases, then random operation sequences
// (with live iterators and forEach callbacks that mutate) run on both and
// compared step by step. Run: node prelude/tests/collections.test.mjs [N]
import { loadRestricted, frontEndUnsupported } from "./restricted.mjs";

const g = loadRestricted(["collections"]);
const N = Number(process.argv[2] || 3000);
let checks = 0, fails = 0;
const failures = [];

function same(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object" && "done" in a && "done" in b)
    return Object.keys(a).join() === Object.keys(b).join() && same(a.value, b.value) && same(a.done, b.done);
  return false;
}
function show(v) {
  if (Array.isArray(v)) return "[" + v.map(show).join(",") + "]";
  if (Object.is(v, -0)) return "-0";
  if (typeof v === "string") return JSON.stringify(v);
  if (v && typeof v === "object") {
    if ("done" in v) return "{value:" + show(v.value) + ",done:" + v.done + "}";
    return "obj" + (v.tag === undefined ? "" : v.tag);
  }
  return String(v);
}
function check(label, got, want) {
  checks++;
  if (!same(got, want)) {
    fails++;
    if (failures.length < 20) failures.push(label + ": got " + show(got) + " want " + show(want));
  }
}
function outcome(f) {
  try { return { ok: f() }; } catch (e) { return { err: e && e.constructor && e.constructor.name }; }
}
function checkOutcome(label, f1, f2) {
  const a = outcome(f1), b = outcome(f2);
  if ("err" in b) {
    checks++;
    if (a.err !== b.err) { fails++; if (failures.length < 20) failures.push(label + ": got " + (a.err || "value " + show(a.ok)) + " want " + b.err); }
  } else if ("err" in a) { checks++; fails++; if (failures.length < 20) failures.push(label + ": threw " + a.err); }
  else check(label, a.ok, b.ok);
}

// -------------------------------------------------------- edge cases --
const M = g.Map, S = g.Set;
checkOutcome("Map()", () => M(), () => Map());
checkOutcome("Set()", () => S(), () => Set());
checkOutcome("WeakMap()", () => g.WeakMap(), () => WeakMap());
checkOutcome("new Map(5)", () => new M(5), () => new Map(5));
checkOutcome("new Map([1])", () => new M([1]), () => new Map([1]));
checkOutcome("new Map(['ab'])", () => new M(["ab"]), () => new Map(["ab"]));
checkOutcome("new Set('a\\ud83d\\ude00b')", () => [...iter(new S("a😀b").values())], () => [...new Set("a😀b").values()]);
checkOutcome("new Set({})", () => new S({}), () => new Set({}));
checkOutcome("new Map(null).size", () => new M(null).size, () => new Map(null).size);
checkOutcome("new Map(undefined).size", () => new M(undefined).size, () => new Map(undefined).size);
checkOutcome("Map from Map", () => [...iter(new M(new M([[1, 2], [3, 4]])).entries())], () => [...new Map(new Map([[1, 2], [3, 4]])).entries()]);
checkOutcome("Set from Set", () => [...iter(new S(new S([1, 2, 1])).values())], () => [...new Set(new Set([1, 2, 1])).values()]);
checkOutcome("Set from Map", () => [...iter(new S(new M([[1, 2]])).values())], () => [...new Set(new Map([[1, 2]])).values()]);
checkOutcome("Map from iterator", () => [...iter(new M(new M([[1, 2]]).entries()).entries())], () => [...new Map(new Map([[1, 2]]).entries()).entries()]);
checkOutcome("size on proto", () => M.prototype.size, () => Map.prototype.size);
checkOutcome("get on Set", () => M.prototype.get.call(new S(), 1), () => Map.prototype.get.call(new Set(), 1));
checkOutcome("has on {}", () => S.prototype.has.call({}, 1), () => Set.prototype.has.call({}, 1));
checkOutcome("forEach non-callable", () => new M().forEach(5), () => new Map().forEach(5));
checkOutcome("forEach empty non-callable", () => new S().forEach(), () => new Set().forEach());
checkOutcome("WeakMap set 1", () => new g.WeakMap().set(1, 2), () => new WeakMap().set(1, 2));
checkOutcome("WeakSet add 's'", () => new g.WeakSet().add("s"), () => new WeakSet().add("s"));
checkOutcome("WeakMap get 1", () => new g.WeakMap().get(1), () => new WeakMap().get(1));
checkOutcome("WeakMap has 1", () => new g.WeakMap().has(1), () => new WeakMap().has(1));
checkOutcome("WeakSet delete 1", () => new g.WeakSet().delete(1), () => new WeakSet().delete(1));
checkOutcome("WeakMap([[1,2]])", () => new g.WeakMap([[1, 2]]), () => new WeakMap([[1, 2]]));
checkOutcome("WeakMap ops", () => { const k = {}, f = function () {}; const w = new g.WeakMap([[k, 1]]); w.set(f, 2); return [w.get(k), w.get(f), w.has({}), w.delete(k), w.has(k), w.delete(k)]; },
  () => { const k = {}, f = function () {}; const w = new WeakMap([[k, 1]]); w.set(f, 2); return [w.get(k), w.get(f), w.has({}), w.delete(k), w.has(k), w.delete(k)]; });
checkOutcome("WeakSet ops", () => { const k = {}; const w = new g.WeakSet([k]); return [w.has(k), w.add(k) === w, w.delete(k), w.has(k)]; },
  () => { const k = {}; const w = new WeakSet([k]); return [w.has(k), w.add(k) === w, w.delete(k), w.has(k)]; });
checkOutcome("lengths", () => [M.length, S.length, g.WeakMap.length, g.WeakSet.length, M.name, S.name, M.prototype.get.length, M.prototype.set.length, M.prototype.forEach.length, M.groupBy.length, S.prototype.union.length],
  () => [Map.length, Set.length, WeakMap.length, WeakSet.length, Map.name, Set.name, Map.prototype.get.length, Map.prototype.set.length, Map.prototype.forEach.length, Map.groupBy.length, Set.prototype.union.length]);
checkOutcome("keys===values", () => S.prototype.keys === S.prototype.values, () => Set.prototype.keys === Set.prototype.values);
checkOutcome("constructor", () => [new M().constructor === M, new S().constructor === S, Object.keys(new M([[1, 2]])).length], () => [new Map().constructor === Map, new Set().constructor === Set, Object.keys(new Map([[1, 2]])).length]);
checkOutcome("set returns this", () => { const m = new M(); return m.set(1, 2) === m; }, () => { const m = new Map(); return m.set(1, 2) === m; });
checkOutcome("subclass", () => { function Sub() { M.call(this); } Sub.prototype = Object.create(M.prototype); const s = new Sub(); s.set(1, 2); return [s.get(1), s.size, s instanceof M]; },
  () => { class Sub extends Map {} const s = new Sub(); s.set(1, 2); return [s.get(1), s.size, s instanceof Map]; });
checkOutcome("Map.call(map)", () => M.call(new M()), () => { throw new TypeError(); });
checkOutcome("groupBy", () => { const m = M.groupBy([1, 2, 3, 4, -0, 0, NaN, NaN], (x, i) => (x !== x ? NaN : x % 2 === 0 ? -0 : "odd" + i % 2)); return [...iter(m.entries())]; },
  () => { const m = Map.groupBy([1, 2, 3, 4, -0, 0, NaN, NaN], (x, i) => (x !== x ? NaN : x % 2 === 0 ? -0 : "odd" + i % 2)); return [...m.entries()]; });
checkOutcome("groupBy string", () => [...iter(M.groupBy("abca", (c) => c).entries())], () => [...Map.groupBy("abca", (c) => c).entries()]);
checkOutcome("groupBy null", () => M.groupBy(null, (x) => x), () => Map.groupBy(null, (x) => x));
checkOutcome("groupBy noncallable", () => M.groupBy([], 1), () => Map.groupBy([], 1));
checkOutcome("iterator done stays done", () => { const s = new S([1]); const it = s.values(); const a = it.next(), b = it.next(); s.add(2); return [a, b, it.next()]; },
  () => { const s = new Set([1]); const it = s.values(); const a = it.next(), b = it.next(); s.add(2); return [a, b, it.next()]; });
checkOutcome("iterator across clear", () => { const s = new S([1, 2, 3]); const it = s.values(); const a = it.next(); s.clear(); s.add(4); s.add(1); return [a, it.next(), it.next(), it.next()]; },
  () => { const s = new Set([1, 2, 3]); const it = s.values(); const a = it.next(); s.clear(); s.add(4); s.add(1); return [a, it.next(), it.next(), it.next()]; });
checkOutcome("iterator next on other", () => new M().keys().next.call(new S().values()), () => new Map().keys().next.call(new Set().values()));
checkOutcome("Map iterator proto shared", () => Object.getPrototypeOf(new M().keys()) === Object.getPrototypeOf(new M().entries()), () => Object.getPrototypeOf(new Map().keys()) === Object.getPrototypeOf(new Map().entries()));
checkOutcome("Object.keys of iterator result", () => Object.keys(new M([[1, 2]]).entries().next()), () => Object.keys(new Map([[1, 2]]).entries().next()));
const fr = Object.freeze({ tag: "frozen" }), fr2 = Object.freeze({ tag: "frozen2" });
checkOutcome("frozen keys", () => { const m = new M([[fr, 1], [fr2, 2]]); m.delete(fr); m.set(fr, 3); return [...iter(m.entries())].concat([m.get(fr), m.has(fr2), m.size]); },
  () => { const m = new Map([[fr, 1], [fr2, 2]]); m.delete(fr); m.set(fr, 3); return [...m.entries()].concat([m.get(fr), m.has(fr2), m.size]); });

// set methods
function setLike(arr, extra) {
  return Object.assign({ size: arr.length, has: (x) => arr.includes(x), keys: () => arr[Symbol.iterator]() }, extra || {});
}
const setMethods = ["union", "intersection", "difference", "symmetricDifference", "isSubsetOf", "isSupersetOf", "isDisjointFrom"];
function toArr(v) { return v && typeof v === "object" && typeof v.values === "function" ? [...iter(v.values())] : v; }
for (const m of setMethods) {
  checkOutcome(m + " non-object", () => new S([1])[m](5), () => new Set([1])[m](5));
  checkOutcome(m + " NaN size", () => new S([1])[m]({ size: "x", has() {}, keys() {} }), () => new Set([1])[m]({ size: "x", has() {}, keys() {} }));
  checkOutcome(m + " neg size", () => new S([1])[m]({ size: -1, has() {}, keys() {} }), () => new Set([1])[m]({ size: -1, has() {}, keys() {} }));
  checkOutcome(m + " no has", () => new S([1])[m]({ size: 1, keys() {} }), () => new Set([1])[m]({ size: 1, keys() {} }));
  checkOutcome(m + " no keys", () => new S([1])[m]({ size: 1, has() {} }), () => new Set([1])[m]({ size: 1, has() {} }));
  checkOutcome(m + " receiver", () => S.prototype[m].call(new M(), new S()), () => Set.prototype[m].call(new Map(), new Set()));
}

// iterate one of our iterators in the outer realm
function* iter(it) { for (;;) { const r = it.next(); if (r.done) return; yield r.value; } }

// --------------------------------------------------------- random ops --
let seed = 12345;
function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
function ri(n) { return Math.floor(rnd() * n); }
const objs = [];
for (let i = 0; i < 8; i++) objs.push({ tag: i });
objs.push(function () {}, [1, 2]);
const pool = [0, -0, NaN, 1, -1, 2, 0.1, 1e21, Infinity, -Infinity, "0", "1", "", "NaN", "a", "b", "__proto__", "constructor",
  "toString", "hasOwnProperty", true, false, "true", null, "null", undefined, "undefined", 5e-324, 2 ** 53, 2 ** 53 + 2, ...objs];
function key() { return rnd() < 0.85 ? pool[ri(pool.length)] : ri(1000) - 500; }

function runSequence(kind, steps) {
  const mine = kind === "Map" ? new M() : new S();
  const nat = kind === "Map" ? new Map() : new Set();
  const iters = [];
  for (let s = 0; s < steps; s++) {
    const op = ri(12), label = kind + " step " + s + " op " + op;
    if (op <= 2) {
      const k = key(), v = ri(100);
      if (kind === "Map") check(label + " set", mine.set(k, v) === mine, nat.set(k, v) === nat);
      else check(label + " add", mine.add(k) === mine, nat.add(k) === nat);
    } else if (op === 3 || op === 4) {
      const k = key();
      check(label + " delete " + show(k), mine.delete(k), nat.delete(k));
    } else if (op === 5) {
      const k = key();
      check(label + " has " + show(k), mine.has(k), nat.has(k));
      if (kind === "Map") check(label + " get " + show(k), mine.get(k), nat.get(k));
    } else if (op === 6) {
      if (ri(8) === 0) { mine.clear(); nat.clear(); }
      check(label + " size", mine.size, nat.size);
    } else if (op === 7) {
      const which = ["keys", "values", "entries"][ri(3)];
      iters.push([mine[which](), nat[which]()]);
    } else if (op === 8 || op === 9) {
      if (iters.length) {
        const i = ri(iters.length);
        check(label + " next", iters[i][0].next(), iters[i][1].next());
      }
    } else if (op === 10) {
      // forEach with mutation from inside the callback
      const plan = [];
      for (let j = 0; j < 40; j++) plan.push([ri(4), key(), ri(100)]);
      const logA = [], logB = [];
      const run = (coll, log) => {
        let j = 0;
        const ctx = { c: 0 };
        coll.forEach(function (v, k, self) {
          log.push(v, k, self === coll, this === ctx);
          if (j < plan.length) {
            const [o, kk, vv] = plan[j++];
            if (o === 0) kind === "Map" ? coll.set(kk, vv) : coll.add(kk);
            else if (o === 1) coll.delete(kk);
            else if (o === 2 && ri(20) === 0) coll.clear();
          }
        }, ctx);
      };
      const saved = seed;
      run(mine, logA);
      seed = saved;
      run(nat, logB);
      check(label + " forEach", logA, logB);
    } else {
      check(label + " all", [...iter(mine.entries())], [...nat.entries()]);
    }
  }
  check(kind + " final", [...iter(mine.entries())], [...nat.entries()]);
}
for (let i = 0; i < N; i++) {
  runSequence("Map", 60 + ri(100));
  runSequence("Set", 60 + ri(100));
}

// set methods on random sets and set-likes
for (let i = 0; i < N; i++) {
  const a = [], b = [];
  for (let j = ri(12); j > 0; j--) a.push(key());
  for (let j = ri(12); j > 0; j--) b.push(key());
  const m = setMethods[ri(setMethods.length)];
  const useSetLike = ri(2) === 0;
  const otherMine = useSetLike ? setLike(b) : new S(b), otherNat = useSetLike ? setLike(b) : new Set(b);
  checkOutcome("set method " + m + " " + show(a) + " " + show(b), () => toArr(new S(a)[m](otherMine)), () => { const r = new Set(a)[m](otherNat); return r instanceof Set ? [...r.values()] : r; });
}
// set methods: order of calls on a recording set-like
for (const m of setMethods) {
  for (const [a, b] of [[[1, 2, 3], [2, 3, 4, 5]], [[1, 2, 3, 4, 5], [2, 9]], [[1], [1]], [[], [1]], [[1, 2], []]]) {
    const rec = (log) => ({ get size() { log.push("size"); return b.length; }, get has() { log.push("get has"); return (x) => { log.push("has " + x); return b.includes(x); }; },
      get keys() { log.push("get keys"); return () => { log.push("keys()"); const it = b[Symbol.iterator](); return { next() { log.push("next"); return it.next(); }, return() { log.push("return"); return {}; } }; }; } });
    const l1 = [], l2 = [];
    const r1 = outcome(() => toArr(new S(a)[m](rec(l1)))), r2 = outcome(() => { const r = new Set(a)[m](rec(l2)); return r instanceof Set ? [...r.values()] : r; });
    check("set method log " + m + " " + show(a) + " " + show(b), l1, l2);
    check("set method result " + m + " " + show(a) + " " + show(b), r1.ok, r2.ok);
  }
}

const bad = await frontEndUnsupported("collections");
checks++;
if (bad.length) { fails++; failures.push("front end unsupported: " + JSON.stringify(bad)); }

console.log(`collections: ${checks} checks, ${fails} mismatches`);
for (const f of failures) console.log("  " + f);
process.exit(fails ? 1 : 0);
