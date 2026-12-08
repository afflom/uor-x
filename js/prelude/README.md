# Writing prelude libraries for the JS model

The model runs ES5 JavaScript. Every program is TypeScript's ES5 emit of the
user's source, with the prelude in front. A part of the language that can
be written in JavaScript goes in the prelude, which runs through the same
front end and lowering. Each library is one file in `prelude/lib/NAME.js`,
loaded in the order of `prelude/lib/ORDER` after `prelude/runtime.js`.

Rules for prelude code:
- The prelude is compiled with TypeScript to ES5 (target ES5, noEmitHelpers,
  no downlevelIteration). Use ES5 or ES2015 syntax that downlevels WITHOUT
  helpers: var/let/const, arrow functions, template literals, and shorthand
  properties are fine. Do NOT use classes, spread, destructuring, for-of,
  generators, async, or getters in object literals (use
  Object.defineProperty). Symbol, iterators, Map/Set and the other
  library built-ins may be used once their library has loaded (ORDER);
  internal slots are private symbols (`__symbolPrivate`), which programs
  cannot list.
- Strict mode always.
- No bare spec numbers. Name a character by its glyph, `"{".charCodeAt(0)`, or
  as Unicode writes it, `"\uD800".charCodeAt(0)`, and a spec constant as a
  top-level `const` whose value is such codes, numerals and earlier constants
  under `+`, `-` and `*`: the front end (frontend/front.mjs) writes its value
  wherever it is read, so it costs no lookup. A constant's name is declared
  nowhere else. prelude/runtime.js names UTF-16's surrogate bounds
  (`__HIGH_SURROGATE`, ... `__CODE_POINT_LAST`) for every library.
- Install methods with `__define(obj, name, fn)` (it is defined in
  prelude/runtime.js): non-enumerable, writable, configurable, as built-ins are.
  Install globals as properties of `globalThis` with
  `__define(globalThis, "JSON", ...)`, or with plain function declarations
  when they should be plain global functions.
- Prefix internal helpers with `__` and the library name, e.g.
  `__json_quote`, so libraries do not collide.
- Built-ins the model provides natively (use freely): Object, Object.keys,
  create, getPrototypeOf, setPrototypeOf, defineProperty,
  getOwnPropertyDescriptor, Object.prototype.hasOwnProperty, toString, and
  valueOf, Function.prototype.call, apply, and toString, Array,
  Array.isArray, Array.prototype push, pop, shift, unshift, reverse, join,
  toString, slice, concat, and indexOf, String, String.fromCharCode,
  String.prototype charCodeAt, charAt, indexOf, lastIndexOf, slice,
  substring, concat, toUpperCase, toLowerCase, and split (string
  separator), Number, Number.prototype.toString (radix 10) and valueOf,
  Boolean, isNaN, isFinite, Math floor, ceil, trunc, abs, sqrt, max, min,
  and pow, Error, TypeError, RangeError, ReferenceError, SyntaxError, and
  Error.prototype.toString.
  Also from prelude/runtime.js: Array.prototype forEach, map, filter, some,
  every, find, findIndex, reduce, reduceRight, includes, indexOf,
  lastIndexOf, sort, and fill; String.prototype includes, startsWith,
  endsWith, repeat, and trim; `__toInteger(x)`; `__intPow(b, e)`, b to an
  integer power, exact for powers of two and safe integers.
- Binary64 access (native; for tests in node use prelude/tests/shim.js,
  which defines the same functions):
  `__bitsHi(x)` gives the high 32 bits of x's binary64 pattern as a
  number in [0, 2^32). `__bitsLo(x)` gives the low 32 bits.
  `__fromBits(hi, lo)` gives the double with those words.
- Exact decimal conversion (native, on the model's naturals; the shim
  defines them on BigInts): `__decimalExponent(x)` gives floor(log10(x))
  for x finite and > 0; `__decimalDigits(x, s)` gives the decimal digits of
  x * 10^s rounded half up, for an integer s. `__radixDigits(n, radix)`
  gives the digits of a safe integer n >= 0 in a radix from 2 to 36
  (0-9, then a-z); `__radixString(x, radix)` gives a finite number in such
  a radix as V8's DoubleToRadixCString writes it (Number.prototype.toString).
- Natives for the prelude's hot loops (the shim defines them in JavaScript):
  `__isSpace(c)`, whether the code unit c is ECMA-262 WhiteSpace or
  LineTerminator; `__lastAtMost(a, x)`, the last index of the sorted array
  of numbers a whose element is at most x, or -1 (a binary search);
  `__codeUnits(s)`, the code units of the string s as an array of numbers;
  `__sortedOrder(keys)`, the indices of the array of strings keys in a
  stable sort by their code units; `__dateTokens(s, ...)`, V8's
  DateStringTokenizer (prelude/lib/date.js __date_tokens).
- Programs and the prelude must be deterministic. Anything that reads the
  clock, randomness, or the environment is a host call:
  `__host("name", args...)` (native; it stops the run with an effect naming
  the host operation).

Exactness: the reference is node 22 (V8). Results must be bit-identical to
node's for every input, including -0, NaN, the infinities, and subnormals.
Test by running your library in node against node's own built-in on many
inputs: edge cases plus at least 100k random inputs drawn over the whole
binary64 range and in the typical ranges. Load the library in node with
prelude/tests/load.mjs, which evaluates the shim and the prelude in ORDER
up to your file in a fresh vm context, and gives you the context's globals
(prelude/tests/restricted.mjs also removes node's built-ins the model lacks).
Keep the test script in `prelude/tests/NAME.test.mjs`, runnable with
`node prelude/tests/NAME.test.mjs`. It prints a summary and exits non-zero
on any mismatch.

Corpus: also add 5 to 10 small programs under `corpus/NAME/` in the existing
style. Each defines `function main()` that returns an array of results.
Engine-thrown error messages are compared too, so match V8's wording. Check them with `node harness/node-run.mjs corpus/NAME/*.js`. Do
not edit corpus/expected.tsv; it is regenerated centrally.
