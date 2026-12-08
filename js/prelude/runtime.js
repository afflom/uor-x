// The part of the JS runtime written in JavaScript: built-ins that call back
// into user code (array iteration, sort), the helpers the TypeScript emitter
// references when noEmitHelpers is set, and a few ES2015+ string and array
// methods. It runs, through the same front end and lowering, before every
// program. Methods are installed non-enumerable, as the built-ins are.
// ES5 only: this text is lowered as is.

function __define(o, name, fn) {
  Object.defineProperty(o, name, { value: fn, writable: true, enumerable: false, configurable: true });
}

// -------------------------------------------------- TypeScript's helpers --

var __extends = function (d, b) {
  if (typeof b !== "function" && b !== null)
    throw new TypeError("Class extends value " + String(b) + " is not a constructor or null");
  Object.setPrototypeOf(d, b);
  function __() {
    // a class's prototype.constructor is not enumerable
    Object.defineProperty(this, "constructor", { value: d, writable: true, enumerable: false, configurable: true });
  }
  d.prototype = b === null ? Object.create(b) : ((__.prototype = b.prototype), new __());
};

// ---------------------------------------------------------------- UTF-16 --
// The surrogate blocks as Unicode writes them (3.8 D71, D73, D74), a
// surrogate's span (3.9 D91: each carries ten bits) and the code points a
// pair reaches, from the supplementary planes' first to U+10FFFF. Named
// constants: the front end writes each value where it is read.
const __HIGH_SURROGATE = "\uD800".charCodeAt(0), __HIGH_SURROGATE_LAST = "\uDBFF".charCodeAt(0);
const __LOW_SURROGATE = "\uDC00".charCodeAt(0), __LOW_SURROGATE_LAST = "\uDFFF".charCodeAt(0);
const __SURROGATE_SPAN = __LOW_SURROGATE - __HIGH_SURROGATE;
const __SUPPLEMENTARY = "\uFFFF".charCodeAt(0) + 1;
const __CODE_POINT_LAST = __SUPPLEMENTARY + __SURROGATE_SPAN * __SURROGATE_SPAN - 1;

// ------------------------------------------------------ Array.prototype --

__define(Array.prototype, "forEach", function (f, thisArg) {
  for (var i = 0, n = this.length; i < n; i++) if (i in this) f.call(thisArg, this[i], i, this);
});
__define(Array.prototype, "map", function (f, thisArg) {
  var out = [], n = this.length;
  for (var i = 0; i < n; i++) if (i in this) out[i] = f.call(thisArg, this[i], i, this);
  out.length = n;
  return out;
});
__define(Array.prototype, "filter", function (f, thisArg) {
  var out = [];
  for (var i = 0, n = this.length; i < n; i++) if (i in this && f.call(thisArg, this[i], i, this)) out.push(this[i]);
  return out;
});
__define(Array.prototype, "some", function (f, thisArg) {
  for (var i = 0, n = this.length; i < n; i++) if (i in this && f.call(thisArg, this[i], i, this)) return true;
  return false;
});
__define(Array.prototype, "every", function (f, thisArg) {
  for (var i = 0, n = this.length; i < n; i++) if (i in this && !f.call(thisArg, this[i], i, this)) return false;
  return true;
});
__define(Array.prototype, "find", function (f, thisArg) {
  for (var i = 0, n = this.length; i < n; i++) if (f.call(thisArg, this[i], i, this)) return this[i];
  return undefined;
});
__define(Array.prototype, "findIndex", function (f, thisArg) {
  for (var i = 0, n = this.length; i < n; i++) if (f.call(thisArg, this[i], i, this)) return i;
  return -1;
});
__define(Array.prototype, "reduce", function (f) {
  var i = 0, n = this.length, acc;
  if (arguments.length > 1) acc = arguments[1];
  else {
    while (i < n && !(i in this)) i++;
    if (i >= n) throw new TypeError("Reduce of empty array with no initial value");
    acc = this[i++];
  }
  for (; i < n; i++) if (i in this) acc = f(acc, this[i], i, this);
  return acc;
});
__define(Array.prototype, "reduceRight", function (f) {
  var i = this.length - 1, acc;
  if (arguments.length > 1) acc = arguments[1];
  else {
    while (i >= 0 && !(i in this)) i--;
    if (i < 0) throw new TypeError("Reduce of empty array with no initial value");
    acc = this[i--];
  }
  for (; i >= 0; i--) if (i in this) acc = f(acc, this[i], i, this);
  return acc;
});
__define(Array.prototype, "includes", function (v) {
  for (var i = 0; i < this.length; i++) {
    var x = this[i];
    if (x === v || (x !== x && v !== v)) return true;
  }
  return false;
});
function __toInteger(x) {
  x = Number(x);
  return x !== x ? 0 : Math.trunc(x);
}
// b to an integer power e by square and multiply: exact whenever the result
// is a power of two (subnormals included) or an integer below 2^53, in a few
// multiplications where a general Math.pow costs far more (fdlibm's, once
// prelude/lib/math.js loads); the prelude's derived constants and scalings use it.
function __intPow(b, e) {
  if (e < 0) { b = 1 / b; e = -e; }
  var r = 1;
  while (e > 0) {
    if (e % 2 === 1) r *= b;
    b *= b;
    e = Math.floor(e / 2);
  }
  return r;
}
__define(Array.prototype, "indexOf", function (v, from) {
  var n = this.length, k = from === undefined ? 0 : __toInteger(from);
  if (k < 0) k = Math.max(n + k, 0);
  for (var i = k; i < n; i++) if (i in this && this[i] === v) return i;
  return -1;
});
__define(Array.prototype, "lastIndexOf", function (v, from) {
  var n = this.length, k = arguments.length > 1 ? __toInteger(from) : n - 1;
  k = k < 0 ? n + k : Math.min(k, n - 1);
  for (var i = k; i >= 0; i--) if (i in this && this[i] === v) return i;
  return -1;
});
// Array.prototype.join and toString when an element is an object or a
// symbol (the native join handles primitive elements): nested arrays recurse
// through String, and an array already being joined joins as "".
var __joining = [];
function __arrayJoin(sep) {
  for (var i = 0; i < __joining.length; i++) if (__joining[i] === this) return "";
  __joining.push(this);
  try {
    var out = "", n = this.length;
    for (var j = 0; j < n; j++) {
      if (j > 0) out += sep;
      var e = this[j];
      if (e !== undefined && e !== null) out += String(e);
    }
    return out;
  } finally {
    __joining.pop();
  }
}
// a stable merge sort (bottom-up, O(n log n) comparisons); holes dropped,
// undefined last, the default order by string
__define(Array.prototype, "sort", function (compare) {
  if (compare !== undefined && typeof compare !== "function")
    throw new TypeError("The comparison function must be either a function or undefined: " +
      (typeof compare === "object" && compare !== null ? "#<Object>" : String(compare)));
  var n = this.length, items = [], undefs = 0;
  for (var i = 0; i < n; i++) {
    if (!(i in this)) continue;
    if (this[i] === undefined) undefs++;
    else items.push(this[i]);
  }
  var keys = items;
  if (compare === undefined) {
    keys = [];
    for (var q = 0; q < items.length; q++) keys.push(String(items[q]));
  }
  // sort indices; ties keep their order
  var idx = [], tmp = [];
  for (var w = 0; w < items.length; w++) idx.push(w);
  for (var width = 1; width < idx.length; width *= 2) {
    for (var lo = 0; lo < idx.length; lo += 2 * width) {
      var mid = Math.min(lo + width, idx.length), hi = Math.min(lo + 2 * width, idx.length), a = lo, b = mid, t = lo;
      while (a < mid && b < hi) {
        var after = compare === undefined ? keys[idx[a]] > keys[idx[b]] : compare(items[idx[a]], items[idx[b]]) > 0;
        tmp[t++] = after ? idx[b++] : idx[a++];
      }
      while (a < mid) tmp[t++] = idx[a++];
      while (b < hi) tmp[t++] = idx[b++];
    }
    var sw = idx; idx = tmp; tmp = sw;
  }
  var sorted = [];
  for (var z = 0; z < idx.length; z++) sorted.push(items[idx[z]]);
  items = sorted;
  var m = 0;
  for (; m < items.length; m++) this[m] = items[m];
  for (var u = 0; u < undefs; u++) this[m++] = undefined;
  for (; m < n; m++) delete this[m];
  return this;
});
__define(Array.prototype, "fill", function (v, start, end) {
  var n = this.length;
  var lo = start === undefined ? 0 : start < 0 ? Math.max(n + start, 0) : Math.min(start, n);
  var hi = end === undefined ? n : end < 0 ? Math.max(n + end, 0) : Math.min(end, n);
  for (var i = lo; i < hi; i++) this[i] = v;
  return this;
});

// ----------------------------------------------------- String.prototype --

__define(String.prototype, "includes", function (s, pos) {
  return this.indexOf(s, pos) !== -1;
});
__define(String.prototype, "startsWith", function (s, pos) {
  s = String(s);
  var n = this.length, k = pos === undefined ? 0 : Math.min(Math.max(__toInteger(pos), 0), n);
  return this.slice(k, k + s.length) === s;
});
__define(String.prototype, "endsWith", function (s, end) {
  s = String(s);
  var n = this.length, e = end === undefined ? n : Math.min(Math.max(__toInteger(end), 0), n);
  return s.length <= e && this.slice(e - s.length, e) === s;
});
__define(String.prototype, "repeat", function (n) {
  if (n < 0 || n === Infinity) throw new RangeError("Invalid count value: " + n);
  var out = "";
  for (var i = 0; i < n; i++) out = out + this;
  return out;
});
// ECMA-262 WhiteSpace and LineTerminator: TAB, LF, VT, FF, CR, SPACE, the
// other Space_Separator code points (U+00A0, U+1680, U+2000..U+200A, U+202F,
// U+205F, U+3000), LS, PS and ZWNBSP, as Unicode writes them
function __isSpace(c) {
  return (c >= "\t".charCodeAt(0) && c <= "\r".charCodeAt(0)) || c === " ".charCodeAt(0) || c === "\u00a0".charCodeAt(0) ||
    c === "\u1680".charCodeAt(0) || (c >= "\u2000".charCodeAt(0) && c <= "\u200a".charCodeAt(0)) || c === "\u2028".charCodeAt(0) ||
    c === "\u2029".charCodeAt(0) || c === "\u202f".charCodeAt(0) || c === "\u205f".charCodeAt(0) || c === "\u3000".charCodeAt(0) ||
    c === "\ufeff".charCodeAt(0);
}
__define(String.prototype, "trim", function () {
  var lo = 0, hi = this.length;
  while (lo < hi && __isSpace(this.charCodeAt(lo))) lo++;
  while (hi > lo && __isSpace(this.charCodeAt(hi - 1))) hi--;
  return this.slice(lo, hi);
});

// ------------------------------------------------------------ conversions --

// OrdinaryToPrimitive, for objects whose toString or valueOf is user code;
// the runtime calls it (hint "default", "number" or "string") and retries
// the operation that needed the primitive.
function __toPrimitive(v, hint) {
  if (typeof Symbol === "function") {
    var exotic = v[Symbol.toPrimitive];
    if (exotic !== undefined && exotic !== null) {
      if (typeof exotic !== "function") throw new TypeError(String(exotic) + " is not a function");
      var p = exotic.call(v, hint);
      if (p === null || (typeof p !== "object" && typeof p !== "function")) return p;
      throw new TypeError("Cannot convert object to primitive value");
    }
  }
  var order = hint === "string" ? ["toString", "valueOf"] : ["valueOf", "toString"];
  for (var i = 0; i < order.length; i++) {
    var f = v[order[i]];
    if (typeof f === "function") {
      var r = f.call(v);
      if (r === null || (typeof r !== "object" && typeof r !== "function")) return r;
    }
  }
  throw new TypeError("Cannot convert object to primitive value");
}
