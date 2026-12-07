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

function __json_syntaxError(p, msg) {
  var at = p.i < p.s.length ? "Unexpected token '" + p.s.charAt(p.i) + "', " : "Unexpected end of JSON input";
  throw new SyntaxError(msg || (p.i < p.s.length ? at + '"' + p.s.slice(0, 30) + '" is not valid JSON' : at));
}

function __json_skipSpace(p) {
  var s = p.s, n = s.length, i = p.i;
  while (i < n) {
    var c = s.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) i++;
    else break;
  }
  p.i = i;
}

// A parse record (only when p.records): { value, source, elements, entries }.
function __json_parseValue(p) {
  __json_skipSpace(p);
  var s = p.s, i = p.i;
  if (i >= s.length) __json_syntaxError(p);
  var c = s.charCodeAt(i), v;
  if (c === 123) return __json_parseObject(p);
  if (c === 91) return __json_parseArray(p);
  if (c === 34) v = __json_parseString(p);
  else if (c === 45 || (c >= 48 && c <= 57)) v = __json_parseNumber(p);
  else if (s.slice(i, i + 4) === "true") { p.i = i + 4; v = true; }
  else if (s.slice(i, i + 5) === "false") { p.i = i + 5; v = false; }
  else if (s.slice(i, i + 4) === "null") { p.i = i + 4; v = null; }
  else __json_syntaxError(p);
  if (p.records) p.record = { value: v, source: s.slice(i, p.i), elements: null, entries: null };
  return v;
}

function __json_parseObject(p) {
  var s = p.s, o = {}, entries = p.records ? Object.create(null) : null;
  p.i++;
  __json_skipSpace(p);
  if (p.i < s.length && s.charCodeAt(p.i) === 125) {
    p.i++;
  } else {
    for (;;) {
      __json_skipSpace(p);
      if (p.i >= s.length || s.charCodeAt(p.i) !== 34) __json_syntaxError(p);
      var k = __json_parseString(p);
      __json_skipSpace(p);
      if (p.i >= s.length || s.charCodeAt(p.i) !== 58) __json_syntaxError(p);
      p.i++;
      var v = __json_parseValue(p);
      if (k === "__proto__" || !__json_hasOwn.call(o, k) && k in o) __json_createData(o, k, v);
      else o[k] = v;
      if (entries) entries[k] = p.record;
      __json_skipSpace(p);
      if (p.i >= s.length) __json_syntaxError(p);
      var c = s.charCodeAt(p.i);
      p.i++;
      if (c === 125) break;
      if (c !== 44) { p.i--; __json_syntaxError(p); }
    }
  }
  if (p.records) p.record = { value: o, source: null, elements: null, entries: entries };
  return o;
}

function __json_parseArray(p) {
  var s = p.s, a = [], elements = p.records ? [] : null;
  p.i++;
  __json_skipSpace(p);
  if (p.i < s.length && s.charCodeAt(p.i) === 93) {
    p.i++;
  } else {
    for (;;) {
      a.push(__json_parseValue(p));
      if (elements) elements.push(p.record);
      __json_skipSpace(p);
      if (p.i >= s.length) __json_syntaxError(p);
      var c = s.charCodeAt(p.i);
      p.i++;
      if (c === 93) break;
      if (c !== 44) { p.i--; __json_syntaxError(p); }
    }
  }
  if (p.records) p.record = { value: a, source: null, elements: elements, entries: null };
  return a;
}

function __json_hexDigit(c) {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 97 && c <= 102) return c - 87;
  if (c >= 65 && c <= 70) return c - 55;
  return -1;
}

function __json_parseString(p) {
  var s = p.s, n = s.length, i = p.i + 1, start = i, out = "";
  for (;;) {
    if (i >= n) { p.i = i; __json_syntaxError(p, "Unterminated string in JSON at position " + i); }
    var c = s.charCodeAt(i);
    if (c === 34) break;
    if (c < 32) { p.i = i; __json_syntaxError(p, "Bad control character in string literal in JSON at position " + i); }
    if (c !== 92) { i++; continue; }
    out = out + s.slice(start, i);
    if (i + 1 >= n) { p.i = i + 1; __json_syntaxError(p); }
    var e = s.charCodeAt(i + 1);
    if (e === 34) out = out + '"';
    else if (e === 92) out = out + "\\";
    else if (e === 47) out = out + "/";
    else if (e === 98) out = out + "\b";
    else if (e === 102) out = out + "\f";
    else if (e === 110) out = out + "\n";
    else if (e === 114) out = out + "\r";
    else if (e === 116) out = out + "\t";
    else if (e === 117) {
      var code = 0;
      for (var j = 2; j < 6; j++) {
        var h = i + j < n ? __json_hexDigit(s.charCodeAt(i + j)) : -1;
        if (h < 0) { p.i = i + j; __json_syntaxError(p, "Bad Unicode escape in JSON at position " + i); }
        code = code * 16 + h;
      }
      out = out + String.fromCharCode(code);
      i += 4;
    } else { p.i = i + 1; __json_syntaxError(p, "Bad escaped character in JSON at position " + (i + 1)); }
    i += 2;
    start = i;
  }
  p.i = i + 1;
  return out + s.slice(start, i);
}

function __json_isDigit(c) {
  return c >= 48 && c <= 57;
}

function __json_parseNumber(p) {
  var s = p.s, n = s.length, i = p.i, start = i;
  if (s.charCodeAt(i) === 45) i++;
  if (i >= n || !__json_isDigit(s.charCodeAt(i))) { p.i = i; __json_syntaxError(p, "No number after minus sign in JSON at position " + i); }
  if (s.charCodeAt(i) === 48) i++;
  else while (i < n && __json_isDigit(s.charCodeAt(i))) i++;
  if (i < n && s.charCodeAt(i) === 46) {
    i++;
    if (i >= n || !__json_isDigit(s.charCodeAt(i))) { p.i = i; __json_syntaxError(p, "Unterminated fractional number in JSON at position " + i); }
    while (i < n && __json_isDigit(s.charCodeAt(i))) i++;
  }
  if (i < n && (s.charCodeAt(i) === 101 || s.charCodeAt(i) === 69)) {
    i++;
    if (i < n && (s.charCodeAt(i) === 43 || s.charCodeAt(i) === 45)) i++;
    if (i >= n || !__json_isDigit(s.charCodeAt(i))) { p.i = i; __json_syntaxError(p, "Exponent part is missing a number in JSON at position " + i); }
    while (i < n && __json_isDigit(s.charCodeAt(i))) i++;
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

function __json_toLength(x) {
  var n = __toInteger(x);
  if (n <= 0) return 0;
  return n > 9007199254740991 ? 9007199254740991 : n;
}

function __json_parse(text, reviver) {
  var s = String(text);
  var withReviver = typeof reviver === "function";
  var p = { s: s, i: 0, records: withReviver, record: null };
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

var __json_HEX = "0123456789abcdef";

function __json_quote(s) {
  var out = '"', n = s.length, start = 0;
  for (var i = 0; i < n; i++) {
    var c = s.charCodeAt(i), rep = null;
    if (c < 32 || c === 34 || c === 92) {
      if (c === 34) rep = '\\"';
      else if (c === 92) rep = "\\\\";
      else if (c === 8) rep = "\\b";
      else if (c === 9) rep = "\\t";
      else if (c === 10) rep = "\\n";
      else if (c === 12) rep = "\\f";
      else if (c === 13) rep = "\\r";
      else rep = "\\u00" + __json_HEX.charAt(c >> 4) + __json_HEX.charAt(c & 15);
    } else if (c >= 0xd800 && c <= 0xdfff) {
      var paired = false;
      if (c <= 0xdbff && i + 1 < n) {
        var d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) paired = true;
      }
      if (paired) {
        i++;
        continue;
      }
      rep = "\\u" + __json_HEX.charAt(c >> 12) + __json_HEX.charAt((c >> 8) & 15) + __json_HEX.charAt((c >> 4) & 15) + __json_HEX.charAt(c & 15);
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
  var value = holder[key];
  if (__json_isObject(value) || typeof value === "bigint") {
    var toJSON = value.toJSON;
    if (typeof toJSON === "function") value = toJSON.call(value, key);
  }
  if (st.replacer !== null) value = st.replacer.call(holder, key, value);
  if (__json_isObject(value) && typeof value !== "function") {
    var cls = __json_class(value);
    if (cls === "[object Number]") value = Number(value);
    else if (cls === "[object String]") value = String(value);
    else if (cls === "[object Boolean]") value = value.valueOf();
    else if (cls === "[object BigInt]") value = value.valueOf();
  }
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  var t = typeof value;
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
    var n = Math.min(10, __toInteger(space));
    for (var j = 0; j < n; j++) st.gap = st.gap + " ";
  } else if (typeof space === "string") {
    st.gap = space.length <= 10 ? space : space.slice(0, 10);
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
  if (c0 === 9 || c0 === 10 || c0 === 13 || c0 === 32 || c1 === 9 || c1 === 10 || c1 === 13 || c1 === 32)
    throw new SyntaxError("Invalid value for JSON.rawJSON");
  if (c0 === 123 || c0 === 91) throw new SyntaxError("Invalid value for JSON.rawJSON");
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
