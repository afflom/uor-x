// Unicode-dependent String operations, matching node 22 (V8 with ICU 78,
// Unicode 17): full case conversion (with Final_Sigma), normalization
// (NFC, NFD, NFKC, NFKD), whitespace trimming, code point access, padding,
// well-formedness, and localeCompare (exact for ASCII strings; other strings
// are a host call to Intl.Collator).
//
// The data is in prelude/lib/unicode-tables.js (global __unicode_data),
// generated from node by prelude/tools/gen-unicode-tables.mjs; load it
// BEFORE this file. Tables are decoded lazily, on first use, and a table
// keyed by code point a chunk at a time: the chunk a lookup reaches. A
// lookup finds its run or chunk among sorted starts with __lastAtMost (native).

// ------------------------------------------------------------ decoding --

// A table keyed by code point (gen-unicode-tables.mjs) is in chunks: its
// function of __unicode_data gives the gaps between the chunks' first keys
// (decimal numerals separated by commas, split natively and each read with
// ToNumber), then each chunk's text, whose units are its numbers, read all
// at once by __codeUnits (native). The text is built and the first keys
// decoded when a lookup first reaches the table, and a chunk is decoded when
// one first reaches it.
var __unicode_SEP = ",";
// A number n is the unit __unicode_BIAS + n, below U+A000: from U+3400 the
// units are ideographs and hexagrams, which NFC leaves as they are. The
// units are read as they are, so a number read is less __unicode_BIAS, and
// two of them read alike are compared as they are. A code point is two
// numbers, its quotient and remainder by __unicode_SPAN: the first unit
// times __unicode_SPAN, plus the second, less __unicode_CP_BIAS.
const __unicode_BIAS = "\u3400".charCodeAt(0);
const __unicode_SPAN = "\uA000".charCodeAt(0) - __unicode_BIAS;
const __unicode_CP_BIAS = __unicode_BIAS * __unicode_SPAN + __unicode_BIAS;
function __unicode_chunked(data) {
  return { data: data, text: null, start: null, decoded: [] };
}
// The chunk whose keys take in k, or null when k is before them all:
// { base, n, keys, units }: its first key less __unicode_BIAS (a key less it
// is the key's unit), its count of records, its keys' units and all its
// units (units[0] is n's, its keys follow, then its columns, a table's own).
function __unicode_chunk(T, k) {
  if (T.start === null) {
    T.text = T.data();
    var start = T.text[0].split(__unicode_SEP), prev = 0;
    for (var j = 0; j < start.length; j++) start[j] = prev = prev + +start[j];
    T.start = start;
  }
  var i = __lastAtMost(T.start, k);
  if (i < 0) return null;
  var chunk = T.decoded[i];
  if (chunk === undefined) {
    var units = __codeUnits(T.text[i + 1]), n = units[0] - __unicode_BIAS;
    chunk = T.decoded[i] = { base: T.start[i] - __unicode_BIAS, n: n, keys: units.slice(1, 1 + n), units: units };
  }
  return chunk;
}
// the index of key k among a chunk's records, or -1
function __unicode_index(chunk, k) {
  var key = k - chunk.base, i = __lastAtMost(chunk.keys, key);
  return i >= 0 && chunk.keys[i] === key ? i : -1;
}
// A table of ranges: their last code points (less the chunk's first key).
// Whether c is in one.
function __unicode_inRanges(T, c) {
  var chunk = __unicode_chunk(T, c);
  if (chunk === null) return false;
  var key = c - chunk.base, i = __lastAtMost(chunk.keys, key);
  return i >= 0 && key <= chunk.units[1 + chunk.n + i];
}
// A table of texts (sequences of code points): n + 1 bounds, where in the
// chunk's units each text starts and where the last ends, then the texts'
// code points (record i's text is units bounds[i] to bounds[i + 1]).

function __unicode_fromCp(c) {
  if (c < __SUPPLEMENTARY) return String.fromCharCode(c);
  c -= __SUPPLEMENTARY;
  return String.fromCharCode(__HIGH_SURROGATE + Math.floor(c / __SURROGATE_SPAN), __LOW_SURROGATE + (c % __SURROGATE_SPAN));
}
function __unicode_this(t, name) {
  if (t === null || t === undefined) throw new TypeError("String.prototype." + name + " called on null or undefined");
  return String(t);
}

// --------------------------------------------------------- case mapping --

// Tables: upper and lower, runs of code points that map to one, each start's
// mapping as far from it as each other's: the runs' last code points (less
// the chunk's first key), their strides, then the code point each start
// maps to; upperMulti and lowerMulti, the
// mappings to more than one code point, a table of texts; cased and
// ignorable, Final_Sigma's classes, tables of ranges.
var __unicode_caseData = null;
function __unicode_case() {
  if (__unicode_caseData === null) {
    var D = __unicode_data;
    __unicode_caseData = {
      upper: __unicode_chunked(D.upper), upperMulti: __unicode_chunked(D.upperMulti),
      lower: __unicode_chunked(D.lower), lowerMulti: __unicode_chunked(D.lowerMulti),
      cased: __unicode_chunked(D.cased), ignorable: __unicode_chunked(D.ignorable),
    };
  }
  return __unicode_caseData;
}
// the mapping of one code point (c >= 128) as a string, or null if unchanged
function __unicode_mapCp(runTable, multi, c) {
  var chunk = __unicode_chunk(multi, c), at = chunk === null ? -1 : __unicode_index(chunk, c), units, n;
  if (at >= 0) {
    units = chunk.units;
    n = chunk.n;
    var out = "", end = units[2 + n + at] - __unicode_BIAS;
    for (var p = units[1 + n + at] - __unicode_BIAS; p < end; p += 2) out += __unicode_fromCp(units[p] * __unicode_SPAN + units[p + 1] - __unicode_CP_BIAS);
    return out;
  }
  chunk = __unicode_chunk(runTable, c);
  if (chunk === null) return null;
  units = chunk.units;
  n = chunk.n;
  var key = c - chunk.base, i = __lastAtMost(chunk.keys, key);
  if (i < 0 || key > units[1 + n + i]) return null;
  var offset = key - chunk.keys[i];
  if (offset % (units[1 + 2 * n + i] - __unicode_BIAS) !== 0) return null;
  return __unicode_fromCp(units[1 + 3 * n + 2 * i] * __unicode_SPAN + units[2 + 3 * n + 2 * i] - __unicode_CP_BIAS + offset);
}
// Final_Sigma context: is there a cased letter before index i (dir -1) or
// from index i on (dir 1), skipping case-ignorable code points?
function __unicode_casedContext(s, i, dir) {
  var T = __unicode_case();
  for (;;) {
    var c;
    if (dir < 0) {
      if (i <= 0) return false;
      c = s.charCodeAt(--i);
      if (c >= __LOW_SURROGATE && c <= __LOW_SURROGATE_LAST && i > 0) {
        var h = s.charCodeAt(i - 1);
        if (h >= __HIGH_SURROGATE && h <= __HIGH_SURROGATE_LAST) {
          c = (h - __HIGH_SURROGATE) * __SURROGATE_SPAN + (c - __LOW_SURROGATE) + __SUPPLEMENTARY;
          i--;
        }
      }
    } else {
      if (i >= s.length) return false;
      c = s.charCodeAt(i++);
      if (c >= __HIGH_SURROGATE && c <= __HIGH_SURROGATE_LAST && i < s.length) {
        var l = s.charCodeAt(i);
        if (l >= __LOW_SURROGATE && l <= __LOW_SURROGATE_LAST) {
          c = (c - __HIGH_SURROGATE) * __SURROGATE_SPAN + (l - __LOW_SURROGATE) + __SUPPLEMENTARY;
          i++;
        }
      }
    }
    if (__unicode_inRanges(T.ignorable, c)) continue;
    return __unicode_inRanges(T.cased, c);
  }
}
function __unicode_convertCase(s, upper) {
  var T = null, out = "", last = 0, n = s.length;
  for (var i = 0; i < n; i++) {
    var c = s.charCodeAt(i), m = null, w = 1;
    if (c < "\u0080".charCodeAt(0)) {
      if (upper ? c >= "a".charCodeAt(0) && c <= "z".charCodeAt(0) : c >= "A".charCodeAt(0) && c <= "Z".charCodeAt(0))
        m = String.fromCharCode(upper ? c - ("a".charCodeAt(0) - "A".charCodeAt(0)) : c + ("a".charCodeAt(0) - "A".charCodeAt(0)));
      else continue;
    } else {
      if (T === null) T = __unicode_case();
      if (c >= __HIGH_SURROGATE && c <= __HIGH_SURROGATE_LAST && i + 1 < n) {
        var l = s.charCodeAt(i + 1);
        if (l >= __LOW_SURROGATE && l <= __LOW_SURROGATE_LAST) {
          c = (c - __HIGH_SURROGATE) * __SURROGATE_SPAN + (l - __LOW_SURROGATE) + __SUPPLEMENTARY;
          w = 2;
        }
      }
      if (c === "Σ".charCodeAt(0) && !upper)
        m = __unicode_casedContext(s, i, -1) && !__unicode_casedContext(s, i + 1, 1) ? "ς" : "σ";
      else if (c >= __HIGH_SURROGATE && c <= __LOW_SURROGATE_LAST) m = null;
      else m = upper ? __unicode_mapCp(T.upper, T.upperMulti, c) : __unicode_mapCp(T.lower, T.lowerMulti, c);
    }
    if (m !== null) {
      out += s.slice(last, i) + m;
      last = i + w;
    }
    i += w - 1;
  }
  return last === 0 ? s : out + s.slice(last);
}

__define(String.prototype, "toUpperCase", function toUpperCase() {
  return __unicode_convertCase(__unicode_this(this, "toUpperCase"), true);
});
__define(String.prototype, "toLowerCase", function toLowerCase() {
  return __unicode_convertCase(__unicode_this(this, "toLowerCase"), false);
});

// A locale argument that cannot change the result (any well-formed tag
// whose language is not tr, az, lt or el) is the default conversion; other
// arguments are a host call. A tag's subtags (RFC 5646 2.1): the language
// two or three letters, the others alphanumerics, at most eight.
var __unicode_kMinSubtag = 2, __unicode_kMaxLanguage = 3, __unicode_kMaxSubtag = 8;
function __unicode_plainLocale(loc) {
  if (loc === undefined) return true;
  if (Array.isArray(loc)) return loc.length === 0 || (loc.length === 1 && typeof loc[0] === "string" && __unicode_plainLocale(loc[0]));
  if (typeof loc !== "string") return false;
  var parts = loc.split("-");
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (p.length < __unicode_kMinSubtag || p.length > (i === 0 ? __unicode_kMaxLanguage : __unicode_kMaxSubtag)) return false;
    for (var k = 0; k < p.length; k++) {
      var c = p.charCodeAt(k);
      if (!((c >= "a".charCodeAt(0) && c <= "z".charCodeAt(0)) || (c >= "A".charCodeAt(0) && c <= "Z".charCodeAt(0))
        || (i > 0 && c >= "0".charCodeAt(0) && c <= "9".charCodeAt(0)))) return false;
    }
  }
  var lang = parts[0].toLowerCase();
  return lang !== "tr" && lang !== "az" && lang !== "lt" && lang !== "el";
}
__define(String.prototype, "toLocaleUpperCase", function toLocaleUpperCase() {
  var s = __unicode_this(this, "toLocaleUpperCase"), loc = arguments[0];
  if (!__unicode_plainLocale(loc)) return __host("String.prototype.toLocaleUpperCase", s, loc);
  return __unicode_convertCase(s, true);
});
__define(String.prototype, "toLocaleLowerCase", function toLocaleLowerCase() {
  var s = __unicode_this(this, "toLocaleLowerCase"), loc = arguments[0];
  if (!__unicode_plainLocale(loc)) return __host("String.prototype.toLocaleLowerCase", s, loc);
  return __unicode_convertCase(s, false);
});

// ----------------------------------------------------------- whitespace --

var __unicode_spaceData = null;
function __unicode_isSpace(c) {
  if (c === " ".charCodeAt(0) || (c >= "\t".charCodeAt(0) && c <= "\r".charCodeAt(0))) return true;
  if (c < "\u0080".charCodeAt(0)) return false;
  if (__unicode_spaceData === null) __unicode_spaceData = __unicode_chunked(__unicode_data.space);
  return __unicode_inRanges(__unicode_spaceData, c);
}
function __unicode_trim(s, start, end) {
  var lo = 0, hi = s.length;
  if (start) while (lo < hi && __unicode_isSpace(s.charCodeAt(lo))) lo++;
  if (end) while (hi > lo && __unicode_isSpace(s.charCodeAt(hi - 1))) hi--;
  return s.slice(lo, hi);
}
__define(String.prototype, "trim", function trim() {
  return __unicode_trim(__unicode_this(this, "trim"), true, true);
});
__define(String.prototype, "trimStart", function trimStart() {
  return __unicode_trim(__unicode_this(this, "trimStart"), true, false);
});
__define(String.prototype, "trimEnd", function trimEnd() {
  return __unicode_trim(__unicode_this(this, "trimEnd"), false, true);
});
__define(String.prototype, "trimLeft", String.prototype.trimStart);
__define(String.prototype, "trimRight", String.prototype.trimEnd);

// ------------------------------------------------- code points, padding --

__define(String.prototype, "codePointAt", function codePointAt(pos) {
  var s = __unicode_this(this, "codePointAt"), p = __toInteger(pos);
  if (p < 0 || p >= s.length) return undefined;
  var c = s.charCodeAt(p);
  if (c < __HIGH_SURROGATE || c > __HIGH_SURROGATE_LAST || p + 1 === s.length) return c;
  var l = s.charCodeAt(p + 1);
  if (l < __LOW_SURROGATE || l > __LOW_SURROGATE_LAST) return c;
  return (c - __HIGH_SURROGATE) * __SURROGATE_SPAN + (l - __LOW_SURROGATE) + __SUPPLEMENTARY;
});
__define(String, "fromCodePoint", function fromCodePoint(x) {
  var out = "";
  for (var i = 0; i < arguments.length; i++) {
    var n = Number(arguments[i]);
    if (n !== n || Math.trunc(n) !== n || n < 0 || n > __CODE_POINT_LAST) throw new RangeError("Invalid code point " + String(arguments[i]));
    out += __unicode_fromCp(n);
  }
  return out;
});
__define(String.prototype, "at", function at(index) {
  var s = __unicode_this(this, "at"), k = __toInteger(index);
  if (k < 0) k = s.length + k;
  if (k < 0 || k >= s.length) return undefined;
  return s.charAt(k);
});
// V8's String::kMaxLength (64-bit): (1 << 29) - 24. A longer result is
// node's RangeError, not a limit of the model.
var __unicode_kMaxLength = (1 << 29) - 24;
function __unicode_pad(s, maxLength, fill, atStart) {
  var n = __toInteger(maxLength);
  if (n <= s.length) return s;
  var f = fill === undefined ? " " : String(fill);
  if (f === "") return s;
  if (n > __unicode_kMaxLength) throw new RangeError("Invalid string length");
  var need = n - s.length, pad = f;
  while (pad.length < need) pad = pad + pad;
  pad = pad.slice(0, need);
  return atStart ? pad + s : s + pad;
}
__define(String.prototype, "padStart", function padStart(maxLength) {
  return __unicode_pad(__unicode_this(this, "padStart"), maxLength, arguments[1], true);
});
__define(String.prototype, "padEnd", function padEnd(maxLength) {
  return __unicode_pad(__unicode_this(this, "padEnd"), maxLength, arguments[1], false);
});

__define(String.prototype, "isWellFormed", function isWellFormed() {
  var s = __unicode_this(this, "isWellFormed");
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < __HIGH_SURROGATE || c > __LOW_SURROGATE_LAST) continue;
    if (c > __HIGH_SURROGATE_LAST || i + 1 >= s.length) return false;
    var l = s.charCodeAt(i + 1);
    if (l < __LOW_SURROGATE || l > __LOW_SURROGATE_LAST) return false;
    i++;
  }
  return true;
});
__define(String.prototype, "toWellFormed", function toWellFormed() {
  var s = __unicode_this(this, "toWellFormed"), out = "", last = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < __HIGH_SURROGATE || c > __LOW_SURROGATE_LAST) continue;
    if (c <= __HIGH_SURROGATE_LAST && i + 1 < s.length) {
      var l = s.charCodeAt(i + 1);
      if (l >= __LOW_SURROGATE && l <= __LOW_SURROGATE_LAST) {
        i++;
        continue;
      }
    }
    out += s.slice(last, i) + "�";
    last = i + 1;
  }
  return last === 0 ? s : out + s.slice(last);
});

// -------------------------------------------------------- normalization --

var __unicode_normData = null;
// Tables: ccc, runs of marks of one rank: the runs' last code points (less
// the chunk's first key), then their ranks; nfd and nfkd, the
// decompositions, tables of texts; compose, keyed by a pair's first code
// point: n + 1 bounds in the units, then its pairs, each the second and the
// composite.
function __unicode_norm() {
  if (__unicode_normData === null) {
    var D = __unicode_data;
    __unicode_normData = {
      ccc: __unicode_chunked(D.ccc), nfd: __unicode_chunked(D.nfd), nfkd: __unicode_chunked(D.nfkd), comp: __unicode_chunked(D.compose),
    };
  }
  return __unicode_normData;
}
// the rank of the canonical combining class (0 for starters)
function __unicode_ccc(N, c) {
  var chunk = __unicode_chunk(N.ccc, c);
  if (chunk === null) return 0;
  var key = c - chunk.base, i = __lastAtMost(chunk.keys, key), units = chunk.units, n = chunk.n;
  return i >= 0 && key <= units[1 + n + i] ? units[1 + n + n + i] - __unicode_BIAS : 0;
}
// Hangul syllables are composed and decomposed arithmetically, by the
// constants of Unicode 3.12 (Conjoining Jamo Behavior)
var __unicode_hangul = (function () {
  var H = { SBase: 0xac00, LBase: 0x1100, VBase: 0x1161, TBase: 0x11a7, LCount: 19, VCount: 21, TCount: 28 };
  H.NCount = H.VCount * H.TCount;
  H.SCount = H.LCount * H.NCount;
  return H;
})();
// full decomposition and canonical ordering: code points and their classes
function __unicode_decompose(N, s, compat) {
  var cps = [], cls = [], n = s.length, H = __unicode_hangul;
  function put(c) {
    var k = __unicode_ccc(N, c), j = cps.length;
    cps.push(c);
    cls.push(k);
    if (k === 0) return;
    while (j > 0 && cls[j - 1] > k) {
      cps[j] = cps[j - 1];
      cls[j] = cls[j - 1];
      cps[j - 1] = c;
      cls[j - 1] = k;
      j--;
    }
  }
  for (var i = 0; i < n; i++) {
    var c = s.charCodeAt(i);
    if (c >= __HIGH_SURROGATE && c <= __HIGH_SURROGATE_LAST && i + 1 < n) {
      var l = s.charCodeAt(i + 1);
      if (l >= __LOW_SURROGATE && l <= __LOW_SURROGATE_LAST) {
        c = (c - __HIGH_SURROGATE) * __SURROGATE_SPAN + (l - __LOW_SURROGATE) + __SUPPLEMENTARY;
        i++;
      }
    }
    if (c >= H.SBase && c < H.SBase + H.SCount) {
      var si = c - H.SBase, t = si % H.TCount;
      put(H.LBase + Math.floor(si / H.NCount));
      put(H.VBase + Math.floor((si % H.NCount) / H.TCount));
      if (t !== 0) put(H.TBase + t);
      continue;
    }
    var chunk = compat ? __unicode_chunk(N.nfkd, c) : null, at = chunk === null ? -1 : __unicode_index(chunk, c);
    if (at < 0) {
      chunk = __unicode_chunk(N.nfd, c);
      at = chunk === null ? -1 : __unicode_index(chunk, c);
    }
    if (at < 0) {
      put(c);
      continue;
    }
    // each code point of the decomposition put in turn
    var units = chunk.units, end = units[2 + chunk.n + at] - __unicode_BIAS;
    for (var k = units[1 + chunk.n + at] - __unicode_BIAS; k < end; k += 2) put(units[k] * __unicode_SPAN + units[k + 1] - __unicode_CP_BIAS);
  }
  return { cps: cps, cls: cls };
}
function __unicode_composePair(N, a, b) {
  var H = __unicode_hangul;
  if (a >= H.LBase && a < H.LBase + H.LCount && b >= H.VBase && b < H.VBase + H.VCount)
    return H.SBase + ((a - H.LBase) * H.VCount + (b - H.VBase)) * H.TCount;
  if (a >= H.SBase && a < H.SBase + H.SCount && (a - H.SBase) % H.TCount === 0 && b > H.TBase && b < H.TBase + H.TCount)
    return a + (b - H.TBase);
  var chunk = __unicode_chunk(N.comp, a), at = chunk === null ? -1 : __unicode_index(chunk, a);
  if (at < 0) return -1;
  // b's two numbers as their units
  var units = chunk.units, n = chunk.n, lo = b % __unicode_SPAN, hi = (b - lo) / __unicode_SPAN + __unicode_BIAS;
  lo += __unicode_BIAS;
  for (var p = units[1 + n + at] - __unicode_BIAS, end = units[2 + n + at] - __unicode_BIAS; p < end; p += 4)
    if (units[p] === hi && units[p + 1] === lo) return units[p + 2] * __unicode_SPAN + units[p + 3] - __unicode_CP_BIAS;
  return -1;
}
function __unicode_compose(N, cps, cls) {
  var n = cps.length;
  if (n === 0) return cps;
  var out = [cps[0]], starterPos = 0, starter = cps[0], lastClass = cls[0] === 0 ? 0 : Infinity;
  for (var i = 1; i < n; i++) {
    var c = cps[i], k = cls[i];
    var comp = lastClass < k || lastClass === 0 ? __unicode_composePair(N, starter, c) : -1;
    if (comp >= 0 && (lastClass < k || lastClass === 0)) {
      out[starterPos] = comp;
      starter = comp;
    } else {
      if (k === 0) {
        starterPos = out.length;
        starter = c;
      }
      lastClass = k;
      out.push(c);
    }
  }
  return out;
}
__define(String.prototype, "normalize", function normalize() {
  var s = __unicode_this(this, "normalize"), f = arguments[0];
  var form = f === undefined ? "NFC" : String(f);
  if (form !== "NFC" && form !== "NFD" && form !== "NFKC" && form !== "NFKD")
    throw new RangeError("The normalization form should be one of NFC, NFD, NFKC, NFKD.");
  var i = 0, n = s.length;
  // U+00A0 is the first code point with a decomposition
  while (i < n && s.charCodeAt(i) < "\u00a0".charCodeAt(0)) i++;
  if (i === n) return s;
  var N = __unicode_norm();
  var d = __unicode_decompose(N, s, form === "NFKC" || form === "NFKD");
  var cps = form === "NFC" || form === "NFKC" ? __unicode_compose(N, d.cps, d.cls) : d.cps;
  var out = "";
  for (var j = 0; j < cps.length; j++) out += __unicode_fromCp(cps[j]);
  return out;
});

// -------------------------------------------------------- localeCompare --

// ASCII strings collate exactly by the root collation's weights (generated
// from node, a primary and a tertiary weight for each code): primary
// weights first (control characters other than whitespace are ignorable,
// primary 0), then tertiary (lowercase before uppercase).
// Any other string, locale or options is a host call to Intl.Collator.
// The weights are a text of two units per code, each a weight offset by
// __unicode_COLLATE_ZERO (gen-unicode-tables.mjs), read as numbers by
// __codeUnits (native); offset weights compare as the weights do.
const __unicode_COLLATE_ZERO = "0".charCodeAt(0);
var __unicode_collData = null;
// whether a string's units are all ASCII
function __unicode_isAscii(units) {
  for (var i = 0; i < units.length; i++) if (units[i] >= "\u0080".charCodeAt(0)) return false;
  return true;
}
// the order of two ASCII strings' units by the weights at level (0 the
// primary, 1 the tertiary) of their units that are not ignorable
function __unicode_collCompare(units, other, level) {
  var W = __unicode_collData, i = 0, j = 0, n = units.length, m = other.length;
  for (;;) {
    while (i < n && W[2 * units[i]] === __unicode_COLLATE_ZERO) i++;
    while (j < m && W[2 * other[j]] === __unicode_COLLATE_ZERO) j++;
    if (i === n || j === m) return i < n ? 1 : j < m ? -1 : 0;
    var x = W[2 * units[i] + level], y = W[2 * other[j] + level];
    if (x !== y) return x < y ? -1 : 1;
    i++;
    j++;
  }
}
__define(String.prototype, "localeCompare", function localeCompare(that) {
  var a = __unicode_this(this, "localeCompare"), b = String(that), loc = arguments[1], opts = arguments[2];
  if (loc !== undefined || opts !== undefined) return __host("Intl.Collator.compare", a, b, loc, opts);
  var ua = __codeUnits(a), ub = __codeUnits(b);
  if (!__unicode_isAscii(ua) || !__unicode_isAscii(ub)) return __host("Intl.Collator.compare", a, b, loc, opts);
  if (__unicode_collData === null) __unicode_collData = __codeUnits(__unicode_data.collate());
  return __unicode_collCompare(ua, ub, 0) || __unicode_collCompare(ua, ub, 1);
});
