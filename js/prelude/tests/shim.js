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
