// Number formatting and parsing, bit-for-bit as node 22 (V8):
// Number.prototype.toString(radix) (V8's DoubleToRadixCString),
// toFixed, toExponential and toPrecision (exact, by the spec, on the
// binary64 value, with a small arbitrary-precision integer), parseInt
// (V8's algorithms: Strtod for radix 10, exact rounding for powers of two,
// V8's 32-bit chunked double accumulation for the other radices),
// parseFloat, Number.isInteger, isSafeInteger, isFinite, isNaN,
// Number.parseInt/parseFloat and the Number constants.

var __number_nativeToString = Number.prototype.toString;
var __number_DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";

// --------------------------------------------- big unsigned integers --
// Little-endian arrays of base-1e7 limbs, no high zero limbs; 0 is [].

var __number_BASE = 10000000;

function __number_bnFrom(n) {
  var a = [];
  while (n > 0) {
    var q = Math.floor(n / __number_BASE);
    a.push(n - q * __number_BASE);
    n = q;
  }
  return a;
}

// a * s for an integer 0 <= s < 2^29
function __number_bnMulSmall(a, s) {
  if (s === 0 || a.length === 0) return [];
  var out = [], carry = 0;
  for (var i = 0; i < a.length; i++) {
    var t = a[i] * s + carry;
    carry = Math.floor(t / __number_BASE);
    out.push(t - carry * __number_BASE);
  }
  while (carry > 0) {
    var q = Math.floor(carry / __number_BASE);
    out.push(carry - q * __number_BASE);
    carry = q;
  }
  return out;
}

// floor(a / s) for an integer 1 <= s < 2^29
function __number_bnDivSmall(a, s) {
  var out = [], rem = 0;
  for (var i = a.length - 1; i >= 0; i--) {
    var t = rem * __number_BASE + a[i];
    var q = Math.floor(t / s);
    rem = t - q * s;
    out[i] = q;
  }
  var n = out.length;
  while (n > 0 && out[n - 1] === 0) n--;
  return n === out.length ? out : out.slice(0, n);
}

function __number_bnMulPow2(a, k) {
  while (k >= 24) {
    a = __number_bnMulSmall(a, 16777216);
    k -= 24;
  }
  return k > 0 ? __number_bnMulSmall(a, Math.pow(2, k)) : a;
}

function __number_bnDivPow2(a, k) {
  while (k >= 24) {
    a = __number_bnDivSmall(a, 16777216);
    k -= 24;
  }
  return k > 0 ? __number_bnDivSmall(a, Math.pow(2, k)) : a;
}

function __number_bnMulPow10(a, k) {
  if (a.length === 0) return a;
  var limbs = Math.floor(k / 7);
  if (limbs > 0) {
    var z = [];
    for (var i = 0; i < limbs; i++) z.push(0);
    a = z.concat(a);
  }
  return __number_bnMulSmall(a, Math.pow(10, k - limbs * 7));
}

function __number_bnDivPow10(a, k) {
  var limbs = Math.floor(k / 7);
  if (limbs > 0) a = a.slice(limbs);
  return __number_bnDivSmall(a, Math.pow(10, k - limbs * 7));
}

function __number_bnCmp(a, b) {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  for (var i = a.length - 1; i >= 0; i--) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

// a - b for a >= b
function __number_bnSub(a, b) {
  var out = [], borrow = 0;
  for (var i = 0; i < a.length; i++) {
    var t = a[i] - borrow - (i < b.length ? b[i] : 0);
    if (t < 0) {
      t += __number_BASE;
      borrow = 1;
    } else borrow = 0;
    out.push(t);
  }
  var n = out.length;
  while (n > 0 && out[n - 1] === 0) n--;
  return out.slice(0, n);
}

function __number_bnAddOne(a) {
  var out = a.slice(0), i = 0;
  for (;;) {
    if (i === out.length) {
      out.push(1);
      return out;
    }
    if (out[i] + 1 < __number_BASE) {
      out[i] = out[i] + 1;
      return out;
    }
    out[i] = 0;
    i++;
  }
}

function __number_bnToDecimal(a) {
  if (a.length === 0) return "0";
  var s = __number_nativeToString.call(a[a.length - 1]);
  for (var i = a.length - 2; i >= 0; i--) {
    var d = __number_nativeToString.call(a[i]);
    while (d.length < 7) d = "0" + d;
    s = s + d;
  }
  return s;
}

// A rational num/den with den = 2^p2 * 10^p10.
// round-half-up(num / den)
function __number_roundDiv(num, p2, p10) {
  var q = __number_bnDivPow10(__number_bnDivPow2(num, p2), p10);
  var back = __number_bnMulPow10(__number_bnMulPow2(q, p2), p10);
  var rem2 = __number_bnMulSmall(__number_bnSub(num, back), 2);
  var den = __number_bnMulPow10(__number_bnMulPow2([1], p2), p10);
  return __number_bnCmp(rem2, den) >= 0 ? __number_bnAddOne(q) : q;
}

// x (finite, > 0) as m * 2^k with integer m
function __number_decompose(x) {
  var hi = __bitsHi(x), lo = __bitsLo(x);
  var be = (hi >>> 20) & 2047;
  var m = (hi & 1048575) * 4294967296 + lo;
  if (be === 0) return { m: m, k: -1074 };
  return { m: m + 4503599627370496, k: be - 1075 };
}

// The exact value x * 10^s (s may be negative) as a fraction
// {num, p2, p10} = num / (2^p2 * 10^p10), num an integer.
function __number_scaled(x, s) {
  var d = __number_decompose(x);
  var num = __number_bnFrom(d.m), p2 = 0, p10 = 0;
  if (d.k >= 0) num = __number_bnMulPow2(num, d.k);
  else p2 = -d.k;
  if (s >= 0) num = __number_bnMulPow10(num, s);
  else p10 = -s;
  return { num: num, p2: p2, p10: p10 };
}

// Compare x (finite, > 0) with 10^e exactly.
function __number_cmpPow10(x, e) {
  var f = __number_scaled(x, -e);
  // x / 10^e = num / (2^p2 10^p10) against 1
  var den = __number_bnMulPow10(__number_bnMulPow2([1], f.p2), f.p10);
  return __number_bnCmp(f.num, den);
}

// The decimal digits and exponent of String(x): x = 0.d1d2... * 10^(e+1),
// i.e. d1.d2... * 10^e. For x finite and > 0.
function __number_shortest(x) {
  var s = __number_nativeToString.call(x), digits = "", e = 0;
  var ei = s.indexOf("e");
  var mant = ei < 0 ? s : s.slice(0, ei);
  var exp = ei < 0 ? 0 : Number(s.slice(ei + 1));
  var dot = mant.indexOf(".");
  var intPart = dot < 0 ? mant : mant.slice(0, dot), fracPart = dot < 0 ? "" : mant.slice(dot + 1);
  var all = intPart + fracPart, lead = 0;
  while (lead < all.length - 1 && all.charAt(lead) === "0") lead++;
  digits = all.slice(lead);
  e = intPart.length - 1 - lead + exp;
  var end = digits.length;
  while (end > 1 && digits.charAt(end - 1) === "0") end--;
  return { digits: digits.slice(0, end), e: e };
}

// floor(log10(x)) for x finite and > 0
function __number_exponent(x) {
  var e = __number_shortest(x).e;
  while (__number_cmpPow10(x, e) < 0) e--;
  while (__number_cmpPow10(x, e + 1) >= 0) e++;
  return e;
}

// The p significant digits n (round half up) and exponent e of x (finite,
// > 0): n has exactly p digits and n * 10^(e - p + 1) is closest to x.
function __number_precision(x, p) {
  var e = __number_exponent(x);
  var f = __number_scaled(x, p - 1 - e);
  var n = __number_bnToDecimal(__number_roundDiv(f.num, f.p2, f.p10));
  if (n.length > p) {
    // rounded up to 10^p
    n = n.slice(0, p);
    e++;
  }
  return { digits: n, e: e };
}

function __number_zeros(n) {
  var s = "";
  for (var i = 0; i < n; i++) s = s + "0";
  return s;
}

function __number_thisNumber(v, method) {
  if (typeof v === "number") return v;
  if (typeof v === "object" && v !== null && Object.prototype.toString.call(v) === "[object Number]")
    return Number.prototype.valueOf.call(v);
  throw new TypeError("Number.prototype." + method + " requires that 'this' be a Number");
}

function __number_expSuffix(e) {
  return e < 0 ? "e-" + __number_nativeToString.call(-e) : "e+" + __number_nativeToString.call(e);
}

// ------------------------------------------------------------ toFixed --

function __number_toFixed(x, f) {
  var s = "";
  if (x < 0) {
    s = "-";
    x = -x;
  }
  if (x >= 1e21) return s + __number_nativeToString.call(x);
  var m;
  if (x === 0) m = "0";
  else {
    var sc = __number_scaled(x, f);
    m = __number_bnToDecimal(__number_roundDiv(sc.num, sc.p2, sc.p10));
  }
  if (f !== 0) {
    var k = m.length;
    if (k <= f) {
      m = __number_zeros(f + 1 - k) + m;
      k = f + 1;
    }
    m = m.slice(0, k - f) + "." + m.slice(k - f);
  }
  return s + m;
}

// ------------------------------------------------------ toExponential --

function __number_toExponential(x, f, shortest) {
  var s = "";
  if (x < 0) {
    s = "-";
    x = -x;
  }
  var m, e;
  if (x === 0) {
    m = __number_zeros(shortest ? 1 : f + 1);
    e = 0;
  } else if (shortest) {
    var sh = __number_shortest(x);
    m = sh.digits;
    e = sh.e;
  } else {
    var pr = __number_precision(x, f + 1);
    m = pr.digits;
    e = pr.e;
  }
  if (m.length > 1) m = m.charAt(0) + "." + m.slice(1);
  return s + m + __number_expSuffix(e);
}

// -------------------------------------------------------- toPrecision --

function __number_toPrecision(x, p) {
  var s = "";
  if (x < 0) {
    s = "-";
    x = -x;
  }
  var m, e;
  if (x === 0) {
    m = __number_zeros(p);
    e = 0;
  } else {
    var pr = __number_precision(x, p);
    m = pr.digits;
    e = pr.e;
    if (e < -6 || e >= p) {
      if (p !== 1) m = m.charAt(0) + "." + m.slice(1);
      return s + m + __number_expSuffix(e);
    }
  }
  if (e === p - 1) return s + m;
  if (e >= 0) return s + m.slice(0, e + 1) + "." + m.slice(e + 1);
  return s + "0." + __number_zeros(-(e + 1)) + m;
}

// ------------------------------------------------------ toString(radix) --

function __number_nextDouble(v) {
  // v >= 0 and finite, or +0 / -0
  if (v === 0) return 5e-324;
  var hi = __bitsHi(v), lo = __bitsLo(v);
  if (lo === 4294967295) return __fromBits(hi + 1, 0);
  return __fromBits(hi, lo + 1);
}

function __number_exponentOf(v) {
  // V8's Double::Exponent: the binary exponent of the significand as an
  // integer (denormals: -1074)
  var be = (__bitsHi(v) >>> 20) & 2047;
  return be === 0 ? -1074 : be - 1075;
}

function __number_toRadix(value, radix) {
  var negative = value < 0;
  if (negative) value = -value;
  var integer = Math.floor(value);
  var fraction = value - integer;
  var delta = 0.5 * (__number_nextDouble(value) - value);
  if (!(delta >= 5e-324)) delta = 5e-324;
  var frac = "";
  if (fraction >= delta) {
    var digits = [];
    do {
      fraction *= radix;
      delta *= radix;
      var digit = Math.floor(fraction);
      digits.push(digit);
      fraction -= digit;
      if (fraction > 0.5 || (fraction === 0.5 && (digit & 1) === 1)) {
        if (fraction + delta > 1) {
          // round up, carrying through the written digits
          for (;;) {
            if (digits.length === 0) {
              integer += 1;
              break;
            }
            var last = digits.pop();
            if (last + 1 < radix) {
              digits.push(last + 1);
              break;
            }
          }
          break;
        }
      }
    } while (fraction >= delta);
    if (digits.length > 0) {
      frac = ".";
      for (var i = 0; i < digits.length; i++) frac = frac + __number_DIGITS.charAt(digits[i]);
    }
  }
  var intDigits = "";
  while (__number_exponentOf(integer / radix) > 0) {
    integer /= radix;
    intDigits = "0" + intDigits;
  }
  do {
    var remainder = integer % radix;
    intDigits = __number_DIGITS.charAt(Math.floor(remainder)) + intDigits;
    integer = (integer - remainder) / radix;
  } while (integer > 0);
  return (negative ? "-" : "") + intDigits + frac;
}

// ----------------------------------------------------------- parseInt --

function __number_digitValue(c) {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 97 && c <= 122) return c - 87;
  if (c >= 65 && c <= 90) return c - 55;
  return 99;
}

function __number_toInt32(x) {
  return x | 0;
}

function __number_parseInt(string, radix) {
  var s = String(string);
  var i = 0, n = s.length;
  while (i < n && __isSpace(s.charCodeAt(i))) i++;
  var sign = 1;
  if (i < n && s.charCodeAt(i) === 45) {
    sign = -1;
    i++;
  } else if (i < n && s.charCodeAt(i) === 43) i++;
  var r = __number_toInt32(radix);
  var stripPrefix = true;
  if (r !== 0) {
    if (r < 2 || r > 36) return NaN;
    if (r !== 16) stripPrefix = false;
  } else r = 10;
  if (stripPrefix && i + 1 < n && s.charCodeAt(i) === 48 && (s.charCodeAt(i + 1) === 120 || s.charCodeAt(i + 1) === 88)) {
    i += 2;
    r = 16;
  }
  var start = i;
  while (i < n && __number_digitValue(s.charCodeAt(i)) < r) i++;
  if (i === start) return NaN;
  var v;
  if (r === 10) v = Number(s.slice(start, i));
  else if (r === 2 || r === 4 || r === 8 || r === 16 || r === 32) v = __number_parsePow2(s, start, i, r);
  else v = __number_parseGeneric(s, start, i, r);
  return sign * v;
}

// Correctly rounded (to nearest, ties to even) value of the digits.
function __number_parsePow2(s, start, end, r) {
  var bitsPer = r === 2 ? 1 : r === 4 ? 2 : r === 8 ? 3 : r === 16 ? 4 : 5;
  var bits = [];
  for (var i = start; i < end; i++) {
    var d = __number_digitValue(s.charCodeAt(i));
    for (var b = bitsPer - 1; b >= 0; b--) {
      var bit = Math.floor(d / Math.pow(2, b)) % 2;
      if (bits.length === 0 && bit === 0) continue;
      bits.push(bit);
    }
  }
  var len = bits.length, m = 0;
  if (len <= 53) {
    for (var j = 0; j < len; j++) m = m * 2 + bits[j];
    return m;
  }
  for (var k = 0; k < 53; k++) m = m * 2 + bits[k];
  var round = bits[53], sticky = false;
  for (var t = 54; t < len; t++) if (bits[t] === 1) sticky = true;
  if (round === 1 && (sticky || m % 2 === 1)) m = m + 1;
  // m * 2^(len - 53); m may be 2^53 here, which is exact
  var e = len - 53;
  while (e > 0) {
    var step = e > 1000 ? 1000 : e;
    m = m * Math.pow(2, step);
    e -= step;
  }
  return m;
}

// V8's NumberParseIntHelper::HandleGenericCase: 32-bit chunks combined in
// doubles (result * multiplier + part, rounded twice).
function __number_parseGeneric(s, start, end, r) {
  var result = 0, i = start;
  // V8 skips the leading zeros first, which moves the chunk boundaries
  while (i < end && s.charCodeAt(i) === 48) i++;
  if (i === end) return 0;
  var kMaximumMultiplier = 119304647; // 0xFFFFFFFF / 36
  var done = false;
  do {
    var part = 0, multiplier = 1;
    for (;;) {
      if (i >= end) {
        done = true;
        break;
      }
      var d = __number_digitValue(s.charCodeAt(i));
      var m = multiplier * r;
      if (m > kMaximumMultiplier) break;
      part = part * r + d;
      multiplier = m;
      i++;
      if (i === end) {
        done = true;
        break;
      }
    }
    result = result * multiplier + part;
  } while (!done);
  return result;
}

// --------------------------------------------------------- parseFloat --

function __number_isDigit(c) {
  return c >= 48 && c <= 57;
}

function __number_parseFloat(string) {
  var s = String(string);
  var i = 0, n = s.length;
  while (i < n && __isSpace(s.charCodeAt(i))) i++;
  var start = i;
  if (i < n && (s.charCodeAt(i) === 43 || s.charCodeAt(i) === 45)) i++;
  if (s.slice(i, i + 8) === "Infinity") return s.charCodeAt(start) === 45 ? -Infinity : Infinity;
  var digits = 0;
  while (i < n && __number_isDigit(s.charCodeAt(i))) {
    i++;
    digits++;
  }
  if (i < n && s.charCodeAt(i) === 46) {
    var j = i + 1, fd = 0;
    while (j < n && __number_isDigit(s.charCodeAt(j))) {
      j++;
      fd++;
    }
    if (digits > 0 || fd > 0) {
      i = j;
      digits += fd;
    }
  }
  if (digits === 0) return NaN;
  if (i < n && (s.charCodeAt(i) === 101 || s.charCodeAt(i) === 69)) {
    var k = i + 1;
    if (k < n && (s.charCodeAt(k) === 43 || s.charCodeAt(k) === 45)) k++;
    var ed = k;
    while (k < n && __number_isDigit(s.charCodeAt(k))) k++;
    if (k > ed) i = k;
  }
  return Number(s.slice(start, i));
}

// --------------------------------------------------------- installing --

(function () {
  __define(Number.prototype, "toString", function toString(radix) {
    var x = __number_thisNumber(this, "toString");
    var r = radix === undefined ? 10 : __toInteger(radix);
    if (r < 2 || r > 36) throw new RangeError("toString() radix must be between 2 and 36");
    if (r === 10) return __number_nativeToString.call(x);
    if (x !== x) return "NaN";
    if (x === Infinity) return "Infinity";
    if (x === -Infinity) return "-Infinity";
    return __number_toRadix(x, r);
  });
  __define(Number.prototype, "toFixed", function toFixed(fractionDigits) {
    var x = __number_thisNumber(this, "toFixed");
    var f = __toInteger(fractionDigits);
    if (f === Infinity || f === -Infinity) throw new RangeError("toFixed() digits argument must be between 0 and 100");
    if (f < 0 || f > 100) throw new RangeError("toFixed() digits argument must be between 0 and 100");
    if (x !== x || x === Infinity || x === -Infinity) return __number_nativeToString.call(x);
    return __number_toFixed(x, f);
  });
  __define(Number.prototype, "toExponential", function toExponential(fractionDigits) {
    var x = __number_thisNumber(this, "toExponential");
    var f = __toInteger(fractionDigits);
    if (x !== x || x === Infinity || x === -Infinity) return __number_nativeToString.call(x);
    if (f < 0 || f > 100) throw new RangeError("toExponential() argument must be between 0 and 100");
    return __number_toExponential(x, f, fractionDigits === undefined);
  });
  __define(Number.prototype, "toPrecision", function toPrecision(precision) {
    var x = __number_thisNumber(this, "toPrecision");
    if (precision === undefined) return __number_nativeToString.call(x);
    var p = __toInteger(precision);
    if (x !== x || x === Infinity || x === -Infinity) return __number_nativeToString.call(x);
    if (p < 1 || p > 100) throw new RangeError("toPrecision() argument must be between 1 and 100");
    return __number_toPrecision(x, p);
  });

  var parseIntFn = function parseInt(string, radix) {
    return __number_parseInt(string, radix);
  };
  var parseFloatFn = function parseFloat(string) {
    return __number_parseFloat(string);
  };
  __define(globalThis, "parseInt", parseIntFn);
  __define(globalThis, "parseFloat", parseFloatFn);
  __define(Number, "parseInt", parseIntFn);
  __define(Number, "parseFloat", parseFloatFn);
  __define(Number, "isFinite", function isFinite(x) {
    return typeof x === "number" && x - x === 0;
  });
  __define(Number, "isNaN", function isNaN(x) {
    return typeof x === "number" && x !== x;
  });
  __define(Number, "isInteger", function isInteger(x) {
    return typeof x === "number" && x - x === 0 && Math.floor(x) === x;
  });
  __define(Number, "isSafeInteger", function isSafeInteger(x) {
    return typeof x === "number" && x - x === 0 && Math.floor(x) === x && Math.abs(x) <= 9007199254740991;
  });
  var constants = [
    ["EPSILON", 2.220446049250313e-16],
    ["MAX_SAFE_INTEGER", 9007199254740991],
    ["MIN_SAFE_INTEGER", -9007199254740991],
    ["MAX_VALUE", 1.7976931348623157e308],
    ["MIN_VALUE", 5e-324],
    ["NaN", NaN],
    ["NEGATIVE_INFINITY", -Infinity],
    ["POSITIVE_INFINITY", Infinity],
  ];
  for (var i = 0; i < constants.length; i++)
    Object.defineProperty(Number, constants[i][0], { value: constants[i][1], writable: false, enumerable: false, configurable: false });
})();
