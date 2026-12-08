// Map, Set, WeakMap and WeakSet (ES2024 as in node 22, without the
// Symbol-keyed members: no @@iterator, @@toStringTag or @@species).
//
// Storage: each collection keeps its entries in insertion order in two
// arrays (keys, values). A deleted entry becomes a hole (the EMPTY
// sentinel), so positions never move while the collection lives and live
// iterators and forEach see later additions and skip deletions, as the
// spec's List of Records does. Positions are absolute: `base` is the
// absolute position of keys[0]. When the collection becomes empty (clear,
// or deleting the last entry) the arrays are dropped and `base` moves past
// them, so an iterator in progress continues with the entries added later.
// Lookup is O(1) on average: a dictionary (Object.create(null)) maps a hash
// of the key to its absolute position. A primitive's hash is its type and
// value (numbers by String(x), which is unique per value, with -0 already
// folded to +0 by SameValueZero); an object's hash is an id stored on the
// object in a non-enumerable property. Objects that cannot take a property
// (non-extensible ones, which only node can make) fall back to a linear
// list.

var __collections_EMPTY = {};
var __collections_ID = __symbolPrivate("collectionsId");
var __collections_nextId = 1;
var __collections_DATA = __symbolPrivate("collectionsData");
var __collections_ITER = __symbolPrivate("collectionsIter");
var __collections_hasOwn = Object.prototype.hasOwnProperty;

function __collections_isObject(x) {
  return (typeof x === "object" && x !== null) || typeof x === "function";
}

function __collections_isCallable(x) {
  return typeof x === "function";
}

function __collections_hidden(o, name, v) {
  Object.defineProperty(o, name, { value: v, writable: true, enumerable: false, configurable: false });
}

function __collections_newData(kind) {
  return { kind: kind, keys: [], vals: [], index: Object.create(null), base: 0, size: 0, linear: [] };
}

// The hash of a key; null for an object without an id (one that cannot
// take an id, or, when create is false, one never used as a key).
function __collections_hash(k, create) {
  var t = typeof k;
  if (t === "string") return "s" + k;
  if (t === "number") return "n" + k;
  if (t === "boolean") return k ? "t" : "f";
  if (k === undefined) return "u";
  if (k === null) return "l";
  if (t === "object" || t === "function") {
    if (__collections_hasOwn.call(k, __collections_ID)) return "o" + k[__collections_ID];
    if (!create) return null; // absent, unless it is in the linear list
    try {
      __collections_hidden(k, __collections_ID, __collections_nextId);
    } catch (e) {
      return null;
    }
    __collections_nextId++;
    return "o" + k[__collections_ID];
  }
  // symbols and bigints (node only)
  return null;
}

// The absolute position of key k, or -1.
function __collections_find(d, k) {
  return __collections_at(d, k, __collections_hash(k, false));
}
// The absolute position of key k of hash h, or -1.
function __collections_at(d, k, h) {
  if (h === null) {
    for (var i = 0; i < d.linear.length; i++) {
      var p = d.linear[i];
      if (d.keys[p - d.base] === k) return p;
    }
    return -1;
  }
  var pos = d.index[h];
  return pos === undefined ? -1 : pos;
}

// A key that is new is given its hash (an object its id) as it is added.
function __collections_add(d, k, v) {
  if (k === 0) k = 0; // -0 to +0
  var h = __collections_hash(k, true), p = __collections_at(d, k, h);
  if (p >= 0) {
    d.vals[p - d.base] = v;
    return;
  }
  var abs = d.base + d.keys.length;
  d.keys.push(k);
  d.vals.push(v);
  if (h === null) d.linear.push(abs);
  else d.index[h] = abs;
  d.size++;
}

function __collections_remove(d, k) {
  var h = __collections_hash(k, false), p = __collections_at(d, k, h);
  if (p < 0) return false;
  if (h === null) __collections_dropLinear(d, p);
  else delete d.index[h];
  d.keys[p - d.base] = __collections_EMPTY;
  d.vals[p - d.base] = undefined;
  d.size--;
  if (d.size === 0) __collections_reset(d);
  return true;
}

function __collections_dropLinear(d, p) {
  var out = [];
  for (var i = 0; i < d.linear.length; i++) if (d.linear[i] !== p) out.push(d.linear[i]);
  d.linear = out;
}

function __collections_reset(d) {
  d.base = d.base + d.keys.length;
  d.keys = [];
  d.vals = [];
  d.index = Object.create(null);
  d.linear = [];
  d.size = 0;
}

// The next live absolute position at or after abs, or -1.
function __collections_nextLive(d, abs) {
  if (abs < d.base) abs = d.base;
  var n = d.base + d.keys.length;
  while (abs < n) {
    if (d.keys[abs - d.base] !== __collections_EMPTY) return abs;
    abs++;
  }
  return -1;
}

function __collections_data(o, kind, method) {
  if (((typeof o === "object" && o !== null) || typeof o === "function") && __collections_hasOwn.call(o, __collections_DATA)) {
    var d = o[__collections_DATA];
    if (d.kind === kind) return d;
  }
  throw new TypeError("Method " + kind + ".prototype." + method + " called on incompatible receiver " + __collections_show(o));
}

function __collections_show(o) {
  if (typeof o === "string") return o;
  if (__collections_isObject(o)) return "#<Object>";
  return String(o);
}

// ---------------------------------------------------------- iterating --

// Calls f(value) for each value an iterable produces. Arrays, strings,
// the collections and their iterators are iterable (there is no
// Symbol.iterator to find others with).
function __collections_iterate(x, f) {
  if (typeof x === "string") {
    var s = x;
    for (var j = 0; j < s.length; j++) {
      var c = s.charCodeAt(j);
      if (c >= __HIGH_SURROGATE && c <= __HIGH_SURROGATE_LAST && j + 1 < s.length) {
        var c2 = s.charCodeAt(j + 1);
        if (c2 >= __LOW_SURROGATE && c2 <= __LOW_SURROGATE_LAST) {
          f(s.slice(j, j + 2));
          j++;
          continue;
        }
      }
      f(s.charAt(j));
    }
    return;
  }
  if (Array.isArray(x)) {
    for (var i = 0; i < x.length; i++) f(x[i]);
    return;
  }
  if (__collections_isObject(x)) {
    var it = null;
    if (__collections_hasOwn.call(x, __collections_ITER)) it = x;
    else if (__collections_hasOwn.call(x, __collections_DATA)) {
      var d = x[__collections_DATA];
      if (d.kind === "Map") it = __collections_makeIter(d, "entries");
      else if (d.kind === "Set") it = __collections_makeIter(d, "values");
    }
    if (it !== null) {
      for (;;) {
        var r = __collections_iterNext(it[__collections_ITER]);
        if (r.done) return;
        f(r.value);
      }
    }
  }
  if (x !== null && x !== undefined && typeof x[Symbol.iterator] === "function") {
    var gen = x[Symbol.iterator](), step;
    while (!(step = gen.next()).done) f(step.value);
    return;
  }
  throw new TypeError(__collections_show(x) + " is not iterable");
}

var __collections_IteratorProto = Object.create(__iteratorPrototype);

function __collections_makeIter(d, kind) {
  var it = Object.create(d.kind === "Map" ? __collections_MapIteratorProto : __collections_SetIteratorProto);
  __collections_hidden(it, __collections_ITER, { data: d, pos: 0, kind: kind, done: false, of: d.kind });
  return it;
}

function __collections_iterNext(s) {
  if (!s.done) {
    var p = __collections_nextLive(s.data, s.pos);
    if (p >= 0) {
      s.pos = p + 1;
      var d = s.data, k = d.keys[p - d.base];
      if (s.kind === "keys") return { value: k, done: false };
      if (s.kind === "values") return { value: d.kind === "Set" ? k : d.vals[p - d.base], done: false };
      return { value: [k, d.kind === "Set" ? k : d.vals[p - d.base]], done: false };
    }
    s.done = true;
    s.data = null;
  }
  return { value: undefined, done: true };
}

function __collections_iterProto(name) {
  var proto = Object.create(__collections_IteratorProto);
  __define(proto, "next", function next() {
    if (!__collections_isObject(this) || !__collections_hasOwn.call(this, __collections_ITER) || this[__collections_ITER].of !== name)
      throw new TypeError("Method " + name + " Iterator.prototype.next called on incompatible receiver " + __collections_show(this));
    return __collections_iterNext(this[__collections_ITER]);
  });
  return proto;
}
var __collections_MapIteratorProto = __collections_iterProto("Map");
var __collections_SetIteratorProto = __collections_iterProto("Set");

function __collections_forEach(d, f, thisArg) {
  var p = 0;
  for (;;) {
    p = __collections_nextLive(d, p);
    if (p < 0) return;
    var k = d.keys[p - d.base];
    if (d.kind === "Set") f.call(thisArg, k, k, d.owner);
    else f.call(thisArg, d.vals[p - d.base], k, d.owner);
    p++;
  }
}

function __collections_requireNew(self, ctor, name) {
  if (!(self instanceof ctor) || (__collections_isObject(self) && __collections_hasOwn.call(self, __collections_DATA)))
    throw new TypeError("Constructor " + name + " requires 'new'");
}

function __collections_init(self, kind) {
  var d = __collections_newData(kind);
  d.owner = self;
  __collections_hidden(self, __collections_DATA, d);
  return d;
}

function __collections_fill(self, iterable, adderName, pairs) {
  if (iterable === undefined || iterable === null) return;
  var adder = self[adderName];
  if (!__collections_isCallable(adder)) throw new TypeError("'" + __collections_show(adder) + "' returned for property '" + adderName + "' of object '#<" + "Object" + ">' is not a function");
  __collections_iterate(iterable, function (item) {
    if (pairs) {
      if (!__collections_isObject(item)) throw new TypeError("Iterator value " + __collections_show(item) + " is not an entry object");
      adder.call(self, item[0], item[1]);
    } else adder.call(self, item);
  });
}

// ------------------------------------------------------------------ Map --

var __collections_Map = function Map() {
  __collections_requireNew(this, Map, "Map");
  __collections_init(this, "Map");
  __collections_fill(this, arguments[0], "set", true);
};

__define(__collections_Map.prototype, "get", function get(k) {
  var d = __collections_data(this, "Map", "get");
  var p = __collections_find(d, k === 0 ? 0 : k);
  return p < 0 ? undefined : d.vals[p - d.base];
});
__define(__collections_Map.prototype, "set", function set(k, v) {
  __collections_add(__collections_data(this, "Map", "set"), k, v);
  return this;
});
__define(__collections_Map.prototype, "has", function has(k) {
  return __collections_find(__collections_data(this, "Map", "has"), k === 0 ? 0 : k) >= 0;
});
__define(__collections_Map.prototype, "delete", function (k) {
  return __collections_remove(__collections_data(this, "Map", "delete"), k === 0 ? 0 : k);
});
__define(__collections_Map.prototype, "clear", function clear() {
  __collections_reset(__collections_data(this, "Map", "clear"));
});
__define(__collections_Map.prototype, "entries", function entries() {
  return __collections_makeIter(__collections_data(this, "Map", "entries"), "entries");
});
__define(__collections_Map.prototype, "forEach", function forEach(f) {
  var d = __collections_data(this, "Map", "forEach");
  if (!__collections_isCallable(f)) throw new TypeError(__collections_show(f) + " is not a function");
  __collections_forEach(d, f, arguments[1]);
});
__define(__collections_Map.prototype, "keys", function keys() {
  return __collections_makeIter(__collections_data(this, "Map", "keys"), "keys");
});
Object.defineProperty(__collections_Map.prototype, "size", {
  get: function () {
    return __collections_data(this, "Map", "size").size;
  },
  enumerable: false,
  configurable: true,
});
__define(__collections_Map.prototype, "values", function values() {
  return __collections_makeIter(__collections_data(this, "Map", "values"), "values");
});
__define(__collections_Map, "groupBy", function groupBy(items, f) {
  if (items === undefined || items === null) throw new TypeError(String(items) + " is not iterable");
  if (!__collections_isCallable(f)) throw new TypeError(__collections_show(f) + " is not a function");
  var m = new __collections_Map(), d = m[__collections_DATA], i = 0;
  __collections_iterate(items, function (v) {
    var k = f(v, i++);
    if (k === 0) k = 0;
    var p = __collections_find(d, k);
    if (p < 0) __collections_add(d, k, [v]);
    else d.vals[p - d.base].push(v);
  });
  return m;
});

// ------------------------------------------------------------------ Set --

var __collections_Set = function Set() {
  __collections_requireNew(this, Set, "Set");
  __collections_init(this, "Set");
  __collections_fill(this, arguments[0], "add", false);
};

__define(__collections_Set.prototype, "has", function has(k) {
  return __collections_find(__collections_data(this, "Set", "has"), k === 0 ? 0 : k) >= 0;
});
__define(__collections_Set.prototype, "add", function add(k) {
  var d = __collections_data(this, "Set", "add");
  if (__collections_find(d, k === 0 ? 0 : k) < 0) __collections_add(d, k, undefined);
  return this;
});
__define(__collections_Set.prototype, "delete", function (k) {
  return __collections_remove(__collections_data(this, "Set", "delete"), k === 0 ? 0 : k);
});
__define(__collections_Set.prototype, "clear", function clear() {
  __collections_reset(__collections_data(this, "Set", "clear"));
});
__define(__collections_Set.prototype, "entries", function entries() {
  return __collections_makeIter(__collections_data(this, "Set", "entries"), "entries");
});
__define(__collections_Set.prototype, "forEach", function forEach(f) {
  var d = __collections_data(this, "Set", "forEach");
  if (!__collections_isCallable(f)) throw new TypeError(__collections_show(f) + " is not a function");
  __collections_forEach(d, f, arguments[1]);
});
Object.defineProperty(__collections_Set.prototype, "size", {
  get: function () {
    return __collections_data(this, "Set", "size").size;
  },
  enumerable: false,
  configurable: true,
});
__define(__collections_Set.prototype, "values", function values() {
  return __collections_makeIter(__collections_data(this, "Set", "values"), "values");
});
__define(__collections_Set.prototype, "keys", __collections_Set.prototype.values);

// The set methods (union, ...) take any set-like: an object with a numeric
// size and callable has and keys.
function __collections_setRecord(o) {
  if (!__collections_isObject(o)) throw new TypeError(__collections_show(o) + " is not an object");
  var raw = o.size, n = Number(raw);
  if (n !== n) throw new TypeError("The 'size' property must be a number");
  var size = __toInteger(n);
  if (size < 0) throw new RangeError("'" + String(size) + "' is an invalid size");
  var has = o.has;
  if (!__collections_isCallable(has)) throw new TypeError("The 'has' property must be a function");
  var keys = o.keys;
  if (!__collections_isCallable(keys)) throw new TypeError("The 'keys' property must be a function");
  return { set: o, size: size, has: has, keys: keys };
}

// Iterates rec.keys(); f returns true to stop early (closing the iterator).
function __collections_eachKey(rec, f) {
  var it = rec.keys.call(rec.set);
  if (!__collections_isObject(it)) throw new TypeError(__collections_show(it) + " is not an object");
  var next = it.next;
  for (;;) {
    if (!__collections_isCallable(next)) throw new TypeError(__collections_show(next) + " is not a function");
    var r = next.call(it);
    if (!__collections_isObject(r)) throw new TypeError("Iterator result " + __collections_show(r) + " is not an object");
    if (r.done) return;
    var v = r.value;
    if (v === 0) v = 0;
    if (f(v)) {
      var ret = it["return"];
      if (ret !== undefined && ret !== null) {
        if (!__collections_isCallable(ret)) throw new TypeError(__collections_show(ret) + " is not a function");
        var rr = ret.call(it);
        if (!__collections_isObject(rr)) throw new TypeError("Iterator result " + __collections_show(rr) + " is not an object");
      }
      return;
    }
  }
}

// Calls f(e) on each element of d, live; f returns true to stop.
function __collections_eachLive(d, f) {
  var p = 0;
  for (;;) {
    p = __collections_nextLive(d, p);
    if (p < 0) return;
    if (f(d.keys[p - d.base])) return;
    p++;
  }
}

function __collections_copySet(d) {
  var out = new __collections_Set(), od = out[__collections_DATA];
  __collections_eachLive(d, function (e) {
    __collections_add(od, e, undefined);
    return false;
  });
  return out;
}

__define(__collections_Set.prototype, "union", function union(other) {
  var d = __collections_data(this, "Set", "union");
  var rec = __collections_setRecord(other);
  var out = __collections_copySet(d), od = out[__collections_DATA];
  __collections_eachKey(rec, function (v) {
    if (__collections_find(od, v) < 0) __collections_add(od, v, undefined);
    return false;
  });
  return out;
});
__define(__collections_Set.prototype, "intersection", function intersection(other) {
  var d = __collections_data(this, "Set", "intersection");
  var rec = __collections_setRecord(other);
  var out = new __collections_Set(), od = out[__collections_DATA];
  if (d.size <= rec.size) {
    __collections_eachLive(d, function (e) {
      if (rec.has.call(rec.set, e) && __collections_find(od, e) < 0) __collections_add(od, e, undefined);
      return false;
    });
  } else {
    __collections_eachKey(rec, function (v) {
      if (__collections_find(d, v) >= 0 && __collections_find(od, v) < 0) __collections_add(od, v, undefined);
      return false;
    });
  }
  return out;
});
__define(__collections_Set.prototype, "difference", function difference(other) {
  var d = __collections_data(this, "Set", "difference");
  var rec = __collections_setRecord(other);
  var out = __collections_copySet(d), od = out[__collections_DATA];
  if (d.size <= rec.size) {
    var elems = od.keys.slice(0);
    for (var i = 0; i < elems.length; i++) {
      if (rec.has.call(rec.set, elems[i])) __collections_remove(od, elems[i]);
    }
  } else {
    __collections_eachKey(rec, function (v) {
      __collections_remove(od, v);
      return false;
    });
  }
  return out;
});
__define(__collections_Set.prototype, "symmetricDifference", function symmetricDifference(other) {
  var d = __collections_data(this, "Set", "symmetricDifference");
  var rec = __collections_setRecord(other);
  var out = __collections_copySet(d), od = out[__collections_DATA];
  __collections_eachKey(rec, function (v) {
    var inResult = __collections_find(od, v) >= 0;
    if (__collections_find(d, v) >= 0) {
      if (inResult) __collections_remove(od, v);
    } else if (!inResult) __collections_add(od, v, undefined);
    return false;
  });
  return out;
});
__define(__collections_Set.prototype, "isSubsetOf", function isSubsetOf(other) {
  var d = __collections_data(this, "Set", "isSubsetOf");
  var rec = __collections_setRecord(other);
  if (d.size > rec.size) return false;
  var result = true;
  __collections_eachLive(d, function (e) {
    if (!rec.has.call(rec.set, e)) {
      result = false;
      return true;
    }
    return false;
  });
  return result;
});
__define(__collections_Set.prototype, "isSupersetOf", function isSupersetOf(other) {
  var d = __collections_data(this, "Set", "isSupersetOf");
  var rec = __collections_setRecord(other);
  if (d.size < rec.size) return false;
  var result = true;
  __collections_eachKey(rec, function (v) {
    if (__collections_find(d, v) < 0) {
      result = false;
      return true;
    }
    return false;
  });
  return result;
});
__define(__collections_Set.prototype, "isDisjointFrom", function isDisjointFrom(other) {
  var d = __collections_data(this, "Set", "isDisjointFrom");
  var rec = __collections_setRecord(other);
  var result = true;
  if (d.size <= rec.size) {
    __collections_eachLive(d, function (e) {
      if (rec.has.call(rec.set, e)) {
        result = false;
        return true;
      }
      return false;
    });
  } else {
    __collections_eachKey(rec, function (v) {
      if (__collections_find(d, v) >= 0) {
        result = false;
        return true;
      }
      return false;
    });
  }
  return result;
});

// ------------------------------------------------------ WeakMap, WeakSet --

function __collections_canBeHeldWeakly(k) {
  return __collections_isObject(k);
}

var __collections_WeakMap = function WeakMap() {
  __collections_requireNew(this, WeakMap, "WeakMap");
  __collections_init(this, "WeakMap");
  __collections_fill(this, arguments[0], "set", true);
};
__define(__collections_WeakMap.prototype, "delete", function (k) {
  var d = __collections_data(this, "WeakMap", "delete");
  return __collections_canBeHeldWeakly(k) ? __collections_remove(d, k) : false;
});
__define(__collections_WeakMap.prototype, "get", function get(k) {
  var d = __collections_data(this, "WeakMap", "get");
  if (!__collections_canBeHeldWeakly(k)) return undefined;
  var p = __collections_find(d, k);
  return p < 0 ? undefined : d.vals[p - d.base];
});
__define(__collections_WeakMap.prototype, "set", function set(k, v) {
  var d = __collections_data(this, "WeakMap", "set");
  if (!__collections_canBeHeldWeakly(k)) throw new TypeError("Invalid value used as weak map key");
  __collections_add(d, k, v);
  return this;
});
__define(__collections_WeakMap.prototype, "has", function has(k) {
  var d = __collections_data(this, "WeakMap", "has");
  return __collections_canBeHeldWeakly(k) ? __collections_find(d, k) >= 0 : false;
});

var __collections_WeakSet = function WeakSet() {
  __collections_requireNew(this, WeakSet, "WeakSet");
  __collections_init(this, "WeakSet");
  __collections_fill(this, arguments[0], "add", false);
};
__define(__collections_WeakSet.prototype, "delete", function (k) {
  var d = __collections_data(this, "WeakSet", "delete");
  return __collections_canBeHeldWeakly(k) ? __collections_remove(d, k) : false;
});
__define(__collections_WeakSet.prototype, "has", function has(k) {
  var d = __collections_data(this, "WeakSet", "has");
  return __collections_canBeHeldWeakly(k) ? __collections_find(d, k) >= 0 : false;
});
__define(__collections_WeakSet.prototype, "add", function add(k) {
  var d = __collections_data(this, "WeakSet", "add");
  if (!__collections_canBeHeldWeakly(k)) throw new TypeError("Invalid value used in weak set");
  if (__collections_find(d, k) < 0) __collections_add(d, k, undefined);
  return this;
});

(function () {
  var ctors = [__collections_Map, __collections_Set, __collections_WeakMap, __collections_WeakSet];
  for (var i = 0; i < ctors.length; i++) {
    Object.defineProperty(ctors[i], "prototype", { writable: false, enumerable: false, configurable: false });
    __define(ctors[i].prototype, "constructor", ctors[i]);
  }
  __define(globalThis, "Map", __collections_Map);
  __define(globalThis, "Set", __collections_Set);
  __define(globalThis, "WeakMap", __collections_WeakMap);
  __define(globalThis, "WeakSet", __collections_WeakSet);
})();

// iteration and tags
(function () {
  function tag(o, t) {
    Object.defineProperty(o, Symbol.toStringTag, { value: t, writable: false, enumerable: false, configurable: true });
  }
  __define(__collections_Map.prototype, Symbol.iterator, __collections_Map.prototype.entries);
  __define(__collections_Set.prototype, Symbol.iterator, __collections_Set.prototype.values);
  tag(__collections_Map.prototype, "Map");
  tag(__collections_Set.prototype, "Set");
  tag(__collections_WeakMap.prototype, "WeakMap");
  tag(__collections_WeakSet.prototype, "WeakSet");
  tag(__collections_MapIteratorProto, "Map Iterator");
  tag(__collections_SetIteratorProto, "Set Iterator");
})();
