// Unicode-dependent String operations, matching node 22 (V8 with ICU 78,
// Unicode 17): full case conversion (with Final_Sigma), normalization
// (NFC, NFD, NFKC, NFKD), whitespace trimming, code point access, padding,
// well-formedness, and localeCompare (exact for ASCII strings; other strings
// are a host call to Intl.Collator).
//
// The data is in prelude/lib/unicode-tables.js (global __unicode_data),
// generated from node by prelude/tests/gen-unicode-tables.mjs; load it
// BEFORE this file. Tables are decoded lazily, on first use.

// ------------------------------------------------------------ decoding --

// numbers in base 45 over '#'..'~' without '\'; digits >= 45 continue
function __unicode_nums(s) {
  var out = [], n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i), d = c - 35 - (c > 92 ? 1 : 0);
    if (d >= 45) n = n * 45 + (d - 45);
    else {
      out.push(n * 45 + d);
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
function __unicode_inRanges(t, c) {
  var i = __unicode_find(t.start, c);
  return i >= 0 && c <= t.end[i];
}

function __unicode_fromCp(c) {
  if (c < 0x10000) return String.fromCharCode(c);
  c -= 0x10000;
  return String.fromCharCode(0xd800 + Math.floor(c / 1024), 0xdc00 + (c % 1024));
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
      upper: __unicode_caseRuns(D.upper()), upperMulti: __unicode_caseMulti(D.upperMulti()),
      lower: __unicode_caseRuns(D.lower()), lowerMulti: __unicode_caseMulti(D.lowerMulti()),
      cased: __unicode_ranges(D.cased()), ignorable: __unicode_ranges(D.ignorable()),
    };
  }
  return __unicode_caseData;
}
// the mapping of one code point (c >= 128) as a string, or null if unchanged
function __unicode_mapCp(runs, multi, c) {
  var m = multi[c];
  if (m !== undefined) return m;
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
      if (c >= 0xdc00 && c <= 0xdfff && i > 0) {
        var h = s.charCodeAt(i - 1);
        if (h >= 0xd800 && h <= 0xdbff) {
          c = (h - 0xd800) * 1024 + (c - 0xdc00) + 0x10000;
          i--;
        }
      }
    } else {
      if (i >= s.length) return false;
      c = s.charCodeAt(i++);
      if (c >= 0xd800 && c <= 0xdbff && i < s.length) {
        var l = s.charCodeAt(i);
        if (l >= 0xdc00 && l <= 0xdfff) {
          c = (c - 0xd800) * 1024 + (l - 0xdc00) + 0x10000;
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
    if (c < 128) {
      if (upper ? c >= 97 && c <= 122 : c >= 65 && c <= 90) m = String.fromCharCode(upper ? c - 32 : c + 32);
      else continue;
    } else {
      if (T === null) T = __unicode_case();
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
        var l = s.charCodeAt(i + 1);
        if (l >= 0xdc00 && l <= 0xdfff) {
          c = (c - 0xd800) * 1024 + (l - 0xdc00) + 0x10000;
          w = 2;
        }
      }
      if (c === 0x3a3 && !upper)
        m = __unicode_casedContext(s, i, -1) && !__unicode_casedContext(s, i + 1, 1) ? "ς" : "σ";
      else if (c >= 0xd800 && c <= 0xdfff) m = null;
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
// arguments are a host call.
function __unicode_plainLocale(loc) {
  if (loc === undefined) return true;
  if (Array.isArray(loc)) return loc.length === 0 || (loc.length === 1 && typeof loc[0] === "string" && __unicode_plainLocale(loc[0]));
  if (typeof loc !== "string") return false;
  var parts = loc.split("-");
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (p.length < 2 || p.length > (i === 0 ? 3 : 8)) return false;
    for (var k = 0; k < p.length; k++) {
      var c = p.charCodeAt(k);
      if (!((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (i > 0 && c >= 48 && c <= 57))) return false;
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
  if (c === 32 || (c >= 9 && c <= 13)) return true;
  if (c < 128) return false;
  if (__unicode_spaceData === null) __unicode_spaceData = __unicode_ranges(__unicode_data.space());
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
  if (c < 0xd800 || c > 0xdbff || p + 1 === s.length) return c;
  var l = s.charCodeAt(p + 1);
  if (l < 0xdc00 || l > 0xdfff) return c;
  return (c - 0xd800) * 1024 + (l - 0xdc00) + 0x10000;
});
__define(String, "fromCodePoint", function fromCodePoint(x) {
  var out = "";
  for (var i = 0; i < arguments.length; i++) {
    var n = Number(arguments[i]);
    if (n !== n || Math.trunc(n) !== n || n < 0 || n > 0x10ffff) throw new RangeError("Invalid code point " + String(arguments[i]));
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
function __unicode_pad(s, maxLength, fill, atStart) {
  var n = __toInteger(maxLength);
  if (n <= s.length) return s;
  var f = fill === undefined ? " " : String(fill);
  if (f === "") return s;
  if (n > 536870888) throw new RangeError("Invalid string length");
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
    if (c < 0xd800 || c > 0xdfff) continue;
    if (c > 0xdbff || i + 1 >= s.length) return false;
    var l = s.charCodeAt(i + 1);
    if (l < 0xdc00 || l > 0xdfff) return false;
    i++;
  }
  return true;
});
__define(String.prototype, "toWellFormed", function toWellFormed() {
  var s = __unicode_this(this, "toWellFormed"), out = "", last = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0xd800 || c > 0xdfff) continue;
    if (c <= 0xdbff && i + 1 < s.length) {
      var l = s.charCodeAt(i + 1);
      if (l >= 0xdc00 && l <= 0xdfff) {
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
    var D = __unicode_data, a = __unicode_nums(D.ccc()), ccc = { start: [], end: [], rank: [] }, prev = 0;
    for (var i = 0; i < a.length; i += 3) {
      ccc.start.push(prev + a[i]);
      ccc.end.push(prev + a[i] + a[i + 1] - 1);
      ccc.rank.push(a[i + 2]);
      prev = prev + a[i] + a[i + 1];
    }
    var p = __unicode_nums(D.compose()), comp = Object.create(null), pc = 0, pf = 0, pm = 0;
    for (var j = 0; j < p.length; j += 3) {
      var c = pc + p[j];
      pf = pf + __unicode_signed(p[j + 1]);
      pm = pm + __unicode_signed(p[j + 2]);
      comp[pf * 0x110000 + pm] = c;
      pc = c + 1;
    }
    __unicode_normData = { ccc: ccc, nfd: __unicode_seqTable(D.nfd()), nfkd: __unicode_seqTable(D.nfkd()), comp: comp };
  }
  return __unicode_normData;
}
// the rank of the canonical combining class (0 for starters)
function __unicode_ccc(N, c) {
  if (c < 0x300) return 0;
  var i = __unicode_find(N.ccc.start, c);
  return i >= 0 && c <= N.ccc.end[i] ? N.ccc.rank[i] : 0;
}
// full decomposition and canonical ordering: code points and their classes
function __unicode_decompose(N, s, compat) {
  var cps = [], cls = [], n = s.length;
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
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
      var l = s.charCodeAt(i + 1);
      if (l >= 0xdc00 && l <= 0xdfff) {
        c = (c - 0xd800) * 1024 + (l - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (c >= 0xac00 && c <= 0xd7a3) {
      var si = c - 0xac00, t = si % 28;
      put(0x1100 + Math.floor(si / 588));
      put(0x1161 + Math.floor((si % 588) / 28));
      if (t !== 0) put(0x11a7 + t);
      continue;
    }
    var d = compat ? N.nfkd[c] : undefined;
    if (d === undefined) d = N.nfd[c];
    if (d === undefined) put(c);
    else for (var k = 0; k < d.length; k++) put(d[k]);
  }
  return { cps: cps, cls: cls };
}
function __unicode_composePair(N, a, b) {
  if (a >= 0x1100 && a <= 0x1112 && b >= 0x1161 && b <= 0x1175) return 0xac00 + ((a - 0x1100) * 21 + (b - 0x1161)) * 28;
  if (a >= 0xac00 && a <= 0xd7a3 && (a - 0xac00) % 28 === 0 && b >= 0x11a8 && b <= 0x11c2) return a + (b - 0x11a7);
  var r = N.comp[a * 0x110000 + b];
  return r === undefined ? -1 : r;
}
function __unicode_compose(N, cps, cls) {
  var n = cps.length;
  if (n === 0) return cps;
  var out = [cps[0]], starterPos = 0, starter = cps[0], lastClass = cls[0] === 0 ? 0 : 1000;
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
  while (i < n && s.charCodeAt(i) < 0xa0) i++;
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
// from node): primary weights first (control characters other than
// whitespace are ignorable), then tertiary (lowercase before uppercase).
// Any other string, locale or options is a host call to Intl.Collator.
var __unicode_collData = null;
function __unicode_collKeys(s) {
  var p = [], t = [];
  for (var i = 0; i < s.length; i++) {
    var w = __unicode_collData[s.charCodeAt(i)];
    if (w >= 4) {
      p.push(Math.floor(w / 4));
      t.push(w % 4);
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
  for (var i = 0; i < s.length; i++) if (s.charCodeAt(i) >= 128) return false;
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
