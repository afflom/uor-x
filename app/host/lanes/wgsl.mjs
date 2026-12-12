// The WGSL printer: a lane rule's statements as WebGPU compute kernels, printed from the rule's structure.
//
// Every number in the text comes from the rule (its types, constants and ops), from the word size of WGSL's u32 or
// from the workgroup size the host read from its device. Nothing is parsed: each expression node becomes one `let`, in
// a kernel of its own with the leaves it reads (printExpressionKernels), and each op a function printed for its type,
// once per module.
//
// Representation. A column is a storage buffer of u32 words; an element of b bits takes ceil(b/32) words (its limbs,
// least significant first), with every bit above b zero: the canonical bytes of rule.mjs, regrouped into words. In a
// kernel a value is `array<u32, W>` for its W words, whatever its type. Integers of any bit count are limb arithmetic
// (carry chains, schoolbook products, bitwise long division) cut back to their bits; a signed integer's bits are read
// as two's complement only where Ops.lex.tex says signedness counts. A word narrower than the type an op reads it as
// is zero-extended, as the rule language's registers hold words, not types. Floats are soft-float over the same limbs: WGSL's
// own f32 may flush subnormals and its division and square root are not correctly rounded, so every float format
// (binary32, binary64 or any exponent and fraction) is integer code that rounds to nearest-even, keeps subnormals and
// gives the canonical NaN: the semantics of lanes/src/Ops.lex.tex and core/src/Float.lex.tex, which are the authority.
//
// Kernels. The host binds `params` (read), the columns an expression reads (read) and one output (read_write), in that
// order, as `@group(0) @binding(i) var<storage, ...>`, sets `override invocations` to the invocations it dispatched and
// puts the strip's first element index and element count in params. The shape is prism-code's WebGPU bridge (src/webgpu.mjs), so its
// rules admit every plan printed here.
import { BITS_PER_BYTE, BOOLEAN, CONVERSIONS, OP1, OP2, elementBits, expressionNodes, typeKey, typeOf } from "./rule.mjs";

/** The bits of a WGSL u32, the unit of every buffer and limb. */
export const WORD_BITS = 32;
// A word is two half words (a 32x32 product is four 16x16 ones); a square root digit takes two radicand bits, so a
// root's exponent is half the radicand's; a product or sum of two operands; a format needs two exponent bits at least
// (zeros and subnormals, normals, and the all-ones exponent of infinities and NaNs); rounding up can carry one bit.
const HALVES = 2;
const ROOT_STEP = 2;
const OPERANDS = 2;
const MIN_EXPONENT_BITS = 2;
const ROUND_CARRY = 1;
// The elements an array constructor may take (the WGSL spec's Limits).
const ARRAY_ELEMENTS = 2047;
// The case selectors a WGSL switch may hold, its default among them (the WGSL spec's Limits).
const SWITCH_SELECTORS = 1023;
/** The u32 words an element of `type` takes in a buffer and in a kernel. */
export const wordsOf = (type) => Math.ceil(elementBits(type) / WORD_BITS);
const wordsForBits = (bits) => Math.max(1, Math.ceil(bits / WORD_BITS));

// Soft-float working precision. Addition aligns the smaller operand with three extra bits below the significand (a
// guard bit, a round bit, and the sticky bit that the alignment shift ORs in): after a one-bit cancellation the round
// bit still sits above the sticky bit, so rounding the jammed sum is rounding the exact one. Division and square root
// keep the significand, a round bit and a sticky bit: two bits past the significand.
const ALIGN_BITS = 3;
const ROUND_BITS = 2;
// Past the largest i32, a format's exponent arithmetic goes to u32 limbs.
const I32_LIMIT = 2 ** (WORD_BITS - 1);

const u = (n) => `${n}u`;
const i = (n) => `${n}i`;
const arr = (w) => `array<u32, ${w}>`;
// A value as w words: an array constructor, or past the elements one may take, a function of the module setting each
// nonzero word, printed once for each value.
const words = (m, value, w) => {
  const out = [];
  const wordMask = (1n << BigInt(WORD_BITS)) - 1n;
  for (let k = 0, v = BigInt(value); k < w; k++, v >>= BigInt(WORD_BITS)) out.push(v & wordMask);
  if (w <= ARRAY_ELEMENTS) return `${arr(w)}(${out.map(u).join(", ")})`;
  const key = `${w}:${out.join(",")}`;
  if (!m.literals.has(key)) m.literals.set(key, `literal${m.literals.size}_w${w}`);
  const f = m.literals.get(key);
  return `${m.fn(f, () => `fn ${f}() -> ${arr(w)} { var r: ${arr(w)}; ${out.map((word, k) => (word ? `r[${u(k)}] = ${u(word)};` : "")).join("")} return r; }`)}()`;
};
const name = (type) => typeKey(type).split(".").join("_");
const range = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, n) => from + n);
// A loop of `module`'s over k from `from` up to `to` (or down from `to` - 1): `body` is given the index as WGSL text.
// It is printed unrolled, each index a literal, when that text is within the module's budget (a WGSL compiler unrolls
// the loops of the functions it inlines, at a cost that grows faster than the text), and as a loop past it.
const unrolledOr = (m, unrolled, looped) => (unrolled.length <= m.budget ? unrolled : looped);
const each = (m, from, to, body) => unrolledOr(m, range(from, to).map((k) => body(u(k))).join(" "), `for (var k = ${u(from)}; k < ${u(to)}; k++) { ${body("k")} }`);
const eachDown = (m, from, to, body) =>
  unrolledOr(
    m,
    range(from, to)
      .reverse()
      .map((k) => body(u(k)))
      .join(" "),
    `for (var k = ${u(to)}; k > ${u(from)}; k--) { ${body("(k - 1u)")} }`,
  );

/** A module under construction: functions by name, each printed once, in the order first asked for. */
class Module {
  // `budget`: the printed size past which a limb loop stays a loop (each).
  constructor(budget = Infinity) {
    this.budget = budget;
    this.parts = new Map();
    // Constants printed as functions (words), by value.
    this.literals = new Map();
    // The functions each function asks for, and its inlined size.
    this.calls = new Map();
    this.sizes = new Map();
    this.used = null;
  }
  fn(key, build) {
    this.used?.add(key);
    if (!this.parts.has(key)) {
      this.parts.set(key, "");
      this.calls.set(key, this.watch(() => this.parts.set(key, build())));
    }
    return key;
  }
  // The functions `print` asks for itself (not those they ask for).
  watch(print) {
    const outer = this.used;
    this.used = new Set();
    print();
    const used = this.used;
    this.used = outer;
    return used;
  }
  // The characters a call of `key` stands for once a compiler inlines it: its text and, once each, what it calls.
  inlined(key) {
    if (!this.sizes.has(key)) {
      this.sizes.set(key, 0);
      this.sizes.set(key, [...this.calls.get(key)].reduce((size, called) => size + this.inlined(called), this.parts.get(key).length));
    }
    return this.sizes.get(key);
  }
  text() {
    return [...this.parts.values()].join("\n");
  }
}

const PRELUDE = `const WORD_BITS: u32 = ${u(WORD_BITS)};
const HALF_BITS: u32 = WORD_BITS / ${u(HALVES)};
const ALL_ONES: u32 = ~0u;
const HALF_MASK: u32 = ALL_ONES >> HALF_BITS;
const BYTE_BITS: u32 = ${u(BITS_PER_BYTE)};
const WORD_BYTES: u32 = WORD_BITS / BYTE_BITS;
const BYTE_MASK: u32 = ALL_ONES >> (WORD_BITS - BYTE_BITS);
`;

// ---- Limbs: unsigned arithmetic on array<u32, w>, modulo 2^(32w). ----

const limb = (m, w) => {
  const A = arr(w);
  const L = {
    zero: () => `${A}()`,
    unit: () => m.fn(`unit_w${w}`, () => `fn unit_w${w}() -> ${A} { var r: ${A}; r[0] = 1u; return r; }`),
    mul32: () =>
      m.fn(
        "mul32",
        () => `fn mul32(a: u32, b: u32) -> vec2<u32> {
  let al = a & HALF_MASK; let ah = a >> HALF_BITS; let bl = b & HALF_MASK; let bh = b >> HALF_BITS;
  let ll = al * bl; let lh = al * bh; let hl = ah * bl; let hh = ah * bh;
  let mid = (ll >> HALF_BITS) + (lh & HALF_MASK) + (hl & HALF_MASK);
  return vec2<u32>((ll & HALF_MASK) | (mid << HALF_BITS), hh + (lh >> HALF_BITS) + (hl >> HALF_BITS) + (mid >> HALF_BITS));
}`,
      ),
    add: () =>
      m.fn(
        `add_w${w}`,
        () => `fn add_w${w}(a: ${A}, b: ${A}) -> ${A} {
  var r: ${A}; var c = 0u;
  ${each(m, 0, w, (K) => `{ let s = a[${K}] + b[${K}]; let t = s + c; c = select(0u, 1u, s < a[${K}]) | select(0u, 1u, t < s); r[${K}] = t; }`)}
  return r;
}`,
      ),
    sub: () =>
      m.fn(
        `sub_w${w}`,
        () => `fn sub_w${w}(a: ${A}, b: ${A}) -> ${A} {
  var r: ${A}; var c = 0u;
  ${each(m, 0, w, (K) => `{ let s = a[${K}] - b[${K}]; r[${K}] = s - c; c = select(0u, 1u, a[${K}] < b[${K}]) | select(0u, 1u, s < c); }`)}
  return r;
}`,
      ),
    mul: () =>
      m.fn(`mul_w${w}`, () => {
        L.mul32();
        // Word j of a times word k of b, added at word at with the carry.
        const product = (j, k, at) => `{ let p = mul32(a[${j}], b[${k}]); let s = r[${at}] + p.x; let t = s + c; c = p.y + select(0u, 1u, s < p.x) + select(0u, 1u, t < s); r[${at}] = t; }`;
        return `fn mul_w${w}(a: ${A}, b: ${A}) -> ${A} {
  var r: ${A}; var c = 0u;
  ${unrolledOr(
    m,
    range(0, w)
      .map((j) => `c = 0u; ${range(0, w - j).map((k) => product(u(j), u(k), u(j + k))).join(" ")}`)
      .join(" "),
    `for (var j = 0u; j < ${u(w)}; j++) { c = 0u; for (var k = 0u; j + k < ${u(w)}; k++) { ${product("j", "k", "(j + k)")} } }`,
  )}
  return r;
}`;
      }),
    bitwise: (op, sym) => m.fn(`${op}_w${w}`, () => `fn ${op}_w${w}(a: ${A}, b: ${A}) -> ${A} { var r: ${A}; ${each(m, 0, w, (K) => `r[${K}] = a[${K}] ${sym} b[${K}];`)} return r; }`),
    and: () => L.bitwise("and", "&"),
    or: () => L.bitwise("or", "|"),
    xor: () => L.bitwise("xor", "^"),
    not: () => m.fn(`not_w${w}`, () => `fn not_w${w}(a: ${A}) -> ${A} { var r: ${A}; ${each(m, 0, w, (K) => `r[${K}] = ~a[${K}];`)} return r; }`),
    lt: () =>
      m.fn(
        `lt_w${w}`,
        () => `fn lt_w${w}(a: ${A}, b: ${A}) -> bool {
  ${eachDown(m, 0, w, (K) => `if (a[${K}] != b[${K}]) { return a[${K}] < b[${K}]; }`)}
  return false;
}`,
      ),
    eq: () => m.fn(`eq_w${w}`, () => `fn eq_w${w}(a: ${A}, b: ${A}) -> bool { ${each(m, 0, w, (K) => `if (a[${K}] != b[${K}]) { return false; }`)} return true; }`),
    isZero: () => m.fn(`iszero_w${w}`, () => `fn iszero_w${w}(a: ${A}) -> bool { ${each(m, 0, w, (K) => `if (a[${K}] != 0u) { return false; }`)} return true; }`),
    // Shifts by any amount: past the last limb gives zero.
    shl: () =>
      m.fn(
        `shl_w${w}`,
        () => `fn shl_w${w}(a: ${A}, n: u32) -> ${A} {
  var r: ${A}; let q = n / WORD_BITS; let s = n % WORD_BITS;
  ${each(m, 0, w, (K) => `if (${K} >= q) { var v = a[${K} - q] << s; if (s != 0u && ${K} > q) { v = v | (a[${K} - q - 1u] >> (WORD_BITS - s)); } r[${K}] = v; }`)}
  return r;
}`,
      ),
    shr: () =>
      m.fn(
        `shr_w${w}`,
        () => `fn shr_w${w}(a: ${A}, n: u32) -> ${A} {
  var r: ${A}; let q = n / WORD_BITS; let s = n % WORD_BITS;
  ${each(m, 0, w, (K) => `if (q < ${u(w)} - ${K}) { var v = a[${K} + q] >> s; if (s != 0u && q + 1u < ${u(w)} - ${K}) { v = v | (a[${K} + q + 1u] << (WORD_BITS - s)); } r[${K}] = v; }`)}
  return r;
}`,
      ),
    bit: () => m.fn(`bit_w${w}`, () => `fn bit_w${w}(a: ${A}, n: u32) -> u32 { let q = n / WORD_BITS; if (q >= ${u(w)}) { return 0u; } return (a[q] >> (n % WORD_BITS)) & 1u; }`),
    setBit: () => m.fn(`setbit_w${w}`, () => `fn setbit_w${w}(a: ${A}, n: u32) -> ${A} { var r = a; let q = n / WORD_BITS; if (q < ${u(w)}) { r[q] = r[q] | (1u << (n % WORD_BITS)); } return r; }`),
    // Any bit below position n.
    sticky: () =>
      m.fn(
        `sticky_w${w}`,
        () => `fn sticky_w${w}(a: ${A}, n: u32) -> bool {
  ${each(m, 0, w, (K) => `if (${K} * WORD_BITS < n) { var v = a[${K}]; if (n - ${K} * WORD_BITS < WORD_BITS) { v = v & ((1u << (n - ${K} * WORD_BITS)) - 1u); } if (v != 0u) { return true; } }`)}
  return false;
}`,
      ),
    // The bits below position n, set.
    lowMask: () =>
      m.fn(
        `lowmask_w${w}`,
        () => `fn lowmask_w${w}(n: u32) -> ${A} {
  var r: ${A};
  ${each(m, 0, w, (K) => `if (n >= (${K} + 1u) * WORD_BITS) { r[${K}] = ALL_ONES; } else if (n > ${K} * WORD_BITS) { r[${K}] = (1u << (n - ${K} * WORD_BITS)) - 1u; }`)}
  return r;
}`,
      ),
    // Or a value of up to one word in at bit position n.
    orBits: () =>
      m.fn(
        `orbits_w${w}`,
        () => `fn orbits_w${w}(a: ${A}, n: u32, v: u32) -> ${A} {
  var r = a; let q = n / WORD_BITS; let s = n % WORD_BITS;
  if (q < ${u(w)}) { r[q] = r[q] | (v << s); }
  if (s != 0u && q + 1u < ${u(w)}) { r[q + 1u] = r[q + 1u] | (v >> (WORD_BITS - s)); }
  return r;
}`,
      ),
    // The index of the highest set bit, or -1 for zero.
    msb: () =>
      m.fn(
        `msb_w${w}`,
        () => `fn msb_w${w}(a: ${A}) -> i32 {
  ${eachDown(m, 0, w, (K) => `if (a[${K}] != 0u) { return i32(${K} * WORD_BITS + firstLeadingBit(a[${K}])); }`)}
  return -1i;
}`,
      ),
    lsb: () =>
      m.fn(
        `lsb_w${w}`,
        () => `fn lsb_w${w}(a: ${A}) -> i32 {
  ${each(m, 0, w, (K) => `if (a[${K}] != 0u) { return i32(${K} * WORD_BITS + countTrailingZeros(a[${K}])); }`)}
  return -1i;
}`,
      ),
    popcount: () => m.fn(`popcount_w${w}`, () => `fn popcount_w${w}(a: ${A}) -> u32 { var c = 0u; ${each(m, 0, w, (K) => `c = c + countOneBits(a[${K}]);`)} return c; }`),
    // Shift right, ORing every bit shifted out into the lowest bit.
    shrJam: () =>
      m.fn(`shrjam_w${w}`, () => {
        L.shr(), L.sticky();
        return `fn shrjam_w${w}(a: ${A}, n: u32) -> ${A} { var r = shr_w${w}(a, n); if (sticky_w${w}(a, n)) { r[0] = r[0] | 1u; } return r; }`;
      }),
    // Restoring division, one dividend bit at a time; a remainder that shifts out of the top is still above b.
    divmod: () =>
      m.fn(`divmod_w${w}`, () => {
        L.msb(), L.shl(), L.bit(), L.lt(), L.sub(), L.setBit();
        return `struct DivMod_w${w} { q: ${A}, r: ${A} }
fn divmod_w${w}(a: ${A}, b: ${A}) -> DivMod_w${w} {
  var q: ${A}; var r: ${A};
  for (var n = msb_w${w}(a); n >= 0i; n--) {
    let over = r[${u(w - 1)}] >> (WORD_BITS - 1u);
    r = shl_w${w}(r, 1u); r[0] = r[0] | bit_w${w}(a, u32(n));
    if (over == 1u || !lt_w${w}(r, b)) { r = sub_w${w}(r, b); q = setbit_w${w}(q, u32(n)); }
  }
  return DivMod_w${w}(q, r);
}`;
      }),
    // Digit-by-digit integer square root and its remainder.
    isqrt: () =>
      m.fn(`isqrt_w${w}`, () => {
        L.msb(), L.shl(), L.shr(), L.add(), L.sub(), L.lt(), L.unit();
        return `struct Sqrt_w${w} { s: ${A}, r: ${A} }
fn isqrt_w${w}(a: ${A}) -> Sqrt_w${w} {
  var rem = a; var res: ${A};
  let top = msb_w${w}(a);
  if (top < 0i) { return Sqrt_w${w}(res, rem); }
  var at = u32(top) & ~1u;
  var one = shl_w${w}(unit_w${w}(), at);
  loop {
    let t = add_w${w}(res, one);
    if (!lt_w${w}(rem, t)) { rem = sub_w${w}(rem, t); res = add_w${w}(shr_w${w}(res, 1u), one); } else { res = shr_w${w}(res, 1u); }
    if (at < ${u(ROOT_STEP)}) { break; }
    at = at - ${u(ROOT_STEP)}; one = shr_w${w}(one, ${u(ROOT_STEP)});
  }
  return Sqrt_w${w}(res, rem);
}`;
      }),
    // The value modulo a nonzero one-word m, one bit at a time from the top.
    modSmall: () =>
      m.fn(
        `modsmall_w${w}`,
        () => `fn modsmall_w${w}(a: ${A}, m: u32) -> u32 {
  var r = 0u;
  for (var n = ${u(w * WORD_BITS)}; n > 0u; n--) { r = (r << 1u) | ((a[(n - 1u) / WORD_BITS] >> ((n - 1u) % WORD_BITS)) & 1u); if (r >= m) { r = r - m; } }
  return r;
}`,
      ),
    sel: () => m.fn(`sel_w${w}`, () => `fn sel_w${w}(c: bool, a: ${A}, b: ${A}) -> ${A} { if (c) { return a; } return b; }`),
  };
  return L;
};
const resize = (m, from, to) =>
  m.fn(`resize_w${from}_w${to}`, () => `fn resize_w${from}_w${to}(a: ${arr(from)}) -> ${arr(to)} { var r: ${arr(to)}; ${each(m, 0, Math.min(from, to), (K) => `r[${K}] = a[${K}];`)} return r; }`);
// A truth as a boolean word.
const truthOf = (cond) => `${arr(1)}(select(0u, 1u, ${cond}))`;

// ---- Integers of any bit count (a boolean is a 1-bit unsigned integer; a float's bits, read as an integer, are an
// unsigned one of its width). ----

const UNSIGNED = (bits) => ({ integer: { bits, signed: false } });
/** The integer type an op on `type` reads its bits as, for the ops that read bits as an integer. */
const asInteger = (type) => (type.integer ? type : UNSIGNED(elementBits(type)));

function intType(m, type) {
  const bits = type.integer.bits;
  const signed = type.integer.signed;
  if (!(Number.isInteger(bits) && bits >= 1 && bits < I32_LIMIT)) throw new RangeError(`an integer of ${bits} bits`);
  const w = wordsForBits(bits);
  const A = arr(w);
  const L = limb(m, w);
  const k = name(type);
  const topBits = bits - (w - 1) * WORD_BITS;
  const T = {
    w,
    bits,
    signed,
    canon: () =>
      m.fn(`canon_${k}`, () => `fn canon_${k}(a: ${A}) -> ${A} { var r = a; ${topBits < WORD_BITS ? `r[${u(w - 1)}] = r[${u(w - 1)}] & (ALL_ONES >> ${u(WORD_BITS - topBits)});` : ""} return r; }`),
    isNeg: () => m.fn(`isneg_${k}`, () => (L.bit(), `fn isneg_${k}(a: ${A}) -> bool { return bit_w${w}(a, ${u(bits - 1)}) == 1u; }`)),
    neg: () => m.fn(`ineg_${k}`, () => (T.canon(), L.sub(), `fn ineg_${k}(a: ${A}) -> ${A} { return canon_${k}(sub_w${w}(${L.zero()}, a)); }`)),
    // The order of the bits: unsigned, or two's complement by flipping the sign bit.
    lt: () =>
      m.fn(`ord_${k}`, () => {
        L.lt();
        if (!signed) return `fn ord_${k}(a: ${A}, b: ${A}) -> bool { return lt_w${w}(a, b); }`;
        L.orBits(), L.xor();
        return `fn ord_${k}(a: ${A}, b: ${A}) -> bool { let s = orbits_w${w}(${L.zero()}, ${u(bits - 1)}, 1u); return lt_w${w}(xor_w${w}(a, s), xor_w${w}(b, s)); }`;
      }),
    // The amount of a shift: b's bits read unsigned, modulo the bit count (Ops::amountOf).
    amount: () => m.fn(`amount_${k}`, () => (w === 1 ? `fn amount_${k}(b: ${A}) -> u32 { return b[0] % ${u(bits)}; }` : (L.modSmall(), `fn amount_${k}(b: ${A}) -> u32 { return modsmall_w${w}(b, ${u(bits)}); }`))),
    // The magnitude of a two's complement value, as its unsigned bits (MIN gives 2^(bits-1)).
    mag: () => m.fn(`mag_${k}`, () => (T.isNeg(), T.neg(), `fn mag_${k}(a: ${A}) -> ${A} { if (isneg_${k}(a)) { return ineg_${k}(a); } return a; }`)),
    allOnes: () => m.fn(`ones_${k}`, () => (T.canon(), `fn ones_${k}() -> ${A} { var r: ${A}; ${each(m, 0, w, (K) => `r[${K}] = ALL_ONES;`)} return canon_${k}(r); }`)),
    count: (expr) => `${m.fn(`count_${k}`, () => `fn count_${k}(n: u32) -> ${A} { var r: ${A}; r[0] = n; return r; }`)}(${expr})`,
  };
  return T;
}

function intBinary(m, op, type) {
  const T = intType(m, type);
  const { w, bits, signed } = T;
  const L = limb(m, w);
  const k = name(type);
  const A = arr(w);
  const f = `${op}_${k}`;
  const flag = (cond) => `return ${truthOf(cond)};`;
  const body = {
    add: () => (T.canon(), L.add(), `return canon_${k}(add_w${w}(a, b));`),
    sub: () => (T.canon(), L.sub(), `return canon_${k}(sub_w${w}(a, b));`),
    mul: () => (T.canon(), L.mul(), `return canon_${k}(mul_w${w}(a, b));`),
    and: () => (L.and(), `return and_w${w}(a, b);`),
    or: () => (L.or(), `return or_w${w}(a, b);`),
    xor: () => (L.xor(), `return xor_w${w}(a, b);`),
    // RISC-V V's total division: x/0 is all ones, x rem 0 is x, truncating, MIN/-1 = MIN.
    div: () => {
      L.isZero(), L.divmod(), T.allOnes();
      if (!signed) return `if (iszero_w${w}(b)) { return ones_${k}(); } return divmod_w${w}(a, b).q;`;
      T.mag(), T.isNeg(), T.neg();
      return `if (iszero_w${w}(b)) { return ones_${k}(); }
  let q = divmod_w${w}(mag_${k}(a), mag_${k}(b)).q;
  if (isneg_${k}(a) != isneg_${k}(b)) { return ineg_${k}(q); } return q;`;
    },
    rem: () => {
      L.isZero(), L.divmod();
      if (!signed) return `if (iszero_w${w}(b)) { return a; } return divmod_w${w}(a, b).r;`;
      T.mag(), T.isNeg(), T.neg();
      return `if (iszero_w${w}(b)) { return a; }
  let r = divmod_w${w}(mag_${k}(a), mag_${k}(b)).r;
  if (isneg_${k}(a)) { return ineg_${k}(r); } return r;`;
    },
    shl: () => (T.amount(), T.canon(), L.shl(), `return canon_${k}(shl_w${w}(a, amount_${k}(b)));`),
    shr: () => {
      T.amount(), L.shr();
      if (!signed) return `return shr_w${w}(a, amount_${k}(b));`;
      T.isNeg(), T.allOnes(), L.shl(), L.or(), T.canon();
      return `let n = amount_${k}(b); let r = shr_w${w}(a, n);
  if (isneg_${k}(a)) { return canon_${k}(or_w${w}(r, shl_w${w}(ones_${k}(), ${u(bits)} - n))); } return r;`;
    },
    rotl: () => (T.amount(), T.canon(), L.shl(), L.shr(), L.or(), `let n = amount_${k}(b); if (n == 0u) { return a; } return canon_${k}(or_w${w}(shl_w${w}(a, n), shr_w${w}(a, ${u(bits)} - n)));`),
    rotr: () => (T.amount(), T.canon(), L.shl(), L.shr(), L.or(), `let n = amount_${k}(b); if (n == 0u) { return a; } return canon_${k}(or_w${w}(shr_w${w}(a, n), shl_w${w}(a, ${u(bits)} - n)));`),
    min: () => (T.lt(), `if (ord_${k}(b, a)) { return b; } return a;`),
    max: () => (T.lt(), `if (ord_${k}(a, b)) { return b; } return a;`),
    copySign: () => "return a;",
    // base^exp modulo 2^bits by square-and-multiply over the exponent's bits (Ops::powerBits).
    pow: () =>
      (T.canon(), L.mul(), L.bit(), L.unit(),
      `var base = a; var acc = unit_w${w}();
  for (var k = 0u; k < ${u(bits)}; k++) { if (bit_w${w}(b, k) == 1u) { acc = canon_${k}(mul_w${w}(acc, base)); } base = canon_${k}(mul_w${w}(base, base)); }
  return acc;`),
    // -1 (all ones), 0 or 1 in the operand's type.
    cmp: () => (L.eq(), T.lt(), T.allOnes(), L.unit(), `if (eq_w${w}(a, b)) { return ${L.zero()}; } if (ord_${k}(a, b)) { return ones_${k}(); } return unit_w${w}();`),
  }[op];
  if (body) return { fn: m.fn(f, () => `fn ${f}(a: ${A}, b: ${A}) -> ${A} {\n  ${body()}\n}`), result: type };
  // Truths: a boolean.
  L.eq(), T.lt();
  const truth = {
    eq: () => flag(`eq_w${w}(a, b)`),
    ne: () => flag(`!eq_w${w}(a, b)`),
    lt: () => flag(`ord_${k}(a, b)`),
    le: () => flag(`!ord_${k}(b, a)`),
    gt: () => flag(`ord_${k}(b, a)`),
    ge: () => flag(`!ord_${k}(a, b)`),
    addOverflows: () => {
      T.canon(), L.add(), L.lt();
      if (!signed) return flag(`lt_w${w}(canon_${k}(add_w${w}(a, b)), a)`);
      T.isNeg();
      return `let s = canon_${k}(add_w${w}(a, b)); ${flag(`isneg_${k}(a) == isneg_${k}(b) && isneg_${k}(s) != isneg_${k}(a)`)}`;
    },
    subOverflows: () => {
      if (!signed) return (L.lt(), flag(`lt_w${w}(a, b)`));
      T.canon(), L.sub(), T.isNeg();
      return `let s = canon_${k}(sub_w${w}(a, b)); ${flag(`isneg_${k}(a) != isneg_${k}(b) && isneg_${k}(s) != isneg_${k}(a)`)}`;
    },
    // The whole product at twice the words, against the type's range.
    mulOverflows: () => {
      const w2 = w * OPERANDS;
      const W2 = limb(m, w2);
      W2.mul(), W2.shr(), W2.isZero(), W2.lt();
      const up = resize(m, w, w2);
      if (!signed) return flag(`!iszero_w${w2}(shr_w${w2}(mul_w${w2}(${up}(a), ${up}(b)), ${u(bits)}))`);
      T.mag(), T.isNeg();
      return `let p = mul_w${w2}(${up}(mag_${k}(a)), ${up}(mag_${k}(b))); let lim = ${words(m, 1n << BigInt(bits - 1), w2)};
  if (isneg_${k}(a) != isneg_${k}(b)) { ${flag(`lt_w${w2}(lim, p)`)} } ${flag(`!lt_w${w2}(p, lim)`)}`;
    },
  }[op];
  if (!truth) throw new TypeError(`no Op2 ${op}`);
  return { fn: m.fn(f, () => `fn ${f}(a: ${A}, b: ${A}) -> ${arr(1)} {\n  ${truth()}\n}`), result: BOOLEAN };
}

function intUnary(m, op, type) {
  const T = intType(m, type);
  const { w, bits, signed } = T;
  const L = limb(m, w);
  const k = name(type);
  const A = arr(w);
  const f = `${op}_${k}`;
  const bytes = Math.ceil(bits / BITS_PER_BYTE);
  const body = {
    not: () => (T.canon(), L.not(), `return canon_${k}(not_w${w}(a));`),
    neg: () => (T.neg(), `return ineg_${k}(a);`),
    succ: () => (T.canon(), L.add(), L.unit(), `return canon_${k}(add_w${w}(a, unit_w${w}()));`),
    pred: () => (T.canon(), L.sub(), L.unit(), `return canon_${k}(sub_w${w}(a, unit_w${w}()));`),
    // abs reads two's complement only when signed (Ops::intUnary).
    abs: () => (signed ? (T.mag(), `return mag_${k}(a);`) : "return a;"),
    popcount: () => (L.popcount(), `return ${T.count(`popcount_w${w}(a)`)};`),
    leadingZeros: () => (L.msb(), `return ${T.count(`u32(${i(bits - 1)} - msb_w${w}(a))`)};`),
    trailingZeros: () => (L.lsb(), `let n = lsb_w${w}(a); if (n < 0i) { return ${T.count(u(bits))}; } return ${T.count("u32(n)")};`),
    // The ceil(bits/8) bytes in reverse order, every one kept: on a width that is not whole bytes the result passes the
    // type's bits (Ops::wordUnary's reverseBytes (bytesFor bits) x 0).
    swapBytes: () =>
      `var r: ${A};
  ${each(m, 0, bytes, (K) => `{ let j = ${u(bytes - 1)} - ${K}; r[j / WORD_BYTES] = r[j / WORD_BYTES] | (((a[${K} / WORD_BYTES] >> ((${K} % WORD_BYTES) * BYTE_BITS)) & BYTE_MASK) << ((j % WORD_BYTES) * BYTE_BITS)); }`)}
  return r;`,
    // Every word reversed, in reverse order, is the whole width reversed; the zero bits above the type end up at the
    // bottom and shift out.
    reverseBits: () => (L.shr(), `var r: ${A}; ${each(m, 0, w, (K) => `r[${K}] = reverseBits(a[${u(w - 1)} - ${K}]);`)} return shr_w${w}(r, ${u(w * WORD_BITS - bits)});`),
    // On an integer these are the value itself.
    sqrt: () => "return a;",
    ceil: () => "return a;",
    floor: () => "return a;",
    trunc: () => "return a;",
    nearest: () => "return a;",
  }[op];
  if (!body) throw new TypeError(`no Op1 ${op}`);
  return m.fn(f, () => `fn ${f}(a: ${A}) -> ${A} {\n  ${body()}\n}`);
}

// ---- Floats: any IEEE 754 binary format, as integers (core/src/Float.lex.tex). ----

// Exponent arithmetic: WGSL expressions over a format's exponents. An exponent, plus or minus the significand's
// shifts, twice over in a product, is at most `bound` in magnitude; where that fits an i32 the arithmetic is i32, and
// past it two's complement over u32 limbs wide enough for it, so any exponent width runs.
const SIGN_BIT = "(1u << (WORD_BITS - 1u))";
const BINARY_RADIX = 2;
const bitLength = (n) => (n === 0n ? 0 : n.toString(BINARY_RADIX).length);
function exponents(m, bound) {
  if (bound < BigInt(I32_LIMIT)) {
    return {
      key: "i32",
      T: "i32",
      // Values this arithmetic may be handed from a wider one are clamped to this magnitude first.
      cap: BigInt(I32_LIMIT / OPERANDS),
      lit: (n) => i(BigInt(n)),
      add: (a, b) => `(${a} + ${b})`,
      sub: (a, b) => `(${a} - ${b})`,
      lt: (a, b) => `(${a} < ${b})`,
      eq: (a, b) => `(${a} == ${b})`,
      max: (a, b) => `max(${a}, ${b})`,
      // A shift amount, for a value known not to be negative.
      amt: (a) => `u32(${a})`,
      odd: (a) => `((${a} & 1i) != 0i)`,
      half: (a) => `(${a} >> 1u)`,
      of: (a) => a,
      bits: WORD_BITS,
      bit: (a, n) => `((u32(${a}) >> (${n})) & 1u)`,
      // The field bits of a biased exponent (0 < it < 2^E) ORed in at bit F of a w-word value.
      field: (r, a, w, F) => (limb(m, w).orBits(), `orbits_w${w}(${r}, ${u(F)}, u32(${a}))`),
    };
  }
  const x = wordsForBits(bitLength(bound) + 1);
  const T = arr(x);
  const X = limb(m, x);
  const lit = (n) => words(m, BigInt(n), x);
  const lt = () => (X.lt(), m.fn(`xlt_w${x}`, () => `fn xlt_w${x}(a: ${T}, b: ${T}) -> bool { var p = a; var q = b; p[${u(x - 1)}] = p[${u(x - 1)}] ^ ${SIGN_BIT}; q[${u(x - 1)}] = q[${u(x - 1)}] ^ ${SIGN_BIT}; return lt_w${x}(p, q); }`));
  const Ex = {
    key: `w${x}`,
    T,
    x,
    cap: (1n << BigInt(x * WORD_BITS - 1)) / BigInt(OPERANDS),
    lit,
    add: (a, b) => (X.add(), `add_w${x}(${a}, ${b})`),
    sub: (a, b) => (X.sub(), `sub_w${x}(${a}, ${b})`),
    lt: (a, b) => `${lt()}(${a}, ${b})`,
    eq: (a, b) => (X.eq(), `eq_w${x}(${a}, ${b})`),
    max: (a, b) => (X.sel(), `sel_w${x}(${Ex.lt(a, b)}, ${b}, ${a})`),
    // Saturating: an amount past a u32 shifts out every bit, as ALL_ONES does.
    amt: (a) => `${m.fn(`xamt_w${x}`, () => `fn xamt_w${x}(a: ${T}) -> u32 { ${each(m, 1, x, (K) => `if (a[${K}] != 0u) { return ALL_ONES; }`)} return a[0]; }`)}(${a})`,
    odd: (a) => `((${a}[0] & 1u) == 1u)`,
    half: (a) => `${m.fn(`xhalf_w${x}`, () => (X.shr(), `fn xhalf_w${x}(a: ${T}) -> ${T} { var r = shr_w${x}(a, 1u); r[${u(x - 1)}] = r[${u(x - 1)}] | (a[${u(x - 1)}] & ${SIGN_BIT}); return r; }`))}(${a})`,
    // An i32, sign-extended.
    of: (a) => `${m.fn(`xof_w${x}`, () => `fn xof_w${x}(v: i32) -> ${T} { var r: ${T}; r[0] = u32(v); if (v < 0i) { ${each(m, 1, x, (K) => `r[${K}] = ALL_ONES;`)} } return r; }`)}(${a})`,
    bits: x * WORD_BITS,
    bit: (a, n) => (X.bit(), `bit_w${x}(${a}, ${n})`),
    field: (r, a, w, F) => (limb(m, w).or(), limb(m, w).shl(), `or_w${w}(${r}, shl_w${w}(${resize(m, x, w)}(${a}), ${u(F)}))`),
  };
  return Ex;
}
// An exponent of arithmetic S as one of arithmetic T: sign-extended into a wider one; into a narrower one, clamped
// to T's cap first. The cap is past every exponent T's format can round to and leaves T room for the rounding's
// sums, so a clamped exponent rounds as the exact one would: to an infinity or to zero.
function exponentTo(m, S, T, a) {
  if (S.key === T.key) return a;
  if (S.key === "i32") return T.of(a);
  const f = `xto_${S.key}_${T.key}`;
  return `${m.fn(f, () => {
    const narrow = T.key === "i32" ? `i32(c[0])` : `${resize(m, S.x, T.x)}(c)`;
    if (T.key !== "i32" && T.x > S.x) {
      return `fn ${f}(a: ${S.T}) -> ${T.T} { var r = ${resize(m, S.x, T.x)}(a); if ((a[${u(S.x - 1)}] & ${SIGN_BIT}) != 0u) { ${each(m, S.x, T.x, (K) => `r[${K}] = ALL_ONES;`)} } return r; }`;
    }
    return `fn ${f}(a: ${S.T}) -> ${T.T} { var c = a; if (${S.lt("a", S.lit(-T.cap))}) { c = ${S.lit(-T.cap)}; } if (${S.lt(S.lit(T.cap), "a")}) { c = ${S.lit(T.cap)}; } return ${narrow}; }`;
  })}(${a})`;
}

function floatType(m, type) {
  const { exponent: E, fraction: F } = type.float;
  if (!(Number.isInteger(E) && Number.isInteger(F) && E >= MIN_EXPONENT_BITS && F >= 1)) throw new RangeError(`a float needs at least ${MIN_EXPONENT_BITS} exponent bits and one fraction bit: ${typeKey(type)}`);
  const N = 1 + E + F;
  const bias = (1n << BigInt(E - 1)) - 1n;
  const expMax = (1n << BigInt(E)) - 1n;
  // The exponent arithmetic: an exponent, plus or minus the significand's shifts, twice over in a product.
  const Ex = exponents(m, BigInt(OPERANDS) * (expMax + BigInt(ROOT_STEP * (fmaTop(F) + ROUND_BITS))));
  const w = wordsForBits(N);
  // Working significands: a product of two (2F+2 bits), a quotient's dividend, or a square root's radicand with a
  // spare bit for the digit-by-digit method, whichever is widest.
  const divShift = F + ALIGN_BITS;
  const sqrtShift = F + ROOT_STEP * ROUND_BITS;
  const work = wordsForBits(Math.max(F + 1 + ALIGN_BITS + 1, OPERANDS * (F + 1), F + 1 + divShift + 1, F + 1 + sqrtShift + 1 + ROOT_STEP));
  const k = name(type);
  const A = arr(w);
  const L = limb(m, w);
  const nan = (expMax << BigInt(F)) | (1n << BigInt(F - 1));
  const lowE = Ex.key === "i32" ? null : limb(m, Ex.x);
  const Fl = {
    w,
    E,
    F,
    N,
    work,
    Ex,
    nan: () => m.fn(`nan_${k}`, () => `fn nan_${k}() -> ${A} { return ${words(m, nan, w)}; }`),
    sign: () => m.fn(`sign_${k}`, () => (L.bit(), `fn sign_${k}(a: ${A}) -> u32 { return bit_w${w}(a, ${u(N - 1)}); }`)),
    // The biased exponent field, as an exponent.
    biased: () =>
      m.fn(`biased_${k}`, () => {
        L.shr();
        if (!lowE) return `fn biased_${k}(a: ${A}) -> i32 { return i32(shr_w${w}(a, ${u(F)})[0] & ${u(expMax)}); }`;
        lowE.and(), lowE.lowMask();
        return `fn biased_${k}(a: ${A}) -> ${Ex.T} { return and_w${Ex.x}(${resize(m, w, Ex.x)}(shr_w${w}(a, ${u(F)})), lowmask_w${Ex.x}(${u(E)})); }`;
      }),
    frac: () => m.fn(`frac_${k}`, () => (L.and(), L.lowMask(), `fn frac_${k}(a: ${A}) -> ${A} { return and_w${w}(a, lowmask_w${w}(${u(F)})); }`)),
    isNan: () => m.fn(`isnan_${k}`, () => (Fl.biased(), Fl.frac(), L.isZero(), `fn isnan_${k}(a: ${A}) -> bool { return ${Ex.eq(`biased_${k}(a)`, Ex.lit(expMax))} && !iszero_w${w}(frac_${k}(a)); }`)),
    isInf: () => m.fn(`isinf_${k}`, () => (Fl.biased(), Fl.frac(), L.isZero(), `fn isinf_${k}(a: ${A}) -> bool { return ${Ex.eq(`biased_${k}(a)`, Ex.lit(expMax))} && iszero_w${w}(frac_${k}(a)); }`)),
    // The magnitude bits: everything but the sign (Float::floatMag).
    abs: () => m.fn(`fmag_${k}`, () => (L.and(), L.lowMask(), `fn fmag_${k}(a: ${A}) -> ${A} { return and_w${w}(a, lowmask_w${w}(${u(N - 1)})); }`)),
    isZero: () => m.fn(`isfzero_${k}`, () => (Fl.abs(), L.isZero(), `fn isfzero_${k}(a: ${A}) -> bool { return iszero_w${w}(fmag_${k}(a)); }`)),
    signed: (what, bits) => m.fn(`${what}_${k}`, () => (L.orBits(), `fn ${what}_${k}(s: u32) -> ${A} { return orbits_w${w}(${words(m, bits, w)}, ${u(N - 1)}, s); }`)),
    zero: () => Fl.signed("zero", 0n),
    inf: () => Fl.signed("inf", expMax << BigInt(F)),
    // A finite nonzero value is sig * 2^exp: the significand with its hidden bit, at x words.
    sig: (x) =>
      m.fn(`sig_${k}_w${x}`, () => {
        Fl.frac(), Fl.biased(), limb(m, x).setBit();
        return `fn sig_${k}_w${x}(a: ${A}) -> ${arr(x)} { let f = ${resize(m, w, x)}(frac_${k}(a)); if (!${Ex.eq(`biased_${k}(a)`, Ex.lit(0))}) { return setbit_w${x}(f, ${u(F)}); } return f; }`;
      }),
    exp: () => m.fn(`exp_${k}`, () => (Fl.biased(), `fn exp_${k}(a: ${A}) -> ${Ex.T} { return ${Ex.sub(Ex.max(`biased_${k}(a)`, Ex.lit(1)), Ex.lit(bias + BigInt(F)))}; }`)),
    // sig scaled so its top bit is the hidden bit's place, and the exponent to match.
    norm: (x) =>
      m.fn(`norm_${k}_w${x}`, () => {
        Fl.sig(x), Fl.exp();
        const X = limb(m, x);
        X.msb(), X.shl();
        return `struct Norm_${k}_w${x} { m: ${arr(x)}, e: ${Ex.T} }
fn norm_${k}_w${x}(a: ${A}) -> Norm_${k}_w${x} { let s = sig_${k}_w${x}(a); let d = ${i(F)} - msb_w${x}(s); return Norm_${k}_w${x}(shl_w${x}(s, u32(d)), ${Ex.sub(`exp_${k}(a)`, Ex.of("d"))}); }`;
      }),
    // Round sig * 2^e (exact, or with the sticky bit ORed into its lowest bit below the round bit) to this format.
    round: (x) =>
      m.fn(`round_${k}_w${x}`, () => {
        const X = limb(m, x);
        X.msb(), X.shl(), X.shr(), X.bit(), X.sticky(), X.add(), X.unit(), X.and(), X.lowMask();
        L.orBits(), Fl.zero(), Fl.inf();
        const zero = Ex.lit(0);
        return `fn round_${k}_w${x}(sign: u32, sig: ${arr(x)}, e: ${Ex.T}) -> ${A} {
  let p = msb_w${x}(sig);
  if (p < 0i) { return zero_${k}(sign); }
  let q = ${Ex.sub(Ex.max(Ex.add(Ex.of("p"), "e"), Ex.lit(1n - bias)), Ex.lit(F))};
  let s = ${Ex.sub("q", "e")};
  var kept: ${arr(x)};
  if (!${Ex.lt(zero, "s")}) { kept = shl_w${x}(sig, ${Ex.amt(Ex.sub(zero, "s"))}); } else {
    let n = ${Ex.amt("s")};
    kept = shr_w${x}(sig, n);
    if (bit_w${x}(sig, n - 1u) == 1u && (sticky_w${x}(sig, n - 1u) || (kept[0] & 1u) == 1u)) { kept = add_w${x}(kept, unit_w${x}()); }
  }
  var lsb = q;
  if (bit_w${x}(kept, ${u(F + 1)}) == 1u) { kept = shr_w${x}(kept, 1u); lsb = ${Ex.add("lsb", Ex.lit(1))}; }
  var biased = ${zero};
  if (bit_w${x}(kept, ${u(F)}) == 1u) { biased = ${Ex.add("lsb", Ex.lit(bias + BigInt(F)))}; }
  if (!${Ex.lt("biased", Ex.lit(expMax))}) { return inf_${k}(sign); }
  let r = ${Ex.field(`${resize(m, x, w)}(and_w${x}(kept, lowmask_w${x}(${u(F)})))`, "biased", w, F)};
  return orbits_w${w}(r, ${u(N - 1)}, sign);
}`;
      }),
    // Float::floatBelow on bits that differ: the negative one first, then by magnitude (-0 below +0).
    less: () =>
      m.fn(`fless_${k}`, () => {
        Fl.sign(), Fl.abs(), L.lt();
        return `fn fless_${k}(a: ${A}, b: ${A}) -> bool {
  let sa = sign_${k}(a); let sb = sign_${k}(b);
  if (sa != sb) { return sa == 1u; }
  if (sa == 0u) { return lt_w${w}(fmag_${k}(a), fmag_${k}(b)); }
  return lt_w${w}(fmag_${k}(b), fmag_${k}(a));
}`;
      }),
  };
  return Fl;
}
// The fused product's top bit: the product of two significands (2F+2 bits) over the alignment bits.
const fmaTop = (F) => OPERANDS * (F + 1) + ALIGN_BITS;
const divShift = (F) => F + ALIGN_BITS;

function floatBinary(m, op, type) {
  const Fl = floatType(m, type);
  const { w, F, work: x, Ex } = Fl;
  const k = name(type);
  const A = arr(w);
  const X = limb(m, x);
  const L = limb(m, w);
  Fl.nan(), Fl.isNan(), Fl.isInf(), Fl.isZero(), Fl.sign(), Fl.zero(), Fl.inf();
  const special = `if (isnan_${k}(a) || isnan_${k}(b)) { return nan_${k}(); }
  let sa = sign_${k}(a); let sb = sign_${k}(b); let ia = isinf_${k}(a); let ib = isinf_${k}(b); let za = isfzero_${k}(a); let zb = isfzero_${k}(b);`;
  const body = {
    add: () => {
      Fl.sig(x), Fl.exp(), Fl.round(x), X.shl(), X.shrJam(), X.add(), X.sub(), X.lt(), X.isZero();
      return `${special}
  if (ia && ib) { if (sa == sb) { return a; } return nan_${k}(); }
  if (ia) { return a; } if (ib) { return b; }
  if (za && zb) { return zero_${k}(sa & sb); }
  if (za) { return b; } if (zb) { return a; }
  var ma = shl_w${x}(sig_${k}_w${x}(a), ${u(ALIGN_BITS)}); var ea = ${Ex.sub(`exp_${k}(a)`, Ex.lit(ALIGN_BITS))}; var xa = sa;
  var mb = shl_w${x}(sig_${k}_w${x}(b), ${u(ALIGN_BITS)}); var eb = ${Ex.sub(`exp_${k}(b)`, Ex.lit(ALIGN_BITS))}; var xb = sb;
  if (${Ex.lt("ea", "eb")}) { let tm = ma; ma = mb; mb = tm; let te = ea; ea = eb; eb = te; let ts = xa; xa = xb; xb = ts; }
  mb = shrjam_w${x}(mb, ${Ex.amt(Ex.sub("ea", "eb"))});
  var m: ${arr(x)}; var s = xa;
  if (xa == xb) { m = add_w${x}(ma, mb); } else if (lt_w${x}(ma, mb)) { m = sub_w${x}(mb, ma); s = xb; } else { m = sub_w${x}(ma, mb); }
  if (iszero_w${x}(m)) { return zero_${k}(0u); }
  return round_${k}_w${x}(s, m, ea);`;
    },
    sub: () => (floatBinary(m, "add", type), L.orBits(), L.xor(), `return add_${k}(a, xor_w${w}(b, orbits_w${w}(${L.zero()}, ${u(Fl.N - 1)}, 1u)));`),
    mul: () => {
      Fl.sig(x), Fl.exp(), Fl.round(x), X.mul();
      return `${special}
  let s = sa ^ sb;
  if (ia || ib) { if (za || zb) { return nan_${k}(); } return inf_${k}(s); }
  if (za || zb) { return zero_${k}(s); }
  return round_${k}_w${x}(s, mul_w${x}(sig_${k}_w${x}(a), sig_${k}_w${x}(b)), ${Ex.add(`exp_${k}(a)`, `exp_${k}(b)`)});`;
    },
    div: () => {
      Fl.norm(x), Fl.round(x), X.shl(), X.divmod(), X.isZero();
      return `${special}
  let s = sa ^ sb;
  if (ia && ib) { return nan_${k}(); } if (ia) { return inf_${k}(s); } if (ib) { return zero_${k}(s); }
  if (zb) { if (za) { return nan_${k}(); } return inf_${k}(s); }
  if (za) { return zero_${k}(s); }
  let na = norm_${k}_w${x}(a); let nb = norm_${k}_w${x}(b);
  let d = divmod_w${x}(shl_w${x}(na.m, ${u(divShift(F))}), nb.m);
  var q = d.q; if (!iszero_w${x}(d.r)) { q[0] = q[0] | 1u; }
  return round_${k}_w${x}(s, q, ${Ex.sub(Ex.sub("na.e", "nb.e"), Ex.lit(divShift(F)))});`;
    },
    // Float::floatRem: the remainder of truncating division, exact, with a's sign; ga * 2^(ea-eb) mod gb by
    // square-and-multiply over the exponent gap's bits.
    rem: () => {
      const r = wordsForBits(F + 1 + ROUND_CARRY);
      const r2 = r * OPERANDS;
      const R = limb(m, r);
      const R2 = limb(m, r2);
      Fl.sig(r), Fl.exp(), Fl.round(r), R.shl(), R.lt(), R.sub(), R.unit(), R.isZero(), R2.mul(), R2.divmod();
      const up = resize(m, r, r2);
      const down = resize(m, r2, r);
      const mulmod = m.fn(`mulmod_w${r}`, () => `fn mulmod_w${r}(a: ${arr(r)}, b: ${arr(r)}, n: ${arr(r)}) -> ${arr(r)} { return ${down}(divmod_w${r2}(mul_w${r2}(${up}(a), ${up}(b)), ${up}(n)).r); }`);
      return `${special}
  if (ia || zb) { return nan_${k}(); }
  if (ib || za) { return a; }
  let ea = exp_${k}(a); let eb = exp_${k}(b);
  if (${Ex.lt("ea", "eb")}) { return a; }
  let gb = sig_${k}_w${r}(b);
  let d = ${Ex.sub("ea", "eb")};
  var p = ${down}(divmod_w${r2}(${up}(unit_w${r}()), ${up}(gb)).r);
  let one = p;
  for (var n = ${u(Ex.bits)}; n > 0u; n--) {
    p = ${mulmod}(p, p, gb);
    if (${Ex.bit("d", "n - 1u")} == 1u) { p = shl_w${r}(p, 1u); if (!lt_w${r}(p, gb)) { p = sub_w${r}(p, gb); } }
  }
  if (iszero_w${r}(one)) { p = one; }
  return round_${k}_w${r}(sa, ${mulmod}(sig_${k}_w${r}(a), p, gb), eb);`;
    },
    // IEEE 754-2019 minimum and maximum: NaN wins, -0 is below +0.
    min: () => (Fl.less(), `if (isnan_${k}(a) || isnan_${k}(b)) { return nan_${k}(); } if (fless_${k}(b, a)) { return b; } return a;`),
    max: () => (Fl.less(), `if (isnan_${k}(a) || isnan_${k}(b)) { return nan_${k}(); } if (fless_${k}(a, b)) { return b; } return a;`),
    // a's magnitude with b's sign, NaN or not.
    copySign: () => (Fl.abs(), L.orBits(), `return orbits_w${w}(fmag_${k}(a), ${u(Fl.N - 1)}, sign_${k}(b));`),
    // -1/0/1 in the type's bits by Float::floatBelow, a total order on bits (NaNs included).
    cmp: () => {
      Fl.less(), L.eq(), L.unit();
      const ones = intType(m, asInteger(type)).allOnes();
      return `if (eq_w${w}(a, b)) { return ${L.zero()}; } if (fless_${k}(a, b)) { return ${ones}(); } return unit_w${w}();`;
    },
  }[op];
  const f = `${op}_${k}`;
  if (body) return { fn: m.fn(f, () => `fn ${f}(a: ${A}, b: ${A}) -> ${A} {\n  ${body()}\n}`), result: type };
  if (["and", "or", "xor", "shl", "shr", "rotl", "rotr", "pow"].includes(op)) return { fn: intBinary(m, op, asInteger(type)).fn, result: type };
  Fl.less(), L.eq();
  const eqf = m.fn(`feqb_${k}`, () => `fn feqb_${k}(a: ${A}, b: ${A}) -> bool { return !isnan_${k}(a) && !isnan_${k}(b) && (eq_w${w}(a, b) || (isfzero_${k}(a) && isfzero_${k}(b))); }`);
  const ltf = m.fn(`fltb_${k}`, () => `fn fltb_${k}(a: ${A}, b: ${A}) -> bool { return !isnan_${k}(a) && !isnan_${k}(b) && !(isfzero_${k}(a) && isfzero_${k}(b)) && fless_${k}(a, b); }`);
  const cond = { eq: `${eqf}(a, b)`, ne: `!${eqf}(a, b)`, lt: `${ltf}(a, b)`, le: `(${ltf}(a, b) || ${eqf}(a, b))`, gt: `${ltf}(b, a)`, ge: `(${ltf}(b, a) || ${eqf}(a, b))`, addOverflows: "false", subOverflows: "false", mulOverflows: "false" }[op];
  if (!cond) throw new TypeError(`no Op2 ${op}`);
  return { fn: m.fn(f, () => `fn ${f}(a: ${A}, b: ${A}) -> ${arr(1)} { return ${truthOf(cond)}; }`), result: BOOLEAN };
}

// Float::floatIntegral: to an integral value by a rounding direction.
const INTEGRAL = { trunc: "false", floor: "s == 1u && any", ceil: "s == 0u && any", nearest: "half == 1u && (low || (q[0] & 1u) == 1u)" };

function floatUnary(m, op, type) {
  const Fl = floatType(m, type);
  const { w, F, work: x, Ex } = Fl;
  const k = name(type);
  const A = arr(w);
  const L = limb(m, w);
  const X = limb(m, x);
  const f = `${op}_${k}`;
  const body = {
    // neg and abs touch the sign bit only (Float::floatNeg, floatAbs), NaN or not.
    neg: () => (L.orBits(), L.xor(), `return xor_w${w}(a, orbits_w${w}(${L.zero()}, ${u(Fl.N - 1)}, 1u));`),
    abs: () => (Fl.abs(), `return fmag_${k}(a);`),
    sqrt: () => {
      Fl.nan(), Fl.isNan(), Fl.isZero(), Fl.isInf(), Fl.sign(), Fl.norm(x), Fl.round(x), X.shl(), X.isqrt(), X.isZero();
      const shift = F + ROOT_STEP * ROUND_BITS;
      return `if (isnan_${k}(a)) { return nan_${k}(); }
  if (isfzero_${k}(a)) { return a; }
  if (sign_${k}(a) == 1u) { return nan_${k}(); }
  if (isinf_${k}(a)) { return a; }
  let n = norm_${k}_w${x}(a);
  var sh = ${i(shift)}; if (${Ex.odd(Ex.sub("n.e", Ex.of("sh")))}) { sh = sh + 1i; }
  let r = isqrt_w${x}(shl_w${x}(n.m, u32(sh)));
  var s = r.s; if (!iszero_w${x}(r.r)) { s[0] = s[0] | 1u; }
  return round_${k}_w${x}(0u, s, ${Ex.half(Ex.sub("n.e", Ex.of("sh")))});`;
    },
  }[op];
  if (body) return m.fn(f, () => `fn ${f}(a: ${A}) -> ${A} {\n  ${body()}\n}`);
  if (INTEGRAL[op]) {
    const r = wordsForBits(F + 1 + ROUND_CARRY);
    const R = limb(m, r);
    Fl.nan(), Fl.isNan(), Fl.isInf(), Fl.sign(), Fl.sig(r), Fl.exp(), Fl.round(r), R.shr(), R.bit(), R.sticky(), R.add(), R.unit();
    // At or past 2^F a value is integral; below, at most F+2 bits go (Float::floatIntegral's cap).
    return m.fn(
      f,
      () => `fn ${f}(a: ${A}) -> ${A} {
  if (isnan_${k}(a)) { return nan_${k}(); }
  if (isinf_${k}(a)) { return a; }
  let e = exp_${k}(a);
  if (!${Ex.lt("e", Ex.lit(0))}) { return a; }
  let s = sign_${k}(a); let g = sig_${k}_w${r}(a);
  let n = min(${Ex.amt(Ex.sub(Ex.lit(0), "e"))}, ${u(F + 1 + ROUND_CARRY)});
  var q = shr_w${r}(g, n);
  let half = bit_w${r}(g, n - 1u); let low = sticky_w${r}(g, n - 1u); let any = half == 1u || low;
  if (${INTEGRAL[op]}) { q = add_w${r}(q, unit_w${r}()); }
  return round_${k}_w${r}(s, q, ${Ex.lit(0)});
}`,
    );
  }
  // not, succ, pred, popcount, leadingZeros, trailingZeros, swapBytes, reverseBits read the bits as an unsigned integer.
  return intUnary(m, op, asInteger(type));
}

// ---- Conversions (Ops::convertWord). ----

function conversion(m, op, from, to) {
  const f = `${op}_${name(from)}_to_${name(to)}`;
  const wf = wordsOf(from);
  const wt = wordsOf(to);
  if (op === "bitcast") {
    if (elementBits(from) !== elementBits(to)) throw new TypeError("bitcast keeps the width");
    return m.fn(f, () => `fn ${f}(a: ${arr(wf)}) -> ${arr(wt)} { return a; }`);
  }
  if (op !== "convert") throw new TypeError(`no conversion ${op}`);
  // A boolean converts as a 1-bit unsigned integer; to a boolean is "not zero" (for a float, a nonzero magnitude).
  if (to.boolean) {
    if (from.float) {
      floatType(m, from).isZero();
      return m.fn(f, () => `fn ${f}(a: ${arr(wf)}) -> ${arr(1)} { return ${truthOf(`!isfzero_${name(from)}(a)`)}; }`);
    }
    limb(m, wf).isZero();
    return m.fn(f, () => `fn ${f}(a: ${arr(wf)}) -> ${arr(1)} { return ${truthOf(`!iszero_w${wf}(a)`)}; }`);
  }
  if (from.boolean) return conversion(m, op, UNSIGNED(1), to);
  if (from.integer && to.integer) {
    const S = intType(m, from);
    const T = intType(m, to);
    T.canon();
    return m.fn(f, () => {
      const widen = from.integer.signed && to.integer.bits > from.integer.bits;
      if (widen) S.isNeg(), T.allOnes(), limb(m, wt).shl(), limb(m, wt).or();
      return `fn ${f}(a: ${arr(wf)}) -> ${arr(wt)} {
  let r = ${resize(m, wf, wt)}(a);
  ${widen ? `if (isneg_${name(from)}(a)) { return canon_${name(to)}(or_w${wt}(r, shl_w${wt}(ones_${name(to)}(), ${u(from.integer.bits)}))); }` : ""}
  return canon_${name(to)}(r);
}`;
    });
  }
  if (from.integer && to.float) {
    const S = intType(m, from);
    const T = floatType(m, to);
    const x = Math.max(wf, wordsForBits(T.F + 1 + ROUND_CARRY));
    T.round(x);
    if (from.integer.signed) S.isNeg(), S.mag();
    return m.fn(
      f,
      () => `fn ${f}(a: ${arr(wf)}) -> ${arr(wt)} {
  ${from.integer.signed ? `let s = select(0u, 1u, isneg_${name(from)}(a)); let mag = mag_${name(from)}(a);` : "let s = 0u; let mag = a;"}
  return round_${name(to)}_w${x}(s, ${resize(m, wf, x)}(mag), ${T.Ex.lit(0)});
}`,
    );
  }
  if (from.float && to.float) {
    const S = floatType(m, from);
    const T = floatType(m, to);
    const x = Math.max(wordsForBits(S.F + 1), wordsForBits(T.F + 1 + ROUND_CARRY));
    S.isNan(), S.isInf(), S.isZero(), S.sign(), S.sig(x), S.exp(), T.nan(), T.inf(), T.zero(), T.round(x);
    const s = name(from);
    const t = name(to);
    return m.fn(
      f,
      () => `fn ${f}(a: ${arr(wf)}) -> ${arr(wt)} {
  if (isnan_${s}(a)) { return nan_${t}(); }
  let sign = sign_${s}(a);
  if (isinf_${s}(a)) { return inf_${t}(sign); }
  if (isfzero_${s}(a)) { return zero_${t}(sign); }
  return round_${t}_w${x}(sign, sig_${s}_w${x}(a), ${exponentTo(m, S.Ex, T.Ex, `exp_${s}(a)`)});
}`,
    );
  }
  if (from.float && to.integer) {
    // Truncate toward zero and saturate; NaN gives 0 (Float::floatToInt, floatToNat).
    const S = floatType(m, from);
    const T = intType(m, to);
    const B = to.integer.bits;
    const x = Math.max(wordsForBits(B + 1), wordsForBits(S.F + 1));
    const X = limb(m, x);
    S.isNan(), S.isInf(), S.isZero(), S.sign(), S.sig(x), S.exp(), X.msb(), X.shl(), X.shr(), X.lt(), T.canon(), T.allOnes(), T.neg();
    const s = name(from);
    const t = name(to);
    const back = resize(m, x, wt);
    const limit = to.integer.signed ? 1n << BigInt(B - 1) : 1n << BigInt(B);
    if (to.integer.signed) X.sub(), X.unit();
    const fit = to.integer.signed
      ? `let lim = ${words(m, limit, x)};
  if (s == 0u) { if (sat || !lt_w${x}(mag, lim)) { return canon_${t}(${back}(sub_w${x}(lim, unit_w${x}()))); } return ${back}(mag); }
  if (sat || lt_w${x}(lim, mag)) { return canon_${t}(${back}(lim)); }
  return ineg_${t}(${back}(mag));`
      : `if (s == 1u) { return ${arr(wt)}(); }
  if (sat || !lt_w${x}(mag, ${words(m, limit, x)})) { return ones_${t}(); }
  return ${back}(mag);`;
    return m.fn(
      f,
      () => `fn ${f}(a: ${arr(wf)}) -> ${arr(wt)} {
  if (isnan_${s}(a)) { return ${arr(wt)}(); }
  let s = sign_${s}(a);
  var sat = isinf_${s}(a);
  var mag: ${arr(x)};
  if (!sat && !isfzero_${s}(a)) {
    let m = sig_${s}_w${x}(a); let e = exp_${s}(a);
    if (!${S.Ex.lt("e", S.Ex.lit(0))}) { if (${S.Ex.lt(S.Ex.lit(B), S.Ex.add(S.Ex.of(`msb_w${x}(m)`), "e"))}) { sat = true; } else { mag = shl_w${x}(m, ${S.Ex.amt("e")}); } } else { mag = shr_w${x}(m, ${S.Ex.amt(S.Ex.sub(S.Ex.lit(0), "e"))}); }
  }
  ${fit}
}`,
    );
  }
  throw new TypeError(`no conversion from ${typeKey(from)} to ${typeKey(to)}`);
}

// ---- Ops by name, for the type they read (Ops::wordUnary, wordBinary, wordFma). ----

/** Op2 `op` read on `type`: `{ fn, result }`, the printed function's name and its result type. */
export function binaryOp(m, op, type) {
  if (!OP2.includes(op)) throw new TypeError(`no Op2 ${op}`);
  return type.float ? floatBinary(m, op, type) : intBinary(m, op, asInteger(type));
}
function unaryOp(m, op, type) {
  if (!OP1.includes(op) || CONVERSIONS.includes(op)) throw new TypeError(`no Op1 ${op}`);
  return type.float ? floatUnary(m, op, type) : intUnary(m, op, asInteger(type));
}
function fmaOp(m, type) {
  if (!type.float) {
    const t = asInteger(type);
    const T = intType(m, t);
    const L = limb(m, T.w);
    const f = `fma_${name(t)}`;
    return m.fn(f, () => (T.canon(), L.add(), L.mul(), `fn ${f}(a: ${arr(T.w)}, b: ${arr(T.w)}, c: ${arr(T.w)}) -> ${arr(T.w)} { return canon_${name(t)}(add_w${T.w}(mul_w${T.w}(a, b), c)); }`));
  }
  // One rounding: the exact product and the addend, each shifted so its top bit is at fmaTop with the alignment bits
  // zero below, the smaller aligned with its shifted-out bits jammed into the lowest bit (as in add), then rounded.
  const Fl = floatType(m, type);
  const { w, F, Ex } = Fl;
  const top = fmaTop(F);
  const x = wordsForBits(top + 1 + ROUND_CARRY);
  const X = limb(m, x);
  const k = name(type);
  const A = arr(w);
  Fl.nan(), Fl.isNan(), Fl.isInf(), Fl.isZero(), Fl.sign(), Fl.zero(), Fl.inf(), Fl.sig(x), Fl.exp(), Fl.round(x);
  X.mul(), X.msb(), X.shl(), X.shrJam(), X.add(), X.sub(), X.lt(), X.isZero();
  const f = `fma_${k}`;
  return m.fn(
    f,
    () => `fn ${f}(a: ${A}, b: ${A}, c: ${A}) -> ${A} {
  if (isnan_${k}(a) || isnan_${k}(b) || isnan_${k}(c)) { return nan_${k}(); }
  let sp = sign_${k}(a) ^ sign_${k}(b); let sc = sign_${k}(c);
  let pzero = isfzero_${k}(a) || isfzero_${k}(b); let pinf = isinf_${k}(a) || isinf_${k}(b);
  if (pinf && pzero) { return nan_${k}(); }
  if (pinf) { if (isinf_${k}(c) && sp != sc) { return nan_${k}(); } return inf_${k}(sp); }
  if (isinf_${k}(c)) { return c; }
  if (pzero) { if (isfzero_${k}(c)) { return zero_${k}(sp & sc); } return c; }
  var mp = mul_w${x}(sig_${k}_w${x}(a), sig_${k}_w${x}(b)); var ep = ${Ex.add(`exp_${k}(a)`, `exp_${k}(b)`)};
  if (isfzero_${k}(c)) { return round_${k}_w${x}(sp, mp, ep); }
  var mc = sig_${k}_w${x}(c); var ec = exp_${k}(c);
  let dp = ${i(top)} - msb_w${x}(mp); mp = shl_w${x}(mp, u32(dp)); ep = ${Ex.sub("ep", Ex.of("dp"))};
  let dc = ${i(top)} - msb_w${x}(mc); mc = shl_w${x}(mc, u32(dc)); ec = ${Ex.sub("ec", Ex.of("dc"))};
  var s1 = sp; var s2 = sc;
  if (${Ex.lt("ep", "ec")}) { let tm = mp; mp = mc; mc = tm; let te = ep; ep = ec; ec = te; s1 = sc; s2 = sp; }
  mc = shrjam_w${x}(mc, ${Ex.amt(Ex.sub("ep", "ec"))});
  var m: ${arr(x)}; var s = s1;
  if (s1 == s2) { m = add_w${x}(mp, mc); } else if (lt_w${x}(mp, mc)) { m = sub_w${x}(mc, mp); s = s2; } else { m = sub_w${x}(mp, mc); }
  if (iszero_w${x}(m)) { return zero_${k}(0u); }
  return round_${k}_w${x}(s, m, ep);
}`,
  );
}

// ---- Kernels. ----

const header = (bindings) =>
  `${bindings.map((b, n) => `@group(0) @binding(${n}) var<storage, ${b.access}> ${b.name}: array<u32>;`).join("\n")}
override invocations: u32;
`;
// params[0] is the strip's first element and params[1] its element count; `invocations` is what the host dispatched.
const entry = (workgroupSize, body) => `@compute @workgroup_size(${workgroupSize})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= invocations || gid.x >= params[1u]) { return; }
${body}
}`;
// A column's element at an index modulo its length (a one-element column broadcasts, an empty one reads zero); the
// pyramid's loader (no length) reads where it is told.
const loader = (m, buffer, w, length, name = buffer, base = "0u") =>
  m.fn(
    `load_${name}`,
    () => `fn load_${name}(at: u32) -> ${arr(w)} { var r: ${arr(w)}; ${length ? `if (${length} == 0u) { return r; } let n = at % ${length};` : "let n = at;"} ${each(m, 0, w, (K) => `r[${K}] = ${buffer}[${base} + n * ${u(w)} + ${K}];`)} return r; }`,
  );
// An element stored at an index, past `base` words when given; past the buffer's end it is not stored.
const storer = (m, buffer, w, name = buffer, base = null) => {
  const from = base ? `${base} + ` : "";
  return m.fn(`store_${name}`, () => `fn store_${name}(n: u32, v: ${arr(w)}) { if (${from}(n + 1u) * ${u(w)} > arrayLength(&${buffer})) { return; } ${each(m, 0, w, (K) => `${buffer}[${from}n * ${u(w)} + ${K}] = v[${K}];`)} }`);
};
// A word of type `from` read as the (no narrower) type `to`: its bits zero-extended.
const widen = (m, value, from, to) => (wordsOf(from) === wordsOf(to) ? value : `${resize(m, wordsOf(from), wordsOf(to))}(${value})`);
// The combining function of a tree: Op2 `op` read on `type`, its result as a word of `type`.
const combiner = (m, op, type) => {
  const { fn, result } = binaryOp(m, op, type);
  const A = arr(wordsOf(type));
  return m.fn(`combine_${op}_${name(type)}`, () => `fn combine_${op}_${name(type)}(a: ${A}, b: ${A}) -> ${A} { return ${widen(m, `${fn}(a, b)`, result, type)}; }`);
};

// The fields of a node of each kind that hold its operands, in expressionNodes' order (rule.mjs OPERANDS).
const WITH_OPERANDS = {
  table: (e, [selector, ...candidates]) => ({ ...e, selector, candidates }),
  unary: (e, [arg]) => ({ ...e, arg }),
  binary: (e, [left, right]) => ({ ...e, left, right }),
  ternary: (e, [a, b, c]) => ({ ...e, a, b, c }),
};

/**
 * An expression as the nodes its kernels print (rule.mjs expressionNodes: operands first) and each node's type. A
 * node's type is typeOf on the node over constants of its operands' types, so typing stays rule.mjs's and the walk
 * stays one pass over the list, however deep the expression nests.
 */
export function expressionPlan(expression, types) {
  const nodes = expressionNodes(expression);
  const nodeTypes = [];
  for (const { kind, e, operands } of nodes) {
    const shallow = WITH_OPERANDS[kind] ? WITH_OPERANDS[kind](e, operands.map((k) => ({ constant: { type: nodeTypes[k], value: 0n } }))) : e;
    nodeTypes.push(typeOf({ [kind]: shallow }, types));
  }
  return { nodes, types: nodeTypes };
}

/**
 * The kernels computing one statement's expression at every element of a strip, in the order they run. The nodes with
 * operands are cut, in order, into runs whose printed size (printedSize: each node's lines, and every function it calls
 * counted as inlined) stays within `budget`, a run taking one node at least; each run is one kernel, printing each of
 * its nodes, and the leaves (constants, lanes and reads) they read, as its own `let`. An expression that is a leaf is
 * one kernel. A node a later kernel reads is a spill: its kernel stores it as a column of the node's type, at its base
 * word (a params word) of its output buffer, and the later kernel reads it as it reads a column. The last kernel
 * stores the expression's value at element `params[0] + gid.x` of its output buffer, as a word of `type`.
 *
 * `budget` is the host's: a WGSL compiler's time on a kernel can grow faster than the kernel's size, and no device
 * reports a size, so the host measures one (webgpu.mjs budgetOf). Kernels of like nodes print the same text and
 * compile once.
 *
 * Each kernel is `{ wgsl, columns, params, spills }`: the columns the host copies into its bundle, in order (a rule's
 * column by name, a spill by its `{ node, type }`); what each params word holds ({start}, {count}, {length: column},
 * {base: column}, {readAt: {column, scale | offset}} or {store: spill}), for the host to fill; the spills it stores,
 * none for the last; and each member's printed size, `weights`.
 */
export function printExpressionKernels({ plan, types, type, workgroupSize, budget }) {
  const { nodes } = plan;
  const isLeaf = (k) => nodes[k].operands.length === 0;
  const root = nodes.length - 1;
  const membersOf = (run) => [...new Set(run.flatMap((k) => [...nodes[k].operands.filter(isLeaf), k]))];
  const cut = nodes.map((_, k) => k).filter((k) => !isLeaf(k) || k === root);
  // The whole expression as one kernel, which is also each node's printed size.
  const whole = printRun({ plan, types, type, workgroupSize, budget, members: membersOf(cut), spills: new Map(), stores: [] });
  if (printedSize(whole) <= budget) return [whole];
  const weightOf = (k) => whole.weights.get(k) + nodes[k].operands.filter(isLeaf).reduce((size, o) => size + whole.weights.get(o), 0);
  const runs = [];
  let run = [];
  let size = 0;
  for (const k of cut) {
    if (run.length && size + weightOf(k) > budget) runs.push(run), (run = []), (size = 0);
    run.push(k);
    size += weightOf(k);
  }
  runs.push(run);
  const runOf = new Map(runs.flatMap((r, n) => r.map((k) => [k, n])));
  const spills = new Map();
  nodes.forEach(({ operands }, k) => {
    for (const o of operands) if (!isLeaf(o) && runOf.get(o) !== runOf.get(k) && !spills.has(o)) spills.set(o, { node: o, type: plan.types[o] });
  });
  return runs.map((r) => printRun({ plan, types, type, workgroupSize, budget, members: membersOf(r), spills, stores: r.filter((k) => spills.has(k)).map((k) => spills.get(k)) }));
}
/** A printed kernel's size: its members' printed sizes, each call counted as its function inlined. */
export const printedSize = (kernel) => [...kernel.weights.values()].reduce((a, b) => a + b, 0);

// The kernel printing `members` of `plan` (nodes in order, each after the leaves it reads) and storing `stores`, or,
// with none, the root as a word of `type`; every other node it reads is read from its spill.
function printRun({ plan, types, type, workgroupSize, budget, members, spills, stores }) {
  const { nodes, types: nodeTypes } = plan;
  const m = new Module(budget);
  const params = [{ start: true }, { count: true }];
  const columns = [];
  const slot = (word) => {
    params.push(word);
    return `params[${u(params.length - 1)}]`;
  };
  const columnType = (column) => (typeof column === "string" ? types.get(column) : column.type);
  const columnLoad = (column) => {
    if (!columns.includes(column)) columns.push(column);
    const index = columns.indexOf(column);
    const length = params.findIndex((p) => p.length === column);
    const len = length >= 0 ? `params[${u(length)}]` : slot({ length: column });
    // Every column the kernel reads is in one bundle buffer, each at its base word (a params word), so a kernel binds
    // three buffers however many columns it reads.
    const base = params.findIndex((p) => p.base === column);
    const at = base >= 0 ? `params[${u(base)}]` : slot({ base: column });
    return { load: loader(m, "cols", wordsOf(columnType(column)), len, `col${index}`, at), len };
  };
  const lines = [];
  const bind = (v, t, value) => {
    lines.push(`  let ${v}: ${arr(wordsOf(t))} = ${value};`);
    return v;
  };
  // Names count within the kernel, so kernels of like nodes print the same text.
  const names = new Map(members.map((k, n) => [k, `v${n}`]));
  // Node k's value, as a word of its own type: a node of an earlier kernel is read from its spill, once.
  const valueOf = (k) => {
    if (!names.has(k)) names.set(k, bind(`p${names.size - members.length}`, nodeTypes[k], `${columnLoad(spills.get(k)).load}(i)`));
    return names.get(k);
  };
  // Node k's value as a word of `as` (no narrower than its own type).
  const operand = (k, as) => widen(m, valueOf(k), nodeTypes[k], as);
  const print = (k) => {
    const { kind, e, operands } = nodes[k];
    const t = nodeTypes[k];
    const W = wordsOf(t);
    const v = names.get(k);
    switch (kind) {
      case "constant":
        bind(v, t, words(m, BigInt(e.value) & ((1n << BigInt(elementBits(t))) - 1n), W));
        break;
      case "lane": {
        // The element index: wrapped to an integer type, a boolean's low bit, rounded to a float format.
        const index = UNSIGNED(WORD_BITS);
        if (t.float) bind(v, t, `${conversion(m, "convert", index, t)}(${arr(1)}(i))`);
        else bind(v, t, `${intType(m, asInteger(t)).canon()}(${resize(m, 1, W)}(${arr(1)}(i)))`);
        break;
      }
      case "read":
        bind(v, t, `${columnLoad(e.column).load}(i)`);
        break;
      case "readAt": {
        const { load, len } = columnLoad(e.column);
        if (e.map.gather) {
          // The index is the word the index column holds at this element (read as `read` reads it), modulo the
          // target's length; the target's loader takes it modulo again and reads zero from an empty column.
          const ix = e.map.gather.column;
          const wi = wordsOf(types.get(ix));
          const at = bind(`${v}_at`, types.get(ix), `${columnLoad(ix).load}(i)`);
          const index = wi === 1 ? `${at}[0] % max(${len}, 1u)` : `${limb(m, wi).modSmall()}(${at}, max(${len}, 1u))`;
          bind(v, t, `${load}(${index})`);
          break;
        }
        const map = e.map.affine ?? { scale: 1n, offset: e.map.rotate?.by };
        if (map.offset === undefined) throw new TypeError(`unknown index map ${JSON.stringify(Object.keys(e.map))}`);
        const scale = slot({ readAt: { column: e.column, scale: BigInt(map.scale) } });
        const offset = slot({ readAt: { column: e.column, offset: BigInt(map.offset) } });
        m.fn(
          "mulmod",
          () => `fn addmod(a: u32, b: u32, n: u32) -> u32 { if (a >= n - b) { return a - (n - b); } return a + b; }
fn mulmod(a: u32, b: u32, n: u32) -> u32 {
  var r = 0u;
  for (var k = WORD_BITS; k > 0u; k--) { r = addmod(r, r, n); if (((b >> (k - 1u)) & 1u) == 1u) { r = addmod(r, a, n); } }
  return r;
}`,
        );
        bind(v, t, `${limb(m, W).sel()}(${len} != 0u, ${load}(addmod(mulmod(${scale}, i % max(${len}, 1u), max(${len}, 1u)), ${offset}, max(${len}, 1u))), ${arr(W)}())`);
        break;
      }
      case "unary": {
        const arg = operand(operands[0], e.type);
        bind(v, t, CONVERSIONS.includes(e.op) ? `${conversion(m, e.op, e.type, e.target)}(${arg})` : `${unaryOp(m, e.op, e.type)}(${arg})`);
        break;
      }
      case "binary": {
        const [a, b] = operands.map((o) => operand(o, e.type));
        bind(v, t, `${binaryOp(m, e.op, e.type).fn}(${a}, ${b})`);
        break;
      }
      case "ternary": {
        if (e.op === "fma") {
          const [a, b, c] = operands.map((o) => operand(o, e.type));
          bind(v, t, `${fmaOp(m, e.type)}(${a}, ${b}, ${c})`);
          break;
        }
        if (e.op !== "select") throw new TypeError(`no Op3 ${e.op}`);
        // b where a is not zero, else c; a of any type.
        const [sa, sb, sc] = operands;
        const a = valueOf(sa);
        const [b, c] = [sb, sc].map((o) => operand(o, e.type));
        bind(v, t, `${limb(m, W).sel()}(!${limb(m, wordsOf(nodeTypes[sa])).isZero()}(${a}), ${b}, ${c})`);
        break;
      }
      case "table": {
        // The selector's bits as an unsigned index; out of range gives zero.
        const [selector, ...rest] = operands;
        const s = valueOf(selector);
        const candidates = rest.map((o) => operand(o, t));
        const ws = wordsOf(nodeTypes[selector]);
        const high = ws > 1 ? `${limb(m, ws).isZero()}(${limb(m, ws).shr()}(${s}, WORD_BITS))` : "true";
        lines.push(`  var ${v}: ${arr(W)};`);
        // WGSL caps a switch's selectors, so the candidates go to one switch after another, each taking as many as
        // the cap leaves beside its default; at most one matches.
        const perSwitch = SWITCH_SELECTORS - 1;
        const switches = range(0, Math.ceil(candidates.length / perSwitch))
          .map((n) => {
            const cases = candidates.slice(n * perSwitch, (n + 1) * perSwitch).map((c, k) => `case ${u(n * perSwitch + k)}: { ${v} = ${c}; }`);
            return `switch (${s}[0]) { ${cases.join(" ")} default: {} }`;
          })
          .join(" ");
        lines.push(`  if (${high}) { ${switches} }`);
        break;
      }
      default:
        throw new TypeError(`unknown expression ${kind}`);
    }
  };
  // Each member's printed size: its lines, and what the functions it calls stand for inlined.
  const weights = new Map();
  for (const k of members) {
    const from = lines.length;
    const used = m.watch(() => print(k));
    weights.set(k, [...used].reduce((size, key) => size + m.inlined(key), lines.slice(from).join("").length));
  }
  if (!stores.length) lines.push(`  ${storer(m, "out", wordsOf(type))}(i, ${operand(members.at(-1), type)});`);
  stores.forEach((spill, n) => lines.push(`  ${storer(m, "out", wordsOf(spill.type), `s${n}`, slot({ store: spill }))}(i, ${valueOf(spill.node)});`));
  const bindings = [{ name: "params", access: "read" }, { name: "cols", access: "read" }, { name: "out", access: "read_write" }];
  const wgsl = `${PRELUDE}${header(bindings)}${m.text()}\n${entry(workgroupSize, `  let i = params[0u] + gid.x;\n${lines.join("\n")}`)}\n`;
  return { wgsl, columns, params, spills: stores, weights };
}

/**
 * One level of the canonical reduction tree, in place in the pyramid buffer: element j of the next level is
 * level[2j] op level[2j+1], or level[2j] carried when it is the odd last. params: [start, count, from, from's count,
 * to], in elements.
 */
export function printLevelKernel({ op, type, workgroupSize, budget }) {
  const m = new Module(budget);
  const w = wordsOf(type);
  const combine = combiner(m, op, type);
  loader(m, "pyramid", w, null);
  storer(m, "pyramid", w);
  const body = `  let j = params[0u] + gid.x; let src = params[2u]; let count = params[3u]; let dst = params[4u];
  let a = load_pyramid(src + j * 2u);
  if (j * 2u + 1u < count) { store_pyramid(dst + j, ${combine}(a, load_pyramid(src + j * 2u + 1u))); } else { store_pyramid(dst + j, a); }`;
  const bindings = [
    { name: "params", access: "read" },
    { name: "pyramid", access: "read_write" },
  ];
  return { wgsl: `${PRELUDE}${header(bindings)}${m.text()}\n${entry(workgroupSize, body)}\n` };
}

/**
 * A scan from the pyramid: element i is the reduction of elements 0..i, the complete aligned runs given by the binary
 * digits of i+1 (rule.mjs prefixRuns), each a node of the pyramid, folded from the right. params: [start, count,
 * levels, offset of level 0, offset of level 1, ...] in elements.
 */
export function printScanKernel({ op, type, workgroupSize, budget }) {
  const m = new Module(budget);
  const w = wordsOf(type);
  const combine = combiner(m, op, type);
  loader(m, "pyramid", w, null);
  storer(m, "out", w);
  const body = `  let i = params[0u] + gid.x; let count = i + 1u;
  var acc: ${arr(w)}; var first = true;
  for (var k = 0u; k < params[2u]; k++) {
    if (((count >> k) & 1u) == 1u) {
      let node = load_pyramid(params[3u + k] + ((count & ~((2u << k) - 1u)) >> k));
      if (first) { acc = node; first = false; } else { acc = ${combine}(node, acc); }
    }
  }
  store_out(i, acc);`;
  const bindings = [
    { name: "params", access: "read" },
    { name: "pyramid", access: "read" },
    { name: "out", access: "read_write" },
  ];
  return { wgsl: `${PRELUDE}${header(bindings)}${m.text()}\n${entry(workgroupSize, body)}\n` };
}

/** A probe kernel reading the device's subgroup size into word 0. */
export const SUBGROUP_PROBE = `enable subgroups;
@group(0) @binding(0) var<storage, read_write> out: array<u32>;
@compute @workgroup_size(1)
fn main(@builtin(subgroup_size) size: u32) { out[0] = size; }
`;
