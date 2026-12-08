// Unicode-dependent String operations, matching node 22 (V8 with ICU 78,
// Unicode 17): full case conversion (with Final_Sigma), normalization
// (NFC, NFD, NFKC, NFKD), whitespace trimming, code point access, padding,
// well-formedness, and localeCompare (exact for ASCII strings; other strings
// are a host call to Intl.Collator).
//
// The data is in prelude/lib/unicode-tables.js (global __unicode_data),
// generated from node by prelude/tools/gen-unicode-tables.mjs; load it
// BEFORE this file. Tables are decoded lazily, on first use, and a table
// keyed by code point a chunk at a time: the chunk a lookup reaches.

// ------------------------------------------------------------ decoding --

// numbers over the glyphs '#'..'~' without '\' (gen-unicode-tables.mjs): a
// digit's value is its place among them; half of them end a number, the
// other half continue it, so the base is half the glyphs
var __unicode_BASE = Math.floor(("~".charCodeAt(0) - "#".charCodeAt(0) + 1 - "\\".length) / 2);
function __unicode_nums(s) {
  var out = [], n = 0, base = __unicode_BASE;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i), d = c - "#".charCodeAt(0) - (c > "\\".charCodeAt(0) ? 1 : 0);
    if (d >= base) n = n * base + (d - base);
    else {
      out.push(n * base + d);
      n = 0;
    }
  }
  return out;
}
function __unicode_signed(z) {
  return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
}
// case runs: gap, count*2 + stride-1, delta
function __unicode_caseRuns(s) {
  var a = __unicode_nums(s), t = { start: [], end: [], stride: [], delta: [] }, prev = 0;
  for (var i = 0; i < a.length; i += 3) {
    var st = prev + a[i], k = (a[i + 1] % 2) + 1, n = (a[i + 1] - k + 1) / 2;
    t.start.push(st);
    t.end.push(st + (n - 1) * k);
    t.stride.push(k);
    t.delta.push(__unicode_signed(a[i + 2]));
    prev = st + (n - 1) * k + 1;
  }
  return t;
}
// multi-code-point results: gap, length, deltas from the code point
function __unicode_caseMulti(s) {
  var a = __unicode_nums(s), t = Object.create(null), prev = 0, i = 0;
  while (i < a.length) {
    var c = prev + a[i], n = a[i + 1], out = "";
    for (var k = 0; k < n; k++) out += __unicode_fromCp(c + __unicode_signed(a[i + 2 + k]));
    t[c] = out;
    prev = c + 1;
    i += 2 + n;
  }
  return t;
}
// ranges: gap, length -> sorted start / end (inclusive) arrays
function __unicode_ranges(s) {
  var a = __unicode_nums(s), t = { start: [], end: [] }, prev = 0;
  for (var i = 0; i < a.length; i += 2) {
    t.start.push(prev + a[i]);
    t.end.push(prev + a[i] + a[i + 1] - 1);
    prev = prev + a[i] + a[i + 1];
  }
  return t;
}
// index of the last start <= c, or -1
function __unicode_find(starts, c) {
  var lo = 0, hi = starts.length - 1, r = -1;
  while (lo <= hi) {
    var mid = Math.floor((lo + hi) / 2);
    if (starts[mid] <= c) {
      r = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return r;
}
// a table in chunks (gen-unicode-tables.mjs): the function of
// __unicode_data that gives its text, the gaps between the chunks' first
// keys and then each chunk's text, which decode reads as a whole table. The
// text is built and its first keys decoded when a lookup first reaches the
// table, and a chunk is decoded when one first reaches it.
function __unicode_chunked(data, decode) {
  return { data: data, text: null, start: null, decoded: [], decode: decode };
}
// the decoded chunk whose keys take in k, or null when k is before them all
function __unicode_chunk(T, k) {
  if (T.start === null) {
    T.text = T.data();
    var start = __unicode_nums(T.text[0]), prev = 0;
    for (var j = 0; j < start.length; j++) start[j] = prev = prev + start[j];
    T.start = start;
  }
  var i = __unicode_find(T.start, k);
  if (i < 0) return null;
  if (T.decoded[i] === undefined) T.decoded[i] = T.decode(T.text[i + 1]);
  return T.decoded[i];
}
// the value a keyed table in chunks holds for k, or undefined
function __unicode_entry(T, k) {
  var t = __unicode_chunk(T, k);
  return t === null ? undefined : t[k];
}
// whether c is in a table of ranges in chunks
function __unicode_inRanges(T, c) {
  var t = __unicode_chunk(T, c);
  if (t === null) return false;
  var i = __unicode_find(t.start, c);
  return i >= 0 && c <= t.end[i];
}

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

var __unicode_caseData = null;
function __unicode_case() {
  if (__unicode_caseData === null) {
    var D = __unicode_data;
    __unicode_caseData = {
      upper: __unicode_chunked(D.upper, __unicode_caseRuns), upperMulti: __unicode_chunked(D.upperMulti, __unicode_caseMulti),
      lower: __unicode_chunked(D.lower, __unicode_caseRuns), lowerMulti: __unicode_chunked(D.lowerMulti, __unicode_caseMulti),
      cased: __unicode_chunked(D.cased, __unicode_ranges), ignorable: __unicode_chunked(D.ignorable, __unicode_ranges),
    };
  }
  return __unicode_caseData;
}
// the mapping of one code point (c >= 128) as a string, or null if unchanged
function __unicode_mapCp(runTable, multi, c) {
  var m = __unicode_entry(multi, c);
  if (m !== undefined) return m;
  var runs = __unicode_chunk(runTable, c);
  if (runs === null) return null;
  var i = __unicode_find(runs.start, c);
  if (i >= 0 && c <= runs.end[i] && (c - runs.start[i]) % runs.stride[i] === 0) return __unicode_fromCp(c + runs.delta[i]);
  return null;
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
  if (__unicode_spaceData === null) __unicode_spaceData = __unicode_chunked(__unicode_data.space, __unicode_ranges);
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
// a pair of code points keys the composition table as one number
var __unicode_CODE_POINTS = __CODE_POINT_LAST + 1;
// canonical combining classes: runs of gap, length, rank
function __unicode_cccRuns(s) {
  var a = __unicode_nums(s), t = { start: [], end: [], rank: [] }, prev = 0;
  for (var i = 0; i < a.length; i += 3) {
    t.start.push(prev + a[i]);
    t.end.push(prev + a[i] + a[i + 1] - 1);
    t.rank.push(a[i + 2]);
    prev = prev + a[i] + a[i + 1];
  }
  return t;
}
// composition pairs, keyed by the pair: the first's gap, the second's and
// the composite's deltas
function __unicode_pairs(s) {
  var p = __unicode_nums(s), t = Object.create(null), pc = 0, pf = 0, pm = 0;
  for (var j = 0; j < p.length; j += 3) {
    pf = pf + p[j];
    pm = pm + __unicode_signed(p[j + 1]);
    pc = pc + __unicode_signed(p[j + 2]);
    t[pf * __unicode_CODE_POINTS + pm] = pc;
  }
  return t;
}
// decomposition records: gap, L, L column deltas; L = 0: count, delta
function __unicode_seqTable(s) {
  var a = __unicode_nums(s), t = Object.create(null), prev = 0, prevSeq = [], i = 0;
  while (i < a.length) {
    var c = prev + a[i], L = a[i + 1];
    if (L === 0) {
      var n = a[i + 2], d = __unicode_signed(a[i + 3]);
      for (var k = 0; k < n; k++) t[c + k] = [c + k + d];
      prev = c + n;
      prevSeq = [c + n - 1 + d];
      i += 4;
    } else {
      var seq = [];
      for (var k2 = 0; k2 < L; k2++) seq.push((k2 < prevSeq.length ? prevSeq[k2] : c) + __unicode_signed(a[i + 2 + k2]));
      t[c] = seq;
      prev = c + 1;
      prevSeq = seq;
      i += 2 + L;
    }
  }
  return t;
}
function __unicode_norm() {
  if (__unicode_normData === null) {
    var D = __unicode_data;
    __unicode_normData = {
      ccc: __unicode_chunked(D.ccc, __unicode_cccRuns), nfd: __unicode_chunked(D.nfd, __unicode_seqTable),
      nfkd: __unicode_chunked(D.nfkd, __unicode_seqTable), comp: __unicode_chunked(D.compose, __unicode_pairs),
    };
  }
  return __unicode_normData;
}
// the rank of the canonical combining class (0 for starters)
function __unicode_ccc(N, c) {
  var t = __unicode_chunk(N.ccc, c);
  if (t === null) return 0;
  var i = __unicode_find(t.start, c);
  return i >= 0 && c <= t.end[i] ? t.rank[i] : 0;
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
    var d = compat ? __unicode_entry(N.nfkd, c) : undefined;
    if (d === undefined) d = __unicode_entry(N.nfd, c);
    if (d === undefined) put(c);
    else for (var k = 0; k < d.length; k++) put(d[k]);
  }
  return { cps: cps, cls: cls };
}
function __unicode_composePair(N, a, b) {
  var H = __unicode_hangul;
  if (a >= H.LBase && a < H.LBase + H.LCount && b >= H.VBase && b < H.VBase + H.VCount)
    return H.SBase + ((a - H.LBase) * H.VCount + (b - H.VBase)) * H.TCount;
  if (a >= H.SBase && a < H.SBase + H.SCount && (a - H.SBase) % H.TCount === 0 && b > H.TBase && b < H.TBase + H.TCount)
    return a + (b - H.TBase);
  var r = __unicode_entry(N.comp, a * __unicode_CODE_POINTS + b);
  return r === undefined ? -1 : r;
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
var __unicode_collData = null;
function __unicode_collKeys(s) {
  var p = [], t = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i), primary = __unicode_collData[2 * c];
    if (primary !== 0) {
      p.push(primary);
      t.push(__unicode_collData[2 * c + 1]);
    }
  }
  return { p: p, t: t };
}
function __unicode_cmpSeq(a, b) {
  var n = Math.min(a.length, b.length);
  for (var i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}
function __unicode_isAscii(s) {
  for (var i = 0; i < s.length; i++) if (s.charCodeAt(i) >= "\u0080".charCodeAt(0)) return false;
  return true;
}
__define(String.prototype, "localeCompare", function localeCompare(that) {
  var a = __unicode_this(this, "localeCompare"), b = String(that), loc = arguments[1], opts = arguments[2];
  if (loc !== undefined || opts !== undefined || !__unicode_isAscii(a) || !__unicode_isAscii(b))
    return __host("Intl.Collator.compare", a, b, loc, opts);
  if (__unicode_collData === null) __unicode_collData = __unicode_nums(__unicode_data.collate());
  var ka = __unicode_collKeys(a), kb = __unicode_collKeys(b);
  return __unicode_cmpSeq(ka.p, kb.p) || __unicode_cmpSeq(ka.t, kb.t);
});
