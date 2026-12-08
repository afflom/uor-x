// Number formatting and parsing, bit-for-bit as node 22 (V8):
// Number.prototype.toString(radix) (V8's DoubleToRadixCString),
// toFixed, toExponential and toPrecision (exact, by the spec, on the
// binary64 value, which the model converts on its naturals), parseInt
// (V8's algorithms: Strtod for radix 10, exact rounding for powers of two,
// V8's 32-bit chunked double accumulation for the other radices),
// parseFloat, Number.isInteger, isSafeInteger, isFinite, isNaN,
// Number.parseInt/parseFloat and the Number constants.

var __number_nativeToString = Number.prototype.toString;
// the digit glyphs of every radix (a digit's value is its place); the largest
// radix uses them all (ECMA-262: radix 2 to 36), the smallest has two digits
var __number_DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";
var __number_MIN_RADIX = 2, __number_MAX_RADIX = __number_DIGITS.length;
var __number_DECIMAL = "0123456789".length, __number_HEX = "0123456789abcdef".length;
var __number_NO_DIGIT = __number_MAX_RADIX; // the value of a code that is no digit: no radix admits it
var __number_GLYPHS = __number_DIGITS.split(""); // each digit's glyph, at its value

// -------------------------------------------------------------- binary64 --
// A Number is an IEEE 754 binary64 (ECMA-262 6.1.6.1), given by its storage
// width k and precision p (IEEE 754 Table 3.5); __bitsHi and __bitsLo split
// its pattern into two words of k/2 bits.
var __number_STORAGE_BITS = 64, __number_PRECISION = 53;
var __number_FRACTION_BITS = __number_PRECISION - 1;
var __number_EXPONENT_BITS = __number_STORAGE_BITS - __number_PRECISION;
var __number_BIAS = __intPow(2, __number_EXPONENT_BITS - 1) - 1;
var __number_WORD = __intPow(2, __number_STORAGE_BITS / 2);
var __number_MIN_VALUE = __fromBits(0, 1);
var __number_EPSILON = __intPow(2, -__number_FRACTION_BITS);
var __number_TWO_P = __intPow(2, __number_PRECISION);
var __number_MAX_SAFE = __number_TWO_P - 1;
var __number_MAX_VALUE = (2 - __number_EPSILON) * __intPow(2, __number_BIAS);
// ECMA-262: toFixed is plain below 10^21; toFixed, toExponential and
// toPrecision take at most 100 digits; toPrecision is exponential below 10^-6
var __number_FIXED_LIMIT = __intPow(__number_DECIMAL, 21);
var __number_MAX_FRACTION_DIGITS = 100;
var __number_PRECISION_MIN_EXPONENT = -6;

// ------------------------------------------------------- decimal digits --
// The model converts exactly, on its naturals (Js.Number): __decimalExponent(x)
// is floor(log10(x)) for x finite and > 0, and __decimalDigits(x, s) the
// decimal digits of x * 10^s rounded half up, for an integer s.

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

// The p significant digits n (round half up) and exponent e of x (finite,
// > 0): n has exactly p digits and n * 10^(e - p + 1) is closest to x.
function __number_precision(x, p) {
  var e = __decimalExponent(x);
  var n = __decimalDigits(x, p - 1 - e);
  if (n.length > p) {
    // rounded up to 10^p
    n = n.slice(0, p);
    e++;
  }
  return { digits: n, e: e };
}

// n zeros, by doubling: one concatenation per bit of n
function __number_zeros(n) {
  var s = "", run = "0";
  while (n > 0) {
    if (n % 2 === 1) s = s + run;
    run = run + run;
    n = (n - n % 2) / 2;
  }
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
  if (x >= __number_FIXED_LIMIT) return s + __number_nativeToString.call(x);
  var m = x === 0 ? "0" : __decimalDigits(x, f);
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
    if (e < __number_PRECISION_MIN_EXPONENT || e >= p) {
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
  if (v === 0) return __number_MIN_VALUE;
  var hi = __bitsHi(v), lo = __bitsLo(v);
  if (lo === __number_WORD - 1) return __fromBits(hi + 1, 0);
  return __fromBits(hi, lo + 1);
}

// V8's DoubleToRadixCString. Each digit is written as it is found; a digit
// is the integer part of a fraction in [0, radix), which the remainder by one
// leaves exactly. The integer part's low digits are zeros while its quotient
// by the radix is at least 2^p: there its last bit weighs more than one.
function __number_toRadix(value, radix) {
  var negative = value < 0;
  if (negative) value = -value;
  var integer = Math.floor(value);
  var fraction = value - integer;
  var frac = "";
  // a fraction below delta has no digits, and delta is at least MIN_VALUE: an integer's needs no nextDouble
  var delta = fraction > 0 ? 0.5 * (__number_nextDouble(value) - value) : __number_MIN_VALUE;
  if (!(delta >= __number_MIN_VALUE)) delta = __number_MIN_VALUE;
  if (fraction >= delta) {
    frac = ".";
    do {
      fraction *= radix;
      delta *= radix;
      var rest = fraction % 1, digit = fraction - rest;
      frac = frac + __number_GLYPHS[digit];
      fraction = rest;
      // V8 tests fraction + delta > 1 second; it is the test that seldom holds
      if (fraction + delta > 1 && (fraction > 0.5 || (fraction === 0.5 && (digit & 1) === 1))) {
        // round up, carrying through the written digits (frac's first glyph
        // is the point; a carry past it goes to the integer part)
        var end = frac.length - 1;
        while (end > 0 && __number_digitValue(frac.charCodeAt(end)) === radix - 1) end--;
        if (end === 0) {
          integer += 1;
          frac = "";
        } else frac = frac.slice(0, end) + __number_GLYPHS[__number_digitValue(frac.charCodeAt(end)) + 1];
        break;
      }
    } while (fraction >= delta);
  }
  // below 2^53 the division is exact: the integer's own digits
  if (integer < __number_TWO_P) return (negative ? "-" : "") + __radixDigits(integer, radix) + frac;
  var zeros = 0;
  for (var quotient = integer / radix; quotient >= __number_TWO_P; quotient = integer / radix) {
    integer = quotient;
    zeros++;
  }
  var intDigits = __number_zeros(zeros);
  do {
    var remainder = integer % radix;
    intDigits = __number_GLYPHS[Math.floor(remainder)] + intDigits;
    integer = (integer - remainder) / radix;
  } while (integer > 0);
  return (negative ? "-" : "") + intDigits + frac;
}

// ----------------------------------------------------------- parseInt --

function __number_digitValue(c) {
  if (c >= "0".charCodeAt(0) && c <= "9".charCodeAt(0)) return c - "0".charCodeAt(0);
  if (c >= "a".charCodeAt(0) && c <= "z".charCodeAt(0)) return c - "a".charCodeAt(0) + __number_DECIMAL;
  if (c >= "A".charCodeAt(0) && c <= "Z".charCodeAt(0)) return c - "A".charCodeAt(0) + __number_DECIMAL;
  return __number_NO_DIGIT;
}

function __number_toInt32(x) {
  return x | 0;
}

function __number_parseInt(string, radix) {
  var s = String(string);
  var i = 0, n = s.length;
  while (i < n && __isSpace(s.charCodeAt(i))) i++;
  var sign = 1;
  if (i < n && s.charCodeAt(i) === "-".charCodeAt(0)) {
    sign = -1;
    i++;
  } else if (i < n && s.charCodeAt(i) === "+".charCodeAt(0)) i++;
  var r = __number_toInt32(radix);
  var stripPrefix = true;
  if (r !== 0) {
    if (r < __number_MIN_RADIX || r > __number_MAX_RADIX) return NaN;
    if (r !== __number_HEX) stripPrefix = false;
  } else r = __number_DECIMAL;
  if (stripPrefix && i + 1 < n && s.charCodeAt(i) === "0".charCodeAt(0) && (s.charCodeAt(i + 1) === "x".charCodeAt(0) || s.charCodeAt(i + 1) === "X".charCodeAt(0))) {
    i += "0x".length;
    r = __number_HEX;
  }
  var start = i;
  while (i < n && __number_digitValue(s.charCodeAt(i)) < r) i++;
  if (i === start) return NaN;
  var v;
  if (r === __number_DECIMAL) v = Number(s.slice(start, i));
  else if ((r & (r - 1)) === 0) v = __number_parsePow2(s, start, i, r);
  else v = __number_parseGeneric(s, start, i, r);
  return sign * v;
}

// Correctly rounded (to nearest, ties to even) value of the digits.
function __number_parsePow2(s, start, end, r) {
  var bitsPer = 0;
  while (__intPow(2, bitsPer) < r) bitsPer++;
  var bits = [];
  for (var i = start; i < end; i++) {
    var d = __number_digitValue(s.charCodeAt(i));
    for (var b = bitsPer - 1; b >= 0; b--) {
      var bit = Math.floor(d / __intPow(2, b)) % 2;
      if (bits.length === 0 && bit === 0) continue;
      bits.push(bit);
    }
  }
  var len = bits.length, m = 0, p = __number_PRECISION;
  if (len <= p) {
    for (var j = 0; j < len; j++) m = m * 2 + bits[j];
    return m;
  }
  for (var k = 0; k < p; k++) m = m * 2 + bits[k];
  var round = bits[p], sticky = false;
  for (var t = p + 1; t < len; t++) if (bits[t] === 1) sticky = true;
  if (round === 1 && (sticky || m % 2 === 1)) m = m + 1;
  // m * 2^(len - p), m at least 2^(p - 1) (it may be 2^p, which is exact):
  // exact while 2^(len - p) is finite, and Infinity once it is not, as is
  // the product's true value then
  return m * __intPow(2, len - p);
}

// V8's NumberParseIntHelper::HandleGenericCase: 32-bit chunks combined in
// doubles (result * multiplier + part, rounded twice).
function __number_parseGeneric(s, start, end, r) {
  var result = 0, i = start;
  // V8 skips the leading zeros first, which moves the chunk boundaries
  while (i < end && s.charCodeAt(i) === "0".charCodeAt(0)) i++;
  if (i === end) return 0;
  // V8: kMaximumMultiplier = 0xFFFFFFFF / 36, the largest multiplier a
  // uint32 chunk can take before a digit of the largest radix
  var kMaximumMultiplier = Math.floor((__intPow(2, 32) - 1) / __number_MAX_RADIX);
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
  return c >= "0".charCodeAt(0) && c <= "9".charCodeAt(0);
}

function __number_parseFloat(string) {
  var s = String(string);
  var i = 0, n = s.length;
  while (i < n && __isSpace(s.charCodeAt(i))) i++;
  var start = i;
  if (i < n && (s.charCodeAt(i) === "+".charCodeAt(0) || s.charCodeAt(i) === "-".charCodeAt(0))) i++;
  if (s.slice(i, i + "Infinity".length) === "Infinity") return s.charCodeAt(start) === "-".charCodeAt(0) ? -Infinity : Infinity;
  var digits = 0;
  while (i < n && __number_isDigit(s.charCodeAt(i))) {
    i++;
    digits++;
  }
  if (i < n && s.charCodeAt(i) === ".".charCodeAt(0)) {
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
  if (i < n && (s.charCodeAt(i) === "e".charCodeAt(0) || s.charCodeAt(i) === "E".charCodeAt(0))) {
    var k = i + 1;
    if (k < n && (s.charCodeAt(k) === "+".charCodeAt(0) || s.charCodeAt(k) === "-".charCodeAt(0))) k++;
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
    var r = radix === undefined ? __number_DECIMAL : __toInteger(radix);
    if (r < __number_MIN_RADIX || r > __number_MAX_RADIX) throw new RangeError("toString() radix must be between 2 and 36");
    if (r === __number_DECIMAL) return __number_nativeToString.call(x);
    if (x !== x) return "NaN";
    if (x === Infinity) return "Infinity";
    if (x === -Infinity) return "-Infinity";
    return __number_toRadix(x, r);
  });
  __define(Number.prototype, "toFixed", function toFixed(fractionDigits) {
    var x = __number_thisNumber(this, "toFixed");
    var f = __toInteger(fractionDigits);
    if (f === Infinity || f === -Infinity) throw new RangeError("toFixed() digits argument must be between 0 and 100");
    if (f < 0 || f > __number_MAX_FRACTION_DIGITS) throw new RangeError("toFixed() digits argument must be between 0 and 100");
    if (x !== x || x === Infinity || x === -Infinity) return __number_nativeToString.call(x);
    return __number_toFixed(x, f);
  });
  __define(Number.prototype, "toExponential", function toExponential(fractionDigits) {
    var x = __number_thisNumber(this, "toExponential");
    var f = __toInteger(fractionDigits);
    if (x !== x || x === Infinity || x === -Infinity) return __number_nativeToString.call(x);
    if (f < 0 || f > __number_MAX_FRACTION_DIGITS) throw new RangeError("toExponential() argument must be between 0 and 100");
    return __number_toExponential(x, f, fractionDigits === undefined);
  });
  __define(Number.prototype, "toPrecision", function toPrecision(precision) {
    var x = __number_thisNumber(this, "toPrecision");
    if (precision === undefined) return __number_nativeToString.call(x);
    var p = __toInteger(precision);
    if (x !== x || x === Infinity || x === -Infinity) return __number_nativeToString.call(x);
    if (p < 1 || p > __number_MAX_FRACTION_DIGITS) throw new RangeError("toPrecision() argument must be between 1 and 100");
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
    return typeof x === "number" && x - x === 0 && Math.floor(x) === x && Math.abs(x) <= __number_MAX_SAFE;
  });
  var constants = [
    ["EPSILON", __number_EPSILON],
    ["MAX_SAFE_INTEGER", __number_MAX_SAFE],
    ["MIN_SAFE_INTEGER", -__number_MAX_SAFE],
    ["MAX_VALUE", __number_MAX_VALUE],
    ["MIN_VALUE", __number_MIN_VALUE],
    ["NaN", NaN],
    ["NEGATIVE_INFINITY", -Infinity],
    ["POSITIVE_INFINITY", Infinity],
  ];
  for (var i = 0; i < constants.length; i++)
    Object.defineProperty(Number, constants[i][0], { value: constants[i][1], writable: false, enumerable: false, configurable: false });
})();
