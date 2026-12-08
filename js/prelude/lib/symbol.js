// Symbol: a primitive kind of the runtime (typeof "symbol"; as a property key
// it is a code no string has). The runtime provides __symbolNew,
// __symbolDescription, __ownSymbols and __setSymbolPrototype; the rest is
// here. This library loads first: the runtime knows the well-known symbols
// by their order of creation (iterator, asyncIterator, hasInstance,
// toPrimitive, toStringTag). ES5 only.

var Symbol = function Symbol(description) {
  if (this instanceof Symbol) throw new TypeError("Symbol is not a constructor");
  return __symbolNew(description === undefined ? undefined : String(description));
};
(function () {
  var wellKnown = ["iterator", "asyncIterator", "hasInstance", "toPrimitive", "toStringTag",
    "isConcatSpreadable", "match", "matchAll", "replace", "search", "species", "split", "unscopables"];
  for (var i = 0; i < wellKnown.length; i++)
    Object.defineProperty(Symbol, wellKnown[i], { value: __symbolNew("Symbol." + wellKnown[i]), writable: false, enumerable: false, configurable: false });
  // symbol 13: the builtin tag of an object (Object.prototype.toString), private
  __builtinTag = __symbolPrivate("builtinTag");
  Object.defineProperty(Symbol, "length", { value: 0, writable: false, enumerable: false, configurable: true });
  var proto = Symbol.prototype;
  __setSymbolPrototype(proto);
  function thisSymbol(v, method) {
    if (typeof v === "symbol") return v;
    throw new TypeError(method + " requires that 'this' be a Symbol");
  }
  __define(proto, "toString", function toString() {
    return String(thisSymbol(this, "Symbol.prototype.toString"));
  });
  __define(proto, "valueOf", function valueOf() {
    return thisSymbol(this, "Symbol.prototype.valueOf");
  });
  Object.defineProperty(proto, "description", {
    get: function () { return __symbolDescription(thisSymbol(this, "Symbol.prototype.description")); },
    enumerable: false, configurable: true,
  });
  Object.defineProperty(proto, Symbol.toPrimitive, {
    value: function (hint) { return thisSymbol(this, "Symbol.prototype [ @@toPrimitive ]"); },
    writable: false, enumerable: false, configurable: true,
  });
  Object.defineProperty(proto, Symbol.toStringTag, { value: "Symbol", writable: false, enumerable: false, configurable: true });

  // the global registry
  var registry = {}, registryKeys = [];
  __define(Symbol, "for", function (key) {
    key = String(key);
    if (Object.prototype.hasOwnProperty.call(registry, key)) return registry[key];
    var s = __symbolNew(key);
    registry[key] = s;
    registryKeys.push(s);
    return s;
  });
  __define(Symbol, "keyFor", function keyFor(sym) {
    if (typeof sym !== "symbol") throw new TypeError(String(sym) + " is not a symbol");
    for (var i = 0; i < registryKeys.length; i++) if (registryKeys[i] === sym) return __symbolDescription(sym);
    return undefined;
  });
  __define(Object, "getOwnPropertySymbols", function getOwnPropertySymbols(o) {
    if (o === null || o === undefined) throw new TypeError("Cannot convert undefined or null to object");
    return __ownSymbols(o);
  });

  // iterators: %IteratorPrototype%, arrays, strings and arguments
  var STATE = __symbolPrivate("state");
  var IteratorPrototype = {};
  __define(IteratorPrototype, Symbol.iterator, function () { return this; });
  var ArrayIteratorPrototype = Object.create(IteratorPrototype);
  Object.defineProperty(ArrayIteratorPrototype, Symbol.toStringTag, { value: "Array Iterator", writable: false, enumerable: false, configurable: true });
  __define(ArrayIteratorPrototype, "next", function next() {
    var s = this[STATE];
    if (s.done || s.index >= s.target.length) {
      s.done = true;
      return { value: undefined, done: true };
    }
    var i = s.index++;
    return { value: s.kind === "key" ? i : s.kind === "value" ? s.target[i] : [i, s.target[i]], done: false };
  });
  function arrayIterator(target, kind) {
    var it = Object.create(ArrayIteratorPrototype);
    Object.defineProperty(it, STATE, { value: { target: target, index: 0, kind: kind, done: false } });
    return it;
  }
  __define(Array.prototype, "keys", function keys() { return arrayIterator(Object(this), "key"); });
  __define(Array.prototype, "values", function values() { return arrayIterator(Object(this), "value"); });
  __define(Array.prototype, "entries", function entries() { return arrayIterator(Object(this), "key+value"); });
  __define(Array.prototype, Symbol.iterator, Array.prototype.values);

  var StringIteratorPrototype = Object.create(IteratorPrototype);
  Object.defineProperty(StringIteratorPrototype, Symbol.toStringTag, { value: "String Iterator", writable: false, enumerable: false, configurable: true });
  __define(StringIteratorPrototype, "next", function next() {
    var s = this[STATE], str = s.target, i = s.index;
    if (i >= str.length) return { value: undefined, done: true };
    var c = str.charCodeAt(i), n = 1;
    if (c >= __HIGH_SURROGATE && c <= __HIGH_SURROGATE_LAST && i + 1 < str.length) {
      var d = str.charCodeAt(i + 1);
      if (d >= __LOW_SURROGATE && d <= __LOW_SURROGATE_LAST) n = 2;
    }
    s.index = i + n;
    return { value: str.slice(i, i + n), done: false };
  });
  __define(String.prototype, Symbol.iterator, function () {
    if (this === null || this === undefined) throw new TypeError("String.prototype[Symbol.iterator] called on null or undefined");
    var it = Object.create(StringIteratorPrototype);
    Object.defineProperty(it, STATE, { value: { target: String(this), index: 0 } });
    return it;
  });
  __iteratorPrototype = IteratorPrototype;
})();
var __iteratorPrototype, __builtinTag;
// mark an object with the tag Object.prototype.toString gives it ("Date")
function __setBuiltinTag(o, tag) {
  Object.defineProperty(o, __builtinTag, { value: tag, writable: false, enumerable: false, configurable: false });
}
