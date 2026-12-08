// Object, Function and Array built-ins written in JavaScript over the
// runtime's primitives (__ownKeys, __integrity, __setIntegrity and the
// native Object.defineProperty / getOwnPropertyDescriptor). ES5 only.

// The integrity levels, a level's code its place (the runtime's
// Js.Constants reads this list: authoring/gen_constants.py)
var __object_LEVELS = ["extensible", "nonExtensible", "sealed", "frozen"];
var __object_EXTENSIBLE = __object_LEVELS.indexOf("extensible"), __object_NON_EXTENSIBLE = __object_LEVELS.indexOf("nonExtensible");
var __object_SEALED = __object_LEVELS.indexOf("sealed"), __object_FROZEN = __object_LEVELS.indexOf("frozen");

function __requireObjectCoercible(v, what) {
  if (v === null || v === undefined) throw new TypeError(what);
  return v;
}
function __isObject(v) {
  return (typeof v === "object" && v !== null) || typeof v === "function";
}
function __toObjectKeys(o) {
  return typeof o === "string" ? Object.keys(o) : __ownKeys(o);
}

// ------------------------------------------------------------- Object --

__define(Object, "getOwnPropertyNames", function getOwnPropertyNames(o) {
  __requireObjectCoercible(o, "Cannot convert undefined or null to object");
  if (typeof o === "string") {
    var ks = Object.keys(o);
    ks.push("length");
    return ks;
  }
  return __isObject(o) ? __ownKeys(o) : [];
});
__define(Object, "getOwnPropertyDescriptors", function getOwnPropertyDescriptors(o) {
  __requireObjectCoercible(o, "Cannot convert undefined or null to object");
  var out = {}, ks = Object.getOwnPropertyNames(o);
  for (var i = 0; i < ks.length; i++) out[ks[i]] = Object.getOwnPropertyDescriptor(o, ks[i]);
  return out;
});
__define(Object, "defineProperties", function defineProperties(o, props) {
  if (!__isObject(o)) throw new TypeError("Object.defineProperties called on non-object");
  var ks = Object.keys(props), descs = [];
  for (var i = 0; i < ks.length; i++) {
    var d = props[ks[i]];
    if (!__isObject(d)) throw new TypeError("Property description must be an object: " + String(d));
    descs.push(d);
  }
  for (var j = 0; j < ks.length; j++) Object.defineProperty(o, ks[j], descs[j]);
  return o;
});
__define(Object, "entries", function entries(o) {
  __requireObjectCoercible(o, "Cannot convert undefined or null to object");
  var ks = Object.keys(o), out = [];
  for (var i = 0; i < ks.length; i++) out.push([ks[i], o[ks[i]]]);
  return out;
});
__define(Object, "values", function values(o) {
  __requireObjectCoercible(o, "Cannot convert undefined or null to object");
  var ks = Object.keys(o), out = [];
  for (var i = 0; i < ks.length; i++) out.push(o[ks[i]]);
  return out;
});
__define(Object, "assign", function assign(target) {
  __requireObjectCoercible(target, "Cannot convert undefined or null to object");
  var t = Object(target);
  for (var i = 1; i < arguments.length; i++) {
    var s = arguments[i];
    if (s === null || s === undefined) continue;
    var ks = Object.keys(s);
    for (var j = 0; j < ks.length; j++) t[ks[j]] = s[ks[j]];
  }
  return t;
});
__define(Object, "fromEntries", function fromEntries(entries) {
  __requireObjectCoercible(entries, "undefined is not iterable");
  var out = {}, items = __iterableToList(entries);
  for (var i = 0; i < items.length; i++) {
    var e = items[i];
    if (!__isObject(e)) throw new TypeError("Iterator value " + String(e) + " is not an entry object");
    out[e[0]] = e[1];
  }
  return out;
});
__define(Object, "is", function is(a, b) {
  if (a === b) return a !== 0 || 1 / a === 1 / b;
  return a !== a && b !== b;
});
__define(Object, "preventExtensions", function preventExtensions(o) {
  return __setIntegrity(o, __object_NON_EXTENSIBLE);
});
__define(Object, "seal", function seal(o) {
  return __setIntegrity(o, __object_SEALED);
});
__define(Object, "freeze", function freeze(o) {
  return __setIntegrity(o, __object_FROZEN);
});
__define(Object, "isExtensible", function isExtensible(o) {
  return __isObject(o) && __integrity(o) === __object_EXTENSIBLE;
});
function __testIntegrity(o, frozen) {
  if (!__isObject(o)) return true;
  if (__integrity(o) === __object_EXTENSIBLE) return false;
  var ks = __ownKeys(o);
  for (var i = 0; i < ks.length; i++) {
    var d = Object.getOwnPropertyDescriptor(o, ks[i]);
    if (d.configurable) return false;
    if (frozen && "value" in d && d.writable) return false;
  }
  return true;
}
__define(Object, "isSealed", function isSealed(o) {
  return __testIntegrity(o, false);
});
__define(Object, "isFrozen", function isFrozen(o) {
  return __testIntegrity(o, true);
});
__define(Object.prototype, "propertyIsEnumerable", function propertyIsEnumerable(k) {
  var d = Object.getOwnPropertyDescriptor(Object(this), k);
  return d !== undefined && d.enumerable;
});
__define(Object.prototype, "isPrototypeOf", function isPrototypeOf(v) {
  if (!__isObject(v)) return false;
  var o = Object(this), p = Object.getPrototypeOf(v);
  while (p !== null) {
    if (p === o) return true;
    p = Object.getPrototypeOf(p);
  }
  return false;
});
__define(Object.prototype, "toLocaleString", function toLocaleString() {
  return this.toString();
});

// ----------------------------------------------------------- Function --

__define(Function.prototype, "bind", function bind(thisArg) {
  var target = this;
  if (typeof target !== "function") throw new TypeError("Bind must be called on a function");
  var bound = Array.prototype.slice.call(arguments, 1);
  var f = function () {
    var args = bound.concat(Array.prototype.slice.call(arguments));
    if (this instanceof f) {
      var self = Object.create(target.prototype);
      var r = target.apply(self, args);
      return __isObject(r) ? r : self;
    }
    return target.apply(thisArg, args);
  };
  var len = target.length - bound.length;
  Object.defineProperty(f, "length", { value: len > 0 ? len : 0, writable: false, enumerable: false, configurable: true });
  Object.defineProperty(f, "name", { value: "bound " + (typeof target.name === "string" ? target.name : ""), writable: false, enumerable: false, configurable: true });
  return f;
});

// -------------------------------------------------------------- Array --

// the items of an iterable: arrays, strings and array-likes by index; an
// object with a callable Symbol.iterator, when symbols exist, by iteration
function __iterableToList(v) {
  if (typeof Symbol === "function" && v !== null && v !== undefined && typeof v[Symbol.iterator] === "function" && !Array.isArray(v)) {
    var it = v[Symbol.iterator](), out = [], r;
    while (!(r = it.next()).done) out.push(r.value);
    return out;
  }
  if (typeof v === "string") {
    var cs = [];
    for (var i = 0; i < v.length; i++) {
      var c = v.charCodeAt(i);
      if (c >= __HIGH_SURROGATE && c <= __HIGH_SURROGATE_LAST && i + 1 < v.length) {
        var d = v.charCodeAt(i + 1);
        if (d >= __LOW_SURROGATE && d <= __LOW_SURROGATE_LAST) {
          cs.push(v.charAt(i) + v.charAt(i + 1));
          i++;
          continue;
        }
      }
      cs.push(v.charAt(i));
    }
    return cs;
  }
  if (!__isObject(v)) throw new TypeError(String(v) + " is not iterable");
  var xs = [];
  for (var j = 0, n = v.length; j < n; j++) xs.push(v[j]);
  return xs;
}
function __relativeIndex(x, n, dflt) {
  if (x === undefined) return dflt;
  var k = __toInteger(x);
  return k < 0 ? Math.max(n + k, 0) : Math.min(k, n);
}

__define(Array, "from", function from(items, mapFn, thisArg) {
  if (mapFn !== undefined && typeof mapFn !== "function") throw new TypeError(String(mapFn) + " is not a function");
  __requireObjectCoercible(items, "Cannot convert undefined or null to object");
  var list;
  if (typeof Symbol === "function" && typeof items[Symbol.iterator] === "function") list = __iterableToList(items);
  else if (typeof items === "string") list = __iterableToList(items);
  else {
    list = [];
    var o = Object(items), n = __toInteger(o.length);
    for (var i = 0; i < n; i++) list.push(o[i]);
  }
  var out = [];
  for (var j = 0; j < list.length; j++) out.push(mapFn === undefined ? list[j] : mapFn.call(thisArg, list[j], j));
  return out;
});
__define(Array, "of", function of() {
  return Array.prototype.slice.call(arguments);
});
__define(Array.prototype, "splice", function splice(start, deleteCount) {
  var n = this.length, lo = __relativeIndex(start, n, 0);
  var count = arguments.length === 0 ? 0 : arguments.length === 1 ? n - lo : Math.min(Math.max(__toInteger(deleteCount), 0), n - lo);
  var items = Array.prototype.slice.call(arguments, 2), removed = [];
  for (var i = 0; i < count; i++) if (lo + i in this) removed[i] = this[lo + i];
  removed.length = count;
  var add = items.length, k;
  if (add < count) {
    for (k = lo; k < n - count; k++) {
      if (k + count in this) this[k + add] = this[k + count];
      else delete this[k + add];
    }
    for (k = n; k > n - count + add; k--) delete this[k - 1];
  } else if (add > count) {
    for (k = n - count; k > lo; k--) {
      if (k + count - 1 in this) this[k + add - 1] = this[k + count - 1];
      else delete this[k + add - 1];
    }
  }
  for (k = 0; k < add; k++) this[lo + k] = items[k];
  this.length = n - count + add;
  return removed;
});
function __flatten(out, src, depth) {
  for (var i = 0, n = src.length; i < n; i++) {
    if (!(i in src)) continue;
    var v = src[i];
    if (depth > 0 && Array.isArray(v)) __flatten(out, v, depth - 1);
    else out.push(v);
  }
  return out;
}
__define(Array.prototype, "flat", function flat(depth) {
  return __flatten([], this, depth === undefined ? 1 : __toInteger(depth));
});
__define(Array.prototype, "flatMap", function flatMap(f, thisArg) {
  if (typeof f !== "function") throw new TypeError("flatMap mapper function is not callable");
  var out = [];
  for (var i = 0, n = this.length; i < n; i++) {
    if (!(i in this)) continue;
    var v = f.call(thisArg, this[i], i, this);
    if (Array.isArray(v)) __flatten(out, v, 0);
    else out.push(v);
  }
  return out;
});
__define(Array.prototype, "findLast", function findLast(f, thisArg) {
  for (var i = this.length - 1; i >= 0; i--) if (f.call(thisArg, this[i], i, this)) return this[i];
  return undefined;
});
__define(Array.prototype, "findLastIndex", function findLastIndex(f, thisArg) {
  for (var i = this.length - 1; i >= 0; i--) if (f.call(thisArg, this[i], i, this)) return i;
  return -1;
});
__define(Array.prototype, "at", function at(i) {
  var n = this.length, k = __toInteger(i);
  if (k < 0) k = n + k;
  return k < 0 || k >= n ? undefined : this[k];
});
__define(Array.prototype, "copyWithin", function copyWithin(target, start, end) {
  var n = this.length, to = __relativeIndex(target, n, 0), from = __relativeIndex(start, n, 0);
  var fin = __relativeIndex(end, n, n), count = Math.min(fin - from, n - to);
  var dir = 1;
  if (from < to && to < from + count) {
    dir = -1;
    from = from + count - 1;
    to = to + count - 1;
  }
  for (; count > 0; count--) {
    if (from in this) this[to] = this[from];
    else delete this[to];
    from += dir;
    to += dir;
  }
  return this;
});
__define(Array.prototype, "toReversed", function toReversed() {
  var out = [];
  for (var i = this.length - 1; i >= 0; i--) out.push(this[i]);
  return out;
});
__define(Array.prototype, "toSorted", function toSorted(compare) {
  if (compare !== undefined && typeof compare !== "function")
    throw new TypeError("The comparison function must be either a function or undefined");
  var out = [];
  for (var i = 0; i < this.length; i++) out.push(this[i]);
  return out.sort(compare);
});
__define(Array.prototype, "toSpliced", function toSpliced() {
  var out = [];
  for (var i = 0; i < this.length; i++) out.push(this[i]);
  out.splice.apply(out, arguments);
  return out;
});
__define(Array.prototype, "with", function (index, value) {
  var n = this.length, k = __toInteger(index);
  if (k < 0) k = n + k;
  if (k < 0 || k >= n) throw new RangeError("Invalid index : " + index);
  var out = [];
  for (var i = 0; i < n; i++) out.push(i === k ? value : this[i]);
  return out;
});
__define(Array.prototype, "toLocaleString", function toLocaleString() {
  var parts = [];
  for (var i = 0; i < this.length; i++) {
    var v = this[i];
    parts.push(v === null || v === undefined ? "" : v.toLocaleString());
  }
  return parts.join(",");
});
