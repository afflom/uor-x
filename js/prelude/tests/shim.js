// node-side stand-ins for the model's native helpers (for prelude tests)
var __shim_f64 = new Float64Array(1), __shim_u32 = new Uint32Array(__shim_f64.buffer);
function __bitsHi(x) { __shim_f64[0] = x; return __shim_u32[1]; }
function __bitsLo(x) { __shim_f64[0] = x; return __shim_u32[0]; }
function __fromBits(hi, lo) { __shim_u32[1] = hi >>> 0; __shim_u32[0] = lo >>> 0; return __shim_f64[0]; }
function __host(name) { throw new Error("host call " + name); }
function __unsupported(what) { throw new Error("unsupported: " + what); }
var __shim_names = Object.getOwnPropertyNames, __shim_pe = Object.preventExtensions, __shim_seal = Object.seal,
  __shim_freeze = Object.freeze, __shim_isF = Object.isFrozen, __shim_isS = Object.isSealed, __shim_isE = Object.isExtensible;
function __ownKeys(o) { return __shim_names(o); }
// integrity levels by their place in prelude/lib/object.js's __object_LEVELS
var __shim_levels = ["extensible", "nonExtensible", "sealed", "frozen"];
function __integrity(o) { return __shim_levels.indexOf(__shim_isF(o) ? "frozen" : __shim_isS(o) ? "sealed" : __shim_isE(o) ? "extensible" : "nonExtensible"); }
function __setIntegrity(o, l) { var n = __shim_levels[l]; return n === "nonExtensible" ? __shim_pe(o) : n === "sealed" ? __shim_seal(o) : __shim_freeze(o); }
// symbols: node's own; the well-known ones are node's well-known symbols
var __shim_Symbol = Symbol, __shim_ownSyms = Object.getOwnPropertySymbols, __shim_private = [];
function __symbolNew(d) {
  if (typeof d === "string" && d.slice(0, 7) === "Symbol." && typeof __shim_Symbol[d.slice(7)] === "symbol") return __shim_Symbol[d.slice(7)];
  return __shim_Symbol(d);
}
// the builtin tag (Object.prototype.toString) is node's own @@toStringTag here
function __symbolPrivate(d) { if (d === "builtinTag") return __shim_Symbol.toStringTag; var s = __shim_Symbol(d); __shim_private.push(s); return s; }
function __symbolDescription(s) { return s.description; }
function __setSymbolPrototype(p) {}
function __ownSymbols(o) { return __shim_ownSyms(o).filter(function (s) { return __shim_private.indexOf(s) < 0; }); }
// an arrow function: a method is callable but not a constructor, and has no
// prototype; it keeps the wrapped function's name and length
function __arrow(fn) {
  var arrow = ({ arrow() { return fn.apply(this, arguments); } }).arrow;
  Object.defineProperty(arrow, "name", { value: fn.name, configurable: true });
  Object.defineProperty(arrow, "length", { value: fn.length, configurable: true });
  return arrow;
}
// exact decimal conversion (the model's Js.Number::floorLog10 and scaledDigits), on BigInts
var __shim_BigInt = BigInt, __shim_log10 = Math.log10; // restricted.mjs deletes them later
var __shim_BIG_TEN = __shim_BigInt(10), __shim_BIG_TWO = __shim_BigInt(2), __shim_BIG_ONE = __shim_BigInt(1);
function __shim_bigPow(b, e) { var r = __shim_BIG_ONE; for (var i = 0; i < e; i++) r = r * b; return r; }
// binary64: two words of 32 bits, 52 fraction bits and the exponent bias (IEEE 754 Table 3.5)
var __shim_WORD_BITS = 32, __shim_FRACTION_BITS = 52, __shim_BIAS = 1023;
// x (finite, > 0) as num / den: its significand over a power of two, or times one
function __shim_ratio(x) {
  var bits = __shim_BigInt(__bitsHi(Math.abs(x))) * __shim_bigPow(__shim_BIG_TWO, __shim_WORD_BITS) + __shim_BigInt(__bitsLo(Math.abs(x)));
  var unit = __shim_bigPow(__shim_BIG_TWO, __shim_FRACTION_BITS), be = Number(bits / unit), sig = bits % unit;
  if (be === 0) be = 1; else sig = sig + unit;
  var k = be - __shim_BIAS - __shim_FRACTION_BITS; // the weight of the significand's last bit
  return k >= 0 ? [sig * __shim_bigPow(__shim_BIG_TWO, k), __shim_BIG_ONE] : [sig, __shim_bigPow(__shim_BIG_TWO, -k)];
}
function __decimalDigits(x, s) {
  var r = __shim_ratio(x), num = s >= 0 ? r[0] * __shim_bigPow(__shim_BIG_TEN, s) : r[0], den = s >= 0 ? r[1] : r[1] * __shim_bigPow(__shim_BIG_TEN, -s);
  var q = num / den;
  return String(__shim_BIG_TWO * (num % den) >= den ? q + __shim_BIG_ONE : q);
}
function __decimalExponent(x) {
  var r = __shim_ratio(x);
  // whether x >= 10^e
  var atLeast = function (e) { return e >= 0 ? r[0] >= r[1] * __shim_bigPow(__shim_BIG_TEN, e) : r[0] * __shim_bigPow(__shim_BIG_TEN, -e) >= r[1]; };
  var e = Math.floor(__shim_log10(Math.abs(x)));
  while (!atLeast(e)) e--;
  while (atLeast(e + 1)) e++;
  return e;
}
// ECMA-262 WhiteSpace and LineTerminator (the model's Js.Number::isSpaceCode): TAB, LF, VT, FF, CR, SPACE, the
// other Space_Separator code points (U+00A0, U+1680, U+2000..U+200A, U+202F, U+205F, U+3000), LS, PS and ZWNBSP
function __isSpace(c) {
  return (c >= "\t".charCodeAt(0) && c <= "\r".charCodeAt(0)) || c === " ".charCodeAt(0) || c === "\u00a0".charCodeAt(0) ||
    c === "\u1680".charCodeAt(0) || (c >= "\u2000".charCodeAt(0) && c <= "\u200a".charCodeAt(0)) || c === "\u2028".charCodeAt(0) ||
    c === "\u2029".charCodeAt(0) || c === "\u202f".charCodeAt(0) || c === "\u205f".charCodeAt(0) || c === "\u3000".charCodeAt(0) ||
    c === "\ufeff".charCodeAt(0);
}
// a safe integer's digits in a radix from 2 to 36 (the model's radixGlyphs)
var __shim_toString = Number.prototype.toString;
function __radixDigits(n, radix) { return __shim_toString.call(n, radix); }
// a finite number in a radix from 2 to 36, as V8's DoubleToRadixCString writes it (the model's __radixString)
function __radixString(x, radix) { return __shim_toString.call(x, radix); }
// the last index of a sorted array of numbers whose element is at most x, or -1 (the model's lastAtMost)
function __lastAtMost(a, x) {
  var lo = 0, hi = a.length;
  while (lo < hi) {
    var mid = Math.floor((lo + hi) / 2);
    if (a[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}
// V8's DateStringTokenizer (the model's dateTokens): s's tokens { tag, length, value }, the last the end's; a word is
// looked up by its first `prefix` units with ASCII's case bit set (zero past its end) in `short`, or in `long` when
// it is longer, each keyword its [tag, value]; a numeral keeps its first `digits` digits
function __dateTokens(s, short, long, prefix, digits, NUMBER, SYMBOL, WS, UNKNOWN, END, INVALID) {
  var units = __codeUnits(s + "\u0000"), tokens = [], i = 0, ch = units[0];
  var word = function (c) {
    return c >= "A".charCodeAt(0) && (c < "\u0080".charCodeAt(0) || !__isSpace(c) || c === "\u2028".charCodeAt(0) || c === "\u2029".charCodeAt(0));
  };
  while (ch !== 0) {
    var pre = i;
    if (ch >= "0".charCodeAt(0) && ch <= "9".charCodeAt(0)) {
      var n = 0, count = 0;
      while (ch === "0".charCodeAt(0)) ch = units[++i];
      while (ch >= "0".charCodeAt(0) && ch <= "9".charCodeAt(0)) {
        if (count < digits) n = n * 10 + ch - "0".charCodeAt(0);
        count++;
        ch = units[++i];
      }
      tokens.push({ tag: NUMBER, length: i - pre, value: n });
    } else if (ch === ":".charCodeAt(0) || ch === "-".charCodeAt(0) || ch === "+".charCodeAt(0) || ch === ".".charCodeAt(0) || ch === ")".charCodeAt(0)) {
      tokens.push({ tag: SYMBOL, length: 1, value: ch });
      ch = units[++i];
    } else if (word(ch)) {
      var key = "";
      while (word(ch)) {
        if (key.length < prefix) key += String.fromCharCode(ch | ("a".charCodeAt(0) - "A".charCodeAt(0)));
        ch = units[++i];
      }
      while (key.length < prefix) key += "\u0000";
      var len = i - pre, kw = (len <= prefix ? short : long)[key];
      tokens.push(kw !== undefined ? { tag: kw[0], length: len, value: kw[1] } : { tag: INVALID, length: len, value: 0 });
    } else if (__isSpace(ch)) {
      tokens.push({ tag: WS, length: 1, value: -1 });
      ch = units[++i];
    } else if (ch === "(".charCodeAt(0)) {
      var balance = 0;
      do {
        if (ch === ")".charCodeAt(0)) --balance;
        else if (ch === "(".charCodeAt(0)) ++balance;
        ch = units[++i];
      } while (balance > 0 && ch !== 0);
      tokens.push({ tag: UNKNOWN, length: 1, value: -1 });
    } else {
      tokens.push({ tag: UNKNOWN, length: 1, value: -1 });
      ch = units[++i];
    }
  }
  tokens.push({ tag: END, length: 0, value: -1 });
  return tokens;
}
// the indices of an array of strings in a stable sort by their code units (the model's sortKeyed)
function __sortedOrder(keys) {
  var order = [];
  for (var i = 0; i < keys.length; i++) order.push(i);
  return order.sort(function (a, b) { return keys[a] < keys[b] ? -1 : keys[b] < keys[a] ? 1 : 0; });
}
// a string's code units as an array of numbers (the model's unitNumbers)
function __codeUnits(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out;
}
