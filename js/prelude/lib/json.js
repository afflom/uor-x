// JSON: parse (with a reviver, and the reviver's third "context" argument
// holding the source text of primitive values, as node 22 has it),
// stringify (replacer function or list, space, toJSON, cycle detection,
// well-formed output for lone surrogates), rawJSON and isRawJSON.
// Not here: JSON[Symbol.toStringTag]. rawJSON objects are frozen only when
// Object.freeze exists (prelude/lib/object.js).

var __json_hasOwn = Object.prototype.hasOwnProperty;
var __json_toStr = Object.prototype.toString;
var __json_RAW = "__json_raw";

function __json_isObject(x) {
  return (typeof x === "object" && x !== null) || typeof x === "function";
}

// CreateDataProperty: an own, enumerable, writable, configurable data
// property, never through a setter (or __proto__).
function __json_createData(o, k, v) {
  Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
}

// -------------------------------------------------------------- parse --

// V8's JsonParser::ReportUnexpectedToken: the whole source when it is short,
// else kMaxContextCharacters on each side of the token, marked "..." where cut
var __json_kMaxContextCharacters = 10;
var __json_kMinOriginalSourceLengthForContext = __json_kMaxContextCharacters * 2 + 1;

function __json_context(s, pos) {
  var n = s.length, k = __json_kMaxContextCharacters;
  if (n < __json_kMinOriginalSourceLengthForContext) return '"' + s + '"';
  if (pos < k) return '"' + s.slice(0, pos + k) + '"...';
  if (pos < n - k) return '..."' + s.slice(pos - k, pos + k) + '"...';
  return '..."' + s.slice(pos - k) + '"';
}

function __json_syntaxError(p, msg) {
  if (msg) throw new SyntaxError(msg);
  if (p.i >= p.s.length) throw new SyntaxError("Unexpected end of JSON input");
  throw new SyntaxError("Unexpected token '" + p.s.charAt(p.i) + "', " + __json_context(p.s, p.i) + " is not valid JSON");
}

// The parser reads the text's code units as numbers, p.u (__codeUnits,
// native); one past the end reads undefined.

// JSON's whitespace (ECMA-404): space, tab, line feed, carriage return
function __json_isSpace(c) {
  return c === " ".charCodeAt(0) || c === "\t".charCodeAt(0) || c === "\n".charCodeAt(0) || c === "\r".charCodeAt(0);
}

// past JSON's whitespace, each unit tested in place as __json_isSpace tests it
function __json_skipSpace(p) {
  var u = p.u, i = p.i, c = u[i];
  while (c === " ".charCodeAt(0) || c === "\t".charCodeAt(0) || c === "\n".charCodeAt(0) || c === "\r".charCodeAt(0)) c = u[++i];
  p.i = i;
}

function __json_literalAt(s, i, word) {
  return s.slice(i, i + word.length) === word;
}

// A parse record (only when p.records): { value, source, elements, entries }.
function __json_parseValue(p) {
  __json_skipSpace(p);
  var s = p.s, u = p.u, i = p.i;
  if (i >= s.length) __json_syntaxError(p);
  var c = u[i], v;
  if (c === "{".charCodeAt(0)) return __json_parseObject(p);
  if (c === "[".charCodeAt(0)) return __json_parseArray(p);
  if (c === '"'.charCodeAt(0)) v = __json_parseString(p);
  else if (c === "-".charCodeAt(0) || (c >= "0".charCodeAt(0) && c <= "9".charCodeAt(0))) v = __json_parseNumber(p);
  else if (__json_literalAt(s, i, "true")) { p.i = i + "true".length; v = true; }
  else if (__json_literalAt(s, i, "false")) { p.i = i + "false".length; v = false; }
  else if (__json_literalAt(s, i, "null")) { p.i = i + "null".length; v = null; }
  else __json_syntaxError(p);
  if (p.records) p.record = { value: v, source: s.slice(i, p.i), elements: null, entries: null };
  return v;
}

function __json_parseObject(p) {
  var s = p.s, u = p.u, o = {}, entries = p.records ? Object.create(null) : null;
  p.i++;
  __json_skipSpace(p);
  if (p.i < s.length && u[p.i] === "}".charCodeAt(0)) {
    p.i++;
  } else {
    for (;;) {
      __json_skipSpace(p);
      if (p.i >= s.length || u[p.i] !== '"'.charCodeAt(0)) __json_syntaxError(p);
      var k = __json_parseString(p);
      __json_skipSpace(p);
      if (p.i >= s.length || u[p.i] !== ":".charCodeAt(0)) __json_syntaxError(p);
      p.i++;
      var v = __json_parseValue(p);
      if (k === "__proto__" || !__json_hasOwn.call(o, k) && k in o) __json_createData(o, k, v);
      else o[k] = v;
      if (entries) entries[k] = p.record;
      __json_skipSpace(p);
      if (p.i >= s.length) __json_syntaxError(p);
      var c = u[p.i];
      p.i++;
      if (c === "}".charCodeAt(0)) break;
      if (c !== ",".charCodeAt(0)) { p.i--; __json_syntaxError(p); }
    }
  }
  if (p.records) p.record = { value: o, source: null, elements: null, entries: entries };
  return o;
}

function __json_parseArray(p) {
  var s = p.s, u = p.u, a = [], elements = p.records ? [] : null;
  p.i++;
  __json_skipSpace(p);
  if (p.i < s.length && u[p.i] === "]".charCodeAt(0)) {
    p.i++;
  } else {
    for (;;) {
      a.push(__json_parseValue(p));
      if (elements) elements.push(p.record);
      __json_skipSpace(p);
      if (p.i >= s.length) __json_syntaxError(p);
      var c = u[p.i];
      p.i++;
      if (c === "]".charCodeAt(0)) break;
      if (c !== ",".charCodeAt(0)) { p.i--; __json_syntaxError(p); }
    }
  }
  if (p.records) p.record = { value: a, source: null, elements: elements, entries: null };
  return a;
}

// a hex digit's value: its place among the digit glyphs
var __json_HEX = "0123456789abcdef";
var __json_DECIMAL = "0123456789".length;

function __json_hexDigit(c) {
  if (c >= "0".charCodeAt(0) && c <= "9".charCodeAt(0)) return c - "0".charCodeAt(0);
  if (c >= "a".charCodeAt(0) && c <= "f".charCodeAt(0)) return c - "a".charCodeAt(0) + __json_DECIMAL;
  if (c >= "A".charCodeAt(0) && c <= "F".charCodeAt(0)) return c - "A".charCodeAt(0) + __json_DECIMAL;
  return -1;
}

// ECMA-404: a \u escape is followed by four hexadecimal digits
var __json_ESCAPE_DIGITS = 4;

function __json_parseString(p) {
  var s = p.s, u = p.u, n = s.length, i = p.i + 1, start = i, out = "";
  for (;;) {
    if (i >= n) { p.i = i; __json_syntaxError(p, "Unterminated string in JSON at position " + i); }
    var c = u[i];
    if (c === '"'.charCodeAt(0)) break;
    if (c < " ".charCodeAt(0)) { p.i = i; __json_syntaxError(p, "Bad control character in string literal in JSON at position " + i); }
    if (c !== "\\".charCodeAt(0)) { i++; continue; }
    out = out + s.slice(start, i);
    if (i + 1 >= n) { p.i = i + 1; __json_syntaxError(p); }
    var e = u[i + 1];
    if (e === '"'.charCodeAt(0)) out = out + '"';
    else if (e === "\\".charCodeAt(0)) out = out + "\\";
    else if (e === "/".charCodeAt(0)) out = out + "/";
    else if (e === "b".charCodeAt(0)) out = out + "\b";
    else if (e === "f".charCodeAt(0)) out = out + "\f";
    else if (e === "n".charCodeAt(0)) out = out + "\n";
    else if (e === "r".charCodeAt(0)) out = out + "\r";
    else if (e === "t".charCodeAt(0)) out = out + "\t";
    else if (e === "u".charCodeAt(0)) {
      var code = 0, first = "\\u".length;
      for (var j = first; j < first + __json_ESCAPE_DIGITS; j++) {
        var h = i + j < n ? __json_hexDigit(u[i + j]) : -1;
        if (h < 0) { p.i = i + j; __json_syntaxError(p, "Bad Unicode escape in JSON at position " + i); }
        code = code * __json_HEX.length + h;
      }
      out = out + String.fromCharCode(code);
      i += __json_ESCAPE_DIGITS;
    } else { p.i = i + 1; __json_syntaxError(p, "Bad escaped character in JSON at position " + (i + 1)); }
    i += "\\n".length;
    start = i;
  }
  p.i = i + 1;
  return out + s.slice(start, i);
}

function __json_parseNumber(p) {
  var s = p.s, u = p.u, n = s.length, i = p.i, start = i;
  if (u[i] === "-".charCodeAt(0)) i++;
  if (i >= n || !(u[i] >= "0".charCodeAt(0) && u[i] <= "9".charCodeAt(0))) { p.i = i; __json_syntaxError(p, "No number after minus sign in JSON at position " + i); }
  if (u[i] === "0".charCodeAt(0)) i++;
  else while (i < n && (u[i] >= "0".charCodeAt(0) && u[i] <= "9".charCodeAt(0))) i++;
  if (i < n && u[i] === ".".charCodeAt(0)) {
    i++;
    if (i >= n || !(u[i] >= "0".charCodeAt(0) && u[i] <= "9".charCodeAt(0))) { p.i = i; __json_syntaxError(p, "Unterminated fractional number in JSON at position " + i); }
    while (i < n && (u[i] >= "0".charCodeAt(0) && u[i] <= "9".charCodeAt(0))) i++;
  }
  if (i < n && (u[i] === "e".charCodeAt(0) || u[i] === "E".charCodeAt(0))) {
    i++;
    if (i < n && (u[i] === "+".charCodeAt(0) || u[i] === "-".charCodeAt(0))) i++;
    if (i >= n || !(u[i] >= "0".charCodeAt(0) && u[i] <= "9".charCodeAt(0))) { p.i = i; __json_syntaxError(p, "Exponent part is missing a number in JSON at position " + i); }
    while (i < n && (u[i] >= "0".charCodeAt(0) && u[i] <= "9".charCodeAt(0))) i++;
  }
  p.i = i;
  return Number(s.slice(start, i));
}

function __json_internalize(holder, name, reviver, record) {
  var val = holder[name];
  var context = {};
  var elements = null, entries = null;
  if (record !== null && __json_sameValue(record.value, val)) {
    if (!__json_isObject(val)) __json_createData(context, "source", record.source);
    elements = record.elements;
    entries = record.entries;
  }
  if (__json_isObject(val)) {
    if (Array.isArray(val)) {
      var len = __json_toLength(val.length);
      for (var i = 0; i < len; i++) {
        var er = elements !== null && i < elements.length ? elements[i] : null;
        __json_revive(val, String(i), __json_internalize(val, String(i), reviver, er));
      }
    } else {
      var keys = Object.keys(val);
      for (var j = 0; j < keys.length; j++) {
        var k = keys[j];
        var kr = entries !== null && __json_hasOwn.call(entries, k) ? entries[k] : null;
        __json_revive(val, k, __json_internalize(val, k, reviver, kr));
      }
    }
  }
  return reviver.call(holder, name, val, context);
}

function __json_sameValue(a, b) {
  if (a === b) return a !== 0 || 1 / a === 1 / b;
  return a !== a && b !== b;
}

function __json_revive(o, k, v) {
  if (v === undefined) {
    try {
      delete o[k];
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
    }
  } else {
    try {
      __json_createData(o, k, v);
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
    }
  }
}

// ToLength: at most 2^53 - 1 (ECMA-262 7.1.20)
var __json_MAX_LENGTH = Number.MAX_SAFE_INTEGER;

function __json_toLength(x) {
  var n = __toInteger(x);
  if (n <= 0) return 0;
  return n > __json_MAX_LENGTH ? __json_MAX_LENGTH : n;
}

function __json_parse(text, reviver) {
  var s = String(text);
  var withReviver = typeof reviver === "function";
  var p = { s: s, u: __codeUnits(s), i: 0, records: withReviver, record: null };
  var v = __json_parseValue(p);
  __json_skipSpace(p);
  if (p.i < s.length) {
    __json_syntaxError(p, "Unexpected non-whitespace character after JSON at position " + p.i);
  }
  if (!withReviver) return v;
  var root = {};
  __json_createData(root, "", v);
  return __json_internalize(root, "", reviver, p.record);
}

// ---------------------------------------------------------- stringify --

// \u and the unit's hex digits, the most significant first
function __json_unicodeEscape(c) {
  var digits = "", base = __json_HEX.length;
  for (var k = 0; k < __json_ESCAPE_DIGITS; k++) {
    digits = __json_HEX.charAt(c % base) + digits;
    c = Math.floor(c / base);
  }
  return "\\u" + digits;
}

// The string's units are read as numbers (__codeUnits, native).
function __json_quote(s) {
  var out = '"', u = __codeUnits(s), n = u.length, start = 0;
  for (var i = 0; i < n; i++) {
    var c = u[i], rep = null;
    if (c < " ".charCodeAt(0) || c === '"'.charCodeAt(0) || c === "\\".charCodeAt(0)) {
      if (c === '"'.charCodeAt(0)) rep = '\\"';
      else if (c === "\\".charCodeAt(0)) rep = "\\\\";
      else if (c === "\b".charCodeAt(0)) rep = "\\b";
      else if (c === "\t".charCodeAt(0)) rep = "\\t";
      else if (c === "\n".charCodeAt(0)) rep = "\\n";
      else if (c === "\f".charCodeAt(0)) rep = "\\f";
      else if (c === "\r".charCodeAt(0)) rep = "\\r";
      else rep = __json_unicodeEscape(c);
    } else if (c >= __HIGH_SURROGATE && c <= __LOW_SURROGATE_LAST) {
      var paired = false;
      if (c <= __HIGH_SURROGATE_LAST && i + 1 < n) {
        var d = u[i + 1];
        if (d >= __LOW_SURROGATE && d <= __LOW_SURROGATE_LAST) paired = true;
      }
      if (paired) {
        i++;
        continue;
      }
      rep = __json_unicodeEscape(c);
    }
    if (rep !== null) {
      out = out + s.slice(start, i) + rep;
      start = i + 1;
    }
  }
  return out + s.slice(start) + '"';
}

function __json_class(o) {
  return __json_toStr.call(o);
}

function __json_serializeProperty(st, key, holder) {
  var value = holder[key], t = typeof value;
  if ((t === "object" && value !== null) || t === "function" || t === "bigint") {
    var toJSON = value.toJSON;
    if (typeof toJSON === "function") value = toJSON.call(value, key);
  }
  if (st.replacer !== null) value = st.replacer.call(holder, key, value);
  t = typeof value;
  if (t === "object" && value !== null) {
    var cls = __json_class(value);
    if (cls === "[object Number]") value = Number(value);
    else if (cls === "[object String]") value = String(value);
    else if (cls === "[object Boolean]") value = value.valueOf();
    else if (cls === "[object BigInt]") value = value.valueOf();
  }
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  t = typeof value;
  if (t === "string") return __json_quote(value);
  if (t === "number") return value - value === 0 ? String(value) : "null";
  if (t === "bigint") throw new TypeError("Do not know how to serialize a BigInt");
  if (t === "object") {
    if (__json_hasOwn.call(value, __json_RAW) && value[__json_RAW] === true) return value.rawJSON;
    return Array.isArray(value) ? __json_serializeArray(st, value) : __json_serializeObject(st, value);
  }
  return undefined;
}

function __json_enter(st, value) {
  for (var i = 0; i < st.stack.length; i++) {
    if (st.stack[i] === value) throw new TypeError("Converting circular structure to JSON");
  }
  st.stack.push(value);
}

function __json_serializeObject(st, value) {
  __json_enter(st, value);
  var stepback = st.indent;
  st.indent = st.indent + st.gap;
  var keys = st.propertyList !== null ? st.propertyList : Object.keys(value);
  var partial = [];
  for (var i = 0; i < keys.length; i++) {
    var p = keys[i];
    var str = __json_serializeProperty(st, p, value);
    if (str !== undefined) partial.push(__json_quote(p) + (st.gap === "" ? ":" : ": ") + str);
  }
  var out;
  if (partial.length === 0) out = "{}";
  else if (st.gap === "") out = "{" + partial.join(",") + "}";
  else out = "{\n" + st.indent + partial.join(",\n" + st.indent) + "\n" + stepback + "}";
  st.stack.pop();
  st.indent = stepback;
  return out;
}

function __json_serializeArray(st, value) {
  __json_enter(st, value);
  var stepback = st.indent;
  st.indent = st.indent + st.gap;
  var len = __json_toLength(value.length);
  var partial = [];
  for (var i = 0; i < len; i++) {
    var str = __json_serializeProperty(st, String(i), value);
    partial.push(str === undefined ? "null" : str);
  }
  var out;
  if (partial.length === 0) out = "[]";
  else if (st.gap === "") out = "[" + partial.join(",") + "]";
  else out = "[\n" + st.indent + partial.join(",\n" + st.indent) + "\n" + stepback + "]";
  st.stack.pop();
  st.indent = stepback;
  return out;
}

// JSON.stringify's indent is at most ten spaces or characters (ECMA-262 25.5.2)
var __json_MAX_GAP = 10;

function __json_stringify(value, replacer, space) {
  var st = { replacer: null, propertyList: null, stack: [], indent: "", gap: "" };
  if (typeof replacer === "function") st.replacer = replacer;
  else if (__json_isObject(replacer) && Array.isArray(replacer)) {
    var list = [];
    var len = __json_toLength(replacer.length);
    for (var i = 0; i < len; i++) {
      var v = replacer[i], item;
      if (typeof v === "string") item = v;
      else if (typeof v === "number") item = String(v);
      else if (__json_isObject(v) && (__json_class(v) === "[object String]" || __json_class(v) === "[object Number]")) item = String(v);
      else continue;
      if (list.indexOf(item) < 0) list.push(item);
    }
    st.propertyList = list;
  }
  if (__json_isObject(space)) {
    var cls = __json_class(space);
    if (cls === "[object Number]") space = Number(space);
    else if (cls === "[object String]") space = String(space);
  }
  if (typeof space === "number") {
    var n = Math.min(__json_MAX_GAP, __toInteger(space));
    for (var j = 0; j < n; j++) st.gap = st.gap + " ";
  } else if (typeof space === "string") {
    st.gap = space.length <= __json_MAX_GAP ? space : space.slice(0, __json_MAX_GAP);
  }
  var wrapper = {};
  __json_createData(wrapper, "", value);
  return __json_serializeProperty(st, "", wrapper);
}

// ------------------------------------------------------------ rawJSON --

function __json_rawJSON(text) {
  var s = String(text);
  if (s === "") throw new SyntaxError("Invalid value for JSON.rawJSON");
  var c0 = s.charCodeAt(0), c1 = s.charCodeAt(s.length - 1);
  if (__json_isSpace(c0) || __json_isSpace(c1))
    throw new SyntaxError("Invalid value for JSON.rawJSON");
  if (c0 === "{".charCodeAt(0) || c0 === "[".charCodeAt(0)) throw new SyntaxError("Invalid value for JSON.rawJSON");
  __json_parse(s);
  var o = Object.create(null);
  Object.defineProperty(o, "rawJSON", { value: s, writable: false, enumerable: true, configurable: false });
  Object.defineProperty(o, __json_RAW, { value: true, writable: false, enumerable: false, configurable: false });
  // frozen, when a library (object.js) provides Object.freeze
  if (typeof Object.freeze === "function") Object.freeze(o);
  return o;
}

function __json_isRawJSON(o) {
  return __json_isObject(o) && __json_hasOwn.call(o, __json_RAW) && o[__json_RAW] === true;
}

(function () {
  var JSONObject = {};
  __define(JSONObject, "parse", function parse(text, reviver) {
    return __json_parse(text, reviver);
  });
  __define(JSONObject, "stringify", function stringify(value, replacer, space) {
    return __json_stringify(value, replacer, space);
  });
  __define(JSONObject, "rawJSON", function rawJSON(text) {
    return __json_rawJSON(text);
  });
  __define(JSONObject, "isRawJSON", function isRawJSON(o) {
    return __json_isRawJSON(o);
  });
  __define(globalThis, "JSON", JSONObject);
})();
