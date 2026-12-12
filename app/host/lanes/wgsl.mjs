// The WGSL printer: a lane rule's statements as WebGPU compute kernels, printed from the rule's structure.
//
// Every number in the text comes from the rule (its types, constants and ops), from the word size of WGSL's u32, from
// the WGSL spec's limits or from the workgroup size the host read from its device. Nothing is parsed: each expression
// node becomes one `let`, in a kernel with the nodes fused with it (printExpressionKernels), and each op a function
// printed for its type, once per module.
//
// Representation. A column is a storage buffer of u32 words; an element of b bits takes ceil(b/32) words (its limbs,
// least significant first), with every bit above b zero: the canonical bytes of rule.mjs, regrouped into words. In a
// kernel a value of W words is held in one of two ways, decided per width (Module): an `array<u32, W>`, or, when
// arrays of W words would break the WGSL spec's limits (2047 elements in an array constructor, 8192 bytes of
// variables in one function), a word offset into the invocation's region of a `scratch` storage buffer. Every helper
// is printed once against that choice: it reads and writes "word k of value v" (Module.word), declares its variables,
// takes its destinations and returns through a Frame, so one printer gives both. Integers of any bit count are limb
// arithmetic (carry chains, schoolbook products, bitwise long division) cut back to their bits; a signed integer's
// bits are read as two's complement only where Ops.lex.tex says signedness counts. A word narrower than the type an
// op reads it as is zero-extended, as the rule language's registers hold words, not types. Floats are soft-float over
// the same limbs: WGSL's own f32 may flush subnormals and its division and square root are not correctly rounded, so
// every float format (binary32, binary64 or any exponent and fraction) is integer code that rounds to nearest-even,
// keeps subnormals and gives the canonical NaN: the semantics of lanes/src/Ops.lex.tex and core/src/Float.lex.tex,
// which are the authority.
//
// Kernels. The host binds `strip` (read: the strip's first element index and element count), `params` (read: the
// kernel's words for its phase), the columns an expression reads (read) and one output (read_write), in that order, as
// `@group(0) @binding(i) var<storage, ...>`, then `scratch` (read_write) when a kernel holds values there, and sets
// `override invocations` to the invocations it dispatched. The shape is prism-code's WebGPU bridge (src/webgpu.mjs), so its rules admit every plan printed
// here.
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
// The WGSL spec's Limits: the elements an array constructor may take, the bytes the variables declared in one
// function may take together, and the case selectors a switch may hold, its default among them.
const ARRAY_ELEMENTS = 2047;
const FUNCTION_BYTES = 8192;
const SWITCH_SELECTORS = 1023;
const BYTES_PER_WORD = WORD_BITS / BITS_PER_BYTE;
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
const name = (type) => typeKey(type).split(".").join("_");
const range = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, n) => from + n);
const isWidth = (kind) => typeof kind === "number";
// A value as w words: an array constructor, or in scratch a function of the module setting each word, printed once
// for each value.
const words = (m, value, w) => {
  const out = [];
  const wordMask = (1n << BigInt(WORD_BITS)) - 1n;
  for (let k = 0, v = BigInt(value); k < w; k++, v >>= BigInt(WORD_BITS)) out.push(v & wordMask);
  if (!m.inScratch(w)) return `${arr(w)}(${out.map(u).join(", ")})`;
  const key = `${w}:${out.join(",")}`;
  if (!m.literals.has(key)) m.literals.set(key, `literal${m.literals.size}_w${w}`);
  const f = m.literals.get(key);
  m.def(f, { result: w }, (F) => `${F.out("r")} ${out.map((word, k) => (word ? `${m.word(w, "r", u(k))} = ${u(word)};` : "")).join(" ")} ${F.ret("r")}`);
  return m.call(f);
};
// A loop of the module's over k from `from` up to `to` (or down from `to` - 1): `body` is given the index as WGSL text.
// It is printed unrolled, each index a literal, when that text is within the module's budget (a WGSL compiler unrolls
// the loops of the functions it inlines, at a cost that grows faster than the text), and as a loop past it. A loop
// over words in scratch stays a loop: unrolled, they would be memory still, and only the text would grow.
// `unrolled` and `looped` print the two.
const unrolledOr = (m, unrolled, looped, counters = 1) => {
  const before = m.scratchWords;
  const text = unrolled();
  if (m.scratchWords === before && text.length <= m.budget) return text;
  m.current.varBytes += counters * BYTES_PER_WORD;
  return looped();
};
const each = (m, from, to, body) =>
  unrolledOr(
    m,
    () => range(from, to).map((k) => body(u(k))).join(" "),
    () => `for (var k = ${u(from)}; k < ${u(to)}; k++) { ${body("k")} }`,
  );
const eachDown = (m, from, to, body) =>
  unrolledOr(
    m,
    () =>
      range(from, to)
        .reverse()
        .map((k) => body(u(k)))
        .join(" "),
    () => `for (var k = ${u(to)}; k > ${u(from)}; k--) { ${body("(k - 1u)")} }`,
  );

/**
 * A function being printed: its scratch slots (words past `sp`, the stack pointer it is given), the functions it calls
 * with a stack, the bytes of its variables, its result's destinations and its result variables.
 */
class Frame {
  constructor(m, key) {
    this.m = m;
    this.key = key;
    this.slots = 0;
    this.sp = false;
    this.callees = new Set();
    this.varBytes = 0;
    this.widths = new Set();
    this.result = null;
    this.dsts = [];
    this.outs = new Map();
  }
  // w words of the frame, as an offset.
  slot(w) {
    const at = this.slots;
    this.slots += w;
    this.sp = true;
    return `(sp + ${u(at)})`;
  }
  // A scalar variable (u32, i32 or bool: one word).
  scalar(varName, init) {
    this.varBytes += BYTES_PER_WORD;
    return `var ${varName} = ${init};`;
  }
  // In scratch, a slot named `varName` holding zero or `init`.
  fill(varName, w, init) {
    const m = this.m;
    return init === null ? `${m.call(m.zeroFn(w), varName)};` : `${m.call(m.copyFn(w), init, varName)};`;
  }
  // A variable of w words, zero or `init`.
  local(varName, w, init = null) {
    if (this.m.inScratch(w)) return `let ${varName} = ${this.slot(w)}; ${this.fill(varName, w, init)}`;
    this.varBytes += w * BYTES_PER_WORD;
    this.widths.add(w);
    return init === null ? `var ${varName}: ${arr(w)};` : `var ${varName} = ${init};`;
  }
  // A variable's whole value replaced.
  set(varName, w, expr) {
    return this.m.inScratch(w) ? `${this.m.call(this.m.copyFn(w), expr, varName)};` : `${varName} = ${expr};`;
  }
  // A value kept as it is now, though variables it was read from change.
  snapshot(varName, w, expr) {
    return this.m.inScratch(w) ? this.local(varName, w, expr) : `let ${varName} = ${expr};`;
  }
  // The variable the result (or its field `field`) is built in: in scratch, the destination itself.
  out(varName, init = null, field = null) {
    const w = field === null ? this.result : this.result.fields.find(([f]) => f === field)[1];
    if (!this.m.inScratch(w)) return this.local(varName, w, init);
    this.outs.set(varName, field);
    return `let ${varName} = ${field === null ? "dst" : `dst_${field}`}; ${this.fill(varName, w, init)}`;
  }
  // The result variable of a function that writes every word of it: in scratch, the destination as it is.
  whole(varName) {
    if (!this.m.inScratch(this.result)) return this.local(varName, this.result);
    this.outs.set(varName, null);
    return `let ${varName} = dst;`;
  }
  ret(expr) {
    const kind = this.result;
    if (!isWidth(kind) || !this.m.inScratch(kind)) return `return ${expr};`;
    if (this.outs.get(expr) === null) return "return dst;";
    return `return ${this.m.call(this.m.copyFn(kind), expr, "dst")};`;
  }
  // A struct result, given each field's value.
  retFields(values) {
    const { name: struct, fields } = this.result;
    const args = fields.map(([f, kind]) => {
      const value = values[f];
      if (!isWidth(kind) || !this.m.inScratch(kind)) return value;
      return this.outs.get(value) === f ? `dst_${f}` : this.m.call(this.m.copyFn(kind), value, `dst_${f}`);
    });
    return `return ${struct}(${args.join(", ")});`;
  }
}

/**
 * A module under construction: functions by name, each printed once, in the order first asked for, and the way it
 * holds values of each width. A width is held in scratch past the constructor's elements, when `scratch` names it (a
 * function's variables of it broke the spec's bytes, printRun), or for every width when `scratch` is "all".
 */
class Module {
  // `budget`: the printed size past which a limb loop stays a loop (each).
  constructor({ budget = Infinity, scratch = new Set() } = {}) {
    this.budget = budget;
    this.scratch = scratch;
    this.parts = new Map();
    // Constants printed as functions (words), by value.
    this.literals = new Map();
    // The functions each function asks for, its inlined size and its frame.
    this.calls = new Map();
    this.sizes = new Map();
    this.frames = new Map();
    this.used = null;
    this.current = null;
    this.scratchy = false;
    // The words of scratch printed so far (each loop reads it).
    this.scratchWords = 0;
  }
  // The kernel's entry point, as the function being printed.
  main() {
    const F = new Frame(this, "main");
    this.frames.set("main", F);
    this.current = F;
    return F;
  }
  inScratch(w) {
    const held = w > ARRAY_ELEMENTS || this.scratch === "all" || this.scratch.has(w);
    // A kernel binds `scratch` once any value is held there.
    this.scratchy ||= held;
    return held;
  }
  // The WGSL type a value of w words is passed as.
  type(w) {
    return this.inScratch(w) ? "u32" : arr(w);
  }
  // Word K of the w-word value `v`, to read or to assign.
  word(w, v, K) {
    if (!this.inScratch(w)) return `${v}[${K}]`;
    this.scratchWords++;
    return `scratch[${v} + ${K}]`;
  }
  fn(key, build) {
    this.used?.add(key);
    if (!this.parts.has(key)) {
      this.parts.set(key, "");
      const F = new Frame(this, key);
      this.frames.set(key, F);
      const outer = this.current;
      this.current = F;
      this.calls.set(key, this.watch(() => this.parts.set(key, build(F))));
      this.current = outer;
    }
    return key;
  }
  // A function whose params and result are [name, kind]s, a kind being a width (a value of that many words) or a WGSL
  // type; the result is a kind, a struct { name, fields }, or null. A result held in scratch is written to the
  // destinations its caller passes; a function with slots is passed a stack.
  def(key, { params = [], result = null }, body) {
    return this.fn(key, (F) => {
      F.result = result;
      const kinds = result === null ? [] : (result.fields ?? [[null, result]]);
      const dsts = kinds.filter(([, kind]) => isWidth(kind) && this.inScratch(kind));
      F.dsts = dsts.map(([, w]) => w);
      const text = body(F);
      const typeText = (kind) => (isWidth(kind) ? this.type(kind) : kind);
      const declared = [...params.map(([n, kind]) => `${n}: ${typeText(kind)}`), ...dsts.map(([f]) => `${f === null ? "dst" : `dst_${f}`}: u32`), ...(F.sp ? ["sp: u32"] : [])];
      const struct = result?.fields ? `struct ${result.name} { ${result.fields.map(([f, kind]) => `${f}: ${typeText(kind)}`).join(", ")} }\n` : "";
      const returns = result === null ? "" : ` -> ${result.fields ? result.name : typeText(result)}`;
      return `${struct}fn ${key}(${declared.join(", ")})${returns} {\n  ${text}\n}${F.sp ? `\nconst slots_${key}: u32 = ${u(F.slots)};` : ""}`;
    });
  }
  // A call from the function being printed: a slot of its frame for each destination, and its stack past its slots.
  call(key, ...args) {
    this.used?.add(key);
    const callee = this.frames.get(key);
    const F = this.current;
    const extra = callee.dsts.map((w) => F.slot(w));
    if (callee.sp) {
      F.sp = true;
      F.callees.add(key);
      extra.push(`(sp + slots_${F.key})`);
    }
    return `${key}(${[...args, ...extra].join(", ")})`;
  }
  // The words a call of `key` needs past its stack pointer: its slots and its deepest callee's.
  frameOf(key) {
    const F = this.frames.get(key);
    return F.slots + [...F.callees].reduce((most, c) => Math.max(most, this.frameOf(c)), 0);
  }
  // The widths to hold in scratch for every function's variables to fit the spec: the widest array each function
  // past the bytes declares.
  overflowing() {
    const widths = new Set();
    for (const F of this.frames.values()) {
      if (F.varBytes <= FUNCTION_BYTES) continue;
      if (!F.widths.size) throw new RangeError(`webgpu: ${F.key} declares more than ${FUNCTION_BYTES} bytes of scalar variables`);
      widths.add(Math.max(...F.widths));
    }
    return widths;
  }
  copyFn(w) {
    return this.fn(`copy_w${w}`, () => `fn copy_w${w}(a: u32, r: u32) -> u32 { ${each(this, 0, w, (K) => `${this.word(w, "r", K)} = ${this.word(w, "a", K)};`)} return r; }`);
  }
  zeroFn(w) {
    return this.fn(`zero_w${w}`, () => `fn zero_w${w}(r: u32) -> u32 { ${each(this, 0, w, (K) => `${this.word(w, "r", K)} = 0u;`)} return r; }`);
  }
  // The value zero of w words.
  zero(w) {
    return this.inScratch(w) ? this.call(this.zeroFn(w), this.current.slot(w)) : `${arr(w)}()`;
  }
  // A one-word value from a u32.
  single(expr) {
    if (!this.inScratch(1)) return `${arr(1)}(${expr})`;
    const f = this.def("word_w1", { params: [["v", "u32"]], result: 1 }, (F) => `${F.out("r")} ${this.word(1, "r", "0u")} = v; ${F.ret("r")}`);
    return this.call(f, expr);
  }
  // The characters a call of `key` stands for once a compiler inlines it: its text and, once each, what it calls.
  inlined(key) {
    if (!this.sizes.has(key)) {
      this.sizes.set(key, 0);
      this.sizes.set(key, [...this.calls.get(key)].reduce((size, called) => size + this.inlined(called), this.parts.get(key).length));
    }
    return this.sizes.get(key);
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

// ---- Limbs: unsigned arithmetic on w-word values, modulo 2^(32w). ----

const limb = (m, w) => {
  const wd = (v, K) => m.word(w, v, K);
  const c = (key, ...args) => m.call(key, ...args);
  const two = [
    ["a", w],
    ["b", w],
  ];
  const L = {
    zero: () => m.zero(w),
    unit: () => m.def(`unit_w${w}`, { result: w }, (F) => `${F.out("r")} ${wd("r", "0u")} = 1u; ${F.ret("r")}`),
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
      m.def(
        `add_w${w}`,
        { params: two, result: w },
        (F) => `${F.whole("r")} ${F.scalar("c", "0u")}
  ${each(m, 0, w, (K) => `{ let s = ${wd("a", K)} + ${wd("b", K)}; let t = s + c; c = select(0u, 1u, s < ${wd("a", K)}) | select(0u, 1u, t < s); ${wd("r", K)} = t; }`)}
  ${F.ret("r")}`,
      ),
    sub: () =>
      m.def(
        `sub_w${w}`,
        { params: two, result: w },
        (F) => `${F.whole("r")} ${F.scalar("c", "0u")}
  ${each(m, 0, w, (K) => `{ let s = ${wd("a", K)} - ${wd("b", K)}; ${wd("r", K)} = s - c; c = select(0u, 1u, ${wd("a", K)} < ${wd("b", K)}) | select(0u, 1u, s < c); }`)}
  ${F.ret("r")}`,
      ),
    mul: () => {
      const mul32 = L.mul32();
      return m.def(`mul_w${w}`, { params: two, result: w }, (F) => {
        // Word j of a times word k of b, added at word at with the carry.
        const product = (j, k, at) =>
          `{ let p = ${c(mul32, wd("a", j), wd("b", k))}; let s = ${wd("r", at)} + p.x; let t = s + c; c = p.y + select(0u, 1u, s < p.x) + select(0u, 1u, t < s); ${wd("r", at)} = t; }`;
        return `${F.out("r")} ${F.scalar("c", "0u")}
  ${unrolledOr(
    m,
    () => range(0, w)
      .map((j) => `c = 0u; ${range(0, w - j).map((k) => product(u(j), u(k), u(j + k))).join(" ")}`)
      .join(" "),
    () => `for (var j = 0u; j < ${u(w)}; j++) { c = 0u; for (var k = 0u; j + k < ${u(w)}; k++) { ${product("j", "k", "(j + k)")} } }`,
    ["j", "k"].length,
  )}
  ${F.ret("r")}`;
      });
    },
    bitwise: (op, sym) => m.def(`${op}_w${w}`, { params: two, result: w }, (F) => `${F.whole("r")} ${each(m, 0, w, (K) => `${wd("r", K)} = ${wd("a", K)} ${sym} ${wd("b", K)};`)} ${F.ret("r")}`),
    and: () => L.bitwise("and", "&"),
    or: () => L.bitwise("or", "|"),
    xor: () => L.bitwise("xor", "^"),
    not: () => m.def(`not_w${w}`, { params: [["a", w]], result: w }, (F) => `${F.whole("r")} ${each(m, 0, w, (K) => `${wd("r", K)} = ~${wd("a", K)};`)} ${F.ret("r")}`),
    lt: () =>
      m.def(
        `lt_w${w}`,
        { params: two, result: "bool" },
        () => `${eachDown(m, 0, w, (K) => `if (${wd("a", K)} != ${wd("b", K)}) { return ${wd("a", K)} < ${wd("b", K)}; }`)}
  return false;`,
      ),
    eq: () => m.def(`eq_w${w}`, { params: two, result: "bool" }, () => `${each(m, 0, w, (K) => `if (${wd("a", K)} != ${wd("b", K)}) { return false; }`)} return true;`),
    isZero: () => m.def(`iszero_w${w}`, { params: [["a", w]], result: "bool" }, () => `${each(m, 0, w, (K) => `if (${wd("a", K)} != 0u) { return false; }`)} return true;`),
    // Shifts by any amount: past the last limb gives zero.
    shl: () =>
      m.def(
        `shl_w${w}`,
        { params: [["a", w], ["n", "u32"]], result: w },
        (F) => `${F.out("r")} let q = n / WORD_BITS; let s = n % WORD_BITS;
  ${each(m, 0, w, (K) => `if (${K} >= q) { ${wd("r", K)} = ${wd("a", `${K} - q`)} << s; if (s != 0u && ${K} > q) { ${wd("r", K)} = ${wd("r", K)} | (${wd("a", `${K} - q - 1u`)} >> (WORD_BITS - s)); } }`)}
  ${F.ret("r")}`,
      ),
    shr: () =>
      m.def(
        `shr_w${w}`,
        { params: [["a", w], ["n", "u32"]], result: w },
        (F) => `${F.out("r")} let q = n / WORD_BITS; let s = n % WORD_BITS;
  ${each(m, 0, w, (K) => `if (q < ${u(w)} - ${K}) { ${wd("r", K)} = ${wd("a", `${K} + q`)} >> s; if (s != 0u && q + 1u < ${u(w)} - ${K}) { ${wd("r", K)} = ${wd("r", K)} | (${wd("a", `${K} + q + 1u`)} << (WORD_BITS - s)); } }`)}
  ${F.ret("r")}`,
      ),
    bit: () =>
      m.def(`bit_w${w}`, { params: [["a", w], ["n", "u32"]], result: "u32" }, () => `let q = n / WORD_BITS; if (q >= ${u(w)}) { return 0u; } return (${wd("a", "q")} >> (n % WORD_BITS)) & 1u;`),
    setBit: () =>
      m.def(
        `setbit_w${w}`,
        { params: [["a", w], ["n", "u32"]], result: w },
        (F) => `${F.out("r", "a")} let q = n / WORD_BITS; if (q < ${u(w)}) { ${wd("r", "q")} = ${wd("r", "q")} | (1u << (n % WORD_BITS)); } ${F.ret("r")}`,
      ),
    // Any bit below position n.
    sticky: () =>
      m.def(
        `sticky_w${w}`,
        { params: [["a", w], ["n", "u32"]], result: "bool" },
        () => `${each(m, 0, w, (K) => `if (${K} * WORD_BITS < n) { let lo = n - ${K} * WORD_BITS; if (select(${wd("a", K)}, ${wd("a", K)} & ((1u << lo) - 1u), lo < WORD_BITS) != 0u) { return true; } }`)}
  return false;`,
      ),
    // The bits below position n, set.
    lowMask: () =>
      m.def(
        `lowmask_w${w}`,
        { params: [["n", "u32"]], result: w },
        (F) => `${F.out("r")}
  ${each(m, 0, w, (K) => `if (n >= (${K} + 1u) * WORD_BITS) { ${wd("r", K)} = ALL_ONES; } else if (n > ${K} * WORD_BITS) { ${wd("r", K)} = (1u << (n - ${K} * WORD_BITS)) - 1u; }`)}
  ${F.ret("r")}`,
      ),
    // Or a value of up to one word in at bit position n.
    orBits: () =>
      m.def(
        `orbits_w${w}`,
        { params: [["a", w], ["n", "u32"], ["v", "u32"]], result: w },
        (F) => `${F.out("r", "a")} let q = n / WORD_BITS; let s = n % WORD_BITS;
  if (q < ${u(w)}) { ${wd("r", "q")} = ${wd("r", "q")} | (v << s); }
  if (s != 0u && q + 1u < ${u(w)}) { ${wd("r", "q + 1u")} = ${wd("r", "q + 1u")} | (v >> (WORD_BITS - s)); }
  ${F.ret("r")}`,
      ),
    // The index of the highest set bit, or -1 for zero.
    msb: () =>
      m.def(
        `msb_w${w}`,
        { params: [["a", w]], result: "i32" },
        () => `${eachDown(m, 0, w, (K) => `if (${wd("a", K)} != 0u) { return i32(${K} * WORD_BITS + firstLeadingBit(${wd("a", K)})); }`)}
  return -1i;`,
      ),
    lsb: () =>
      m.def(
        `lsb_w${w}`,
        { params: [["a", w]], result: "i32" },
        () => `${each(m, 0, w, (K) => `if (${wd("a", K)} != 0u) { return i32(${K} * WORD_BITS + countTrailingZeros(${wd("a", K)})); }`)}
  return -1i;`,
      ),
    popcount: () => m.def(`popcount_w${w}`, { params: [["a", w]], result: "u32" }, (F) => `${F.scalar("c", "0u")} ${each(m, 0, w, (K) => `c = c + countOneBits(${wd("a", K)});`)} return c;`),
    // Shift right, ORing every bit shifted out into the lowest bit.
    shrJam: () => {
      const shr = L.shr();
      const sticky = L.sticky();
      return m.def(
        `shrjam_w${w}`,
        { params: [["a", w], ["n", "u32"]], result: w },
        (F) => `${F.out("r", c(shr, "a", "n"))} if (${c(sticky, "a", "n")}) { ${wd("r", "0u")} = ${wd("r", "0u")} | 1u; } ${F.ret("r")}`,
      );
    },
    // Restoring division, one dividend bit at a time; a remainder that shifts out of the top is still above b.
    divmod: () => {
      const [msb, shl, bit, lt, sub, setBit] = [L.msb(), L.shl(), L.bit(), L.lt(), L.sub(), L.setBit()];
      return m.def(
        `divmod_w${w}`,
        { params: two, result: { name: `DivMod_w${w}`, fields: [["q", w], ["r", w]] } },
        (F) => `${F.out("q", null, "q")} ${F.out("r", null, "r")}
  for (${F.scalar("n", c(msb, "a"))} n >= 0i; n--) {
    let over = ${wd("r", u(w - 1))} >> (WORD_BITS - 1u);
    ${F.set("r", w, c(shl, "r", "1u"))} ${wd("r", "0u")} = ${wd("r", "0u")} | ${c(bit, "a", "u32(n)")};
    if (over == 1u || !${c(lt, "r", "b")}) { ${F.set("r", w, c(sub, "r", "b"))} ${F.set("q", w, c(setBit, "q", "u32(n)"))} }
  }
  ${F.retFields({ q: "q", r: "r" })}`,
      );
    },
    // Digit-by-digit integer square root and its remainder.
    isqrt: () => {
      const [msb, shl, shr, add, sub, lt, unit] = [L.msb(), L.shl(), L.shr(), L.add(), L.sub(), L.lt(), L.unit()];
      return m.def(
        `isqrt_w${w}`,
        { params: [["a", w]], result: { name: `Sqrt_w${w}`, fields: [["s", w], ["r", w]] } },
        (F) => `${F.out("rem", "a", "r")} ${F.out("res", null, "s")}
  let top = ${c(msb, "a")};
  if (top < 0i) { ${F.retFields({ s: "res", r: "rem" })} }
  ${F.scalar("at", "u32(top) & ~1u")}
  ${F.local("one", w, c(shl, c(unit), "at"))}
  loop {
    let t = ${c(add, "res", "one")};
    if (!${c(lt, "rem", "t")}) { ${F.set("rem", w, c(sub, "rem", "t"))} ${F.set("res", w, c(add, c(shr, "res", "1u"), "one"))} } else { ${F.set("res", w, c(shr, "res", "1u"))} }
    if (at < ${u(ROOT_STEP)}) { break; }
    at = at - ${u(ROOT_STEP)}; ${F.set("one", w, c(shr, "one", u(ROOT_STEP)))}
  }
  ${F.retFields({ s: "res", r: "rem" })}`,
      );
    },
    // The value modulo a nonzero one-word m, one bit at a time from the top.
    modSmall: () =>
      m.def(
        `modsmall_w${w}`,
        { params: [["a", w], ["m", "u32"]], result: "u32" },
        (F) => `${F.scalar("r", "0u")}
  for (${F.scalar("n", u(w * WORD_BITS))} n > 0u; n--) { r = (r << 1u) | ((${wd("a", "(n - 1u) / WORD_BITS")} >> ((n - 1u) % WORD_BITS)) & 1u); if (r >= m) { r = r - m; } }
  return r;`,
      ),
    sel: () => m.def(`sel_w${w}`, { params: [["c", "bool"], ...two], result: w }, (F) => `if (c) { ${F.ret("a")} } ${F.ret("b")}`),
  };
  return L;
};
const resize = (m, from, to) =>
  m.def(`resize_w${from}_w${to}`, { params: [["a", from]], result: to }, (F) => `${F.out("r")} ${each(m, 0, Math.min(from, to), (K) => `${m.word(to, "r", K)} = ${m.word(from, "a", K)};`)} ${F.ret("r")}`);
// A truth as a boolean word.
const truthOf = (m, cond) => m.single(`select(0u, 1u, ${cond})`);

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
  const L = limb(m, w);
  const k = name(type);
  const wd = (v, K) => m.word(w, v, K);
  const c = (key, ...args) => m.call(key, ...args);
  const topBits = bits - (w - 1) * WORD_BITS;
  const one = [["a", w]];
  const T = {
    w,
    bits,
    signed,
    canon: () =>
      m.def(
        `canon_${k}`,
        { params: one, result: w },
        (F) => `${F.out("r", "a")} ${topBits < WORD_BITS ? `${wd("r", u(w - 1))} = ${wd("r", u(w - 1))} & (ALL_ONES >> ${u(WORD_BITS - topBits)});` : ""} ${F.ret("r")}`,
      ),
    isNeg: () => {
      const bit = L.bit();
      return m.def(`isneg_${k}`, { params: one, result: "bool" }, () => `return ${c(bit, "a", u(bits - 1))} == 1u;`);
    },
    neg: () => {
      const [canon, sub] = [T.canon(), L.sub()];
      return m.def(`ineg_${k}`, { params: one, result: w }, (F) => F.ret(c(canon, c(sub, L.zero(), "a"))));
    },
    // The order of the bits: unsigned, or two's complement by flipping the sign bit.
    lt: () => {
      const lt = L.lt();
      if (!signed) return m.def(`ord_${k}`, { params: [...one, ["b", w]], result: "bool" }, () => `return ${c(lt, "a", "b")};`);
      const [orBits, xor] = [L.orBits(), L.xor()];
      return m.def(`ord_${k}`, { params: [...one, ["b", w]], result: "bool" }, () => `let s = ${c(orBits, L.zero(), u(bits - 1), "1u")}; return ${c(lt, c(xor, "a", "s"), c(xor, "b", "s"))};`);
    },
    // The amount of a shift: b's bits read unsigned, modulo the bit count (Ops::amountOf).
    amount: () => {
      const modSmall = w === 1 ? null : L.modSmall();
      return m.def(`amount_${k}`, { params: [["b", w]], result: "u32" }, () => (w === 1 ? `return ${wd("b", "0u")} % ${u(bits)};` : `return ${c(modSmall, "b", u(bits))};`));
    },
    // The magnitude of a two's complement value, as its unsigned bits (MIN gives 2^(bits-1)).
    mag: () => {
      const [isNeg, neg] = [T.isNeg(), T.neg()];
      return m.def(`mag_${k}`, { params: one, result: w }, (F) => `if (${c(isNeg, "a")}) { ${F.ret(c(neg, "a"))} } ${F.ret("a")}`);
    },
    allOnes: () => {
      const canon = T.canon();
      return m.def(`ones_${k}`, { result: w }, (F) => `${F.local("r", w)} ${each(m, 0, w, (K) => `${wd("r", K)} = ALL_ONES;`)} ${F.ret(c(canon, "r"))}`);
    },
    count: (expr) => c(m.def(`count_${k}`, { params: [["n", "u32"]], result: w }, (F) => `${F.out("r")} ${wd("r", "0u")} = n; ${F.ret("r")}`), expr),
  };
  return T;
}

function intBinary(m, op, type) {
  const T = intType(m, type);
  const { w, bits, signed } = T;
  const L = limb(m, w);
  const k = name(type);
  const c = (key, ...args) => m.call(key, ...args);
  const f = `${op}_${k}`;
  const params = [
    ["a", w],
    ["b", w],
  ];
  const body = {
    add: () => {
      const [canon, add] = [T.canon(), L.add()];
      return (F) => F.ret(c(canon, c(add, "a", "b")));
    },
    sub: () => {
      const [canon, sub] = [T.canon(), L.sub()];
      return (F) => F.ret(c(canon, c(sub, "a", "b")));
    },
    mul: () => {
      const [canon, mul] = [T.canon(), L.mul()];
      return (F) => F.ret(c(canon, c(mul, "a", "b")));
    },
    and: () => ((g) => (F) => F.ret(c(g, "a", "b")))(L.and()),
    or: () => ((g) => (F) => F.ret(c(g, "a", "b")))(L.or()),
    xor: () => ((g) => (F) => F.ret(c(g, "a", "b")))(L.xor()),
    // RISC-V V's total division: x/0 is all ones, x rem 0 is x, truncating, MIN/-1 = MIN.
    div: () => {
      const [isZero, divmod, ones] = [L.isZero(), L.divmod(), T.allOnes()];
      if (!signed) return (F) => `if (${c(isZero, "b")}) { ${F.ret(c(ones))} } ${F.ret(`${c(divmod, "a", "b")}.q`)}`;
      const [mag, isNeg, neg] = [T.mag(), T.isNeg(), T.neg()];
      return (F) => `if (${c(isZero, "b")}) { ${F.ret(c(ones))} }
  let q = ${c(divmod, c(mag, "a"), c(mag, "b"))}.q;
  if (${c(isNeg, "a")} != ${c(isNeg, "b")}) { ${F.ret(c(neg, "q"))} } ${F.ret("q")}`;
    },
    rem: () => {
      const [isZero, divmod] = [L.isZero(), L.divmod()];
      if (!signed) return (F) => `if (${c(isZero, "b")}) { ${F.ret("a")} } ${F.ret(`${c(divmod, "a", "b")}.r`)}`;
      const [mag, isNeg, neg] = [T.mag(), T.isNeg(), T.neg()];
      return (F) => `if (${c(isZero, "b")}) { ${F.ret("a")} }
  let r = ${c(divmod, c(mag, "a"), c(mag, "b"))}.r;
  if (${c(isNeg, "a")}) { ${F.ret(c(neg, "r"))} } ${F.ret("r")}`;
    },
    shl: () => {
      const [amount, canon, shl] = [T.amount(), T.canon(), L.shl()];
      return (F) => F.ret(c(canon, c(shl, "a", c(amount, "b"))));
    },
    shr: () => {
      const [amount, shr] = [T.amount(), L.shr()];
      if (!signed) return (F) => F.ret(c(shr, "a", c(amount, "b")));
      const [isNeg, ones, shl, or, canon] = [T.isNeg(), T.allOnes(), L.shl(), L.or(), T.canon()];
      return (F) => `let n = ${c(amount, "b")}; let r = ${c(shr, "a", "n")};
  if (${c(isNeg, "a")}) { ${F.ret(c(canon, c(or, "r", c(shl, c(ones), `${u(bits)} - n`))))} } ${F.ret("r")}`;
    },
    rotl: () => {
      const [amount, canon, shl, shr, or] = [T.amount(), T.canon(), L.shl(), L.shr(), L.or()];
      return (F) => `let n = ${c(amount, "b")}; if (n == 0u) { ${F.ret("a")} } ${F.ret(c(canon, c(or, c(shl, "a", "n"), c(shr, "a", `${u(bits)} - n`))))}`;
    },
    rotr: () => {
      const [amount, canon, shl, shr, or] = [T.amount(), T.canon(), L.shl(), L.shr(), L.or()];
      return (F) => `let n = ${c(amount, "b")}; if (n == 0u) { ${F.ret("a")} } ${F.ret(c(canon, c(or, c(shr, "a", "n"), c(shl, "a", `${u(bits)} - n`))))}`;
    },
    min: () => ((ord) => (F) => `if (${c(ord, "b", "a")}) { ${F.ret("b")} } ${F.ret("a")}`)(T.lt()),
    max: () => ((ord) => (F) => `if (${c(ord, "a", "b")}) { ${F.ret("b")} } ${F.ret("a")}`)(T.lt()),
    copySign: () => (F) => F.ret("a"),
    // base^exp modulo 2^bits by square-and-multiply over the exponent's bits (Ops::powerBits).
    pow: () => {
      const [canon, mul, bit, unit] = [T.canon(), L.mul(), L.bit(), L.unit()];
      return (F) => `${F.local("base", w, "a")} ${F.local("acc", w, c(unit))}
  for (${F.scalar("k", "0u")} k < ${u(bits)}; k++) { if (${c(bit, "b", "k")} == 1u) { ${F.set("acc", w, c(canon, c(mul, "acc", "base")))} } ${F.set("base", w, c(canon, c(mul, "base", "base")))} }
  ${F.ret("acc")}`;
    },
    // -1 (all ones), 0 or 1 in the operand's type.
    cmp: () => {
      const [eq, ord, ones, unit] = [L.eq(), T.lt(), T.allOnes(), L.unit()];
      return (F) => `if (${c(eq, "a", "b")}) { ${F.ret(L.zero())} } if (${c(ord, "a", "b")}) { ${F.ret(c(ones))} } ${F.ret(c(unit))}`;
    },
  }[op];
  if (body) {
    const print = body();
    return { fn: m.def(f, { params, result: w }, (F) => print(F)), result: type };
  }
  // Truths: a boolean.
  const [eq, ord] = [L.eq(), T.lt()];
  const flag = (F, cond) => F.ret(truthOf(m, cond));
  const truth = {
    eq: () => (F) => flag(F, c(eq, "a", "b")),
    ne: () => (F) => flag(F, `!${c(eq, "a", "b")}`),
    lt: () => (F) => flag(F, c(ord, "a", "b")),
    le: () => (F) => flag(F, `!${c(ord, "b", "a")}`),
    gt: () => (F) => flag(F, c(ord, "b", "a")),
    ge: () => (F) => flag(F, `!${c(ord, "a", "b")}`),
    addOverflows: () => {
      const [canon, add, lt] = [T.canon(), L.add(), L.lt()];
      if (!signed) return (F) => flag(F, c(lt, c(canon, c(add, "a", "b")), "a"));
      const isNeg = T.isNeg();
      return (F) => `let s = ${c(canon, c(add, "a", "b"))}; ${flag(F, `${c(isNeg, "a")} == ${c(isNeg, "b")} && ${c(isNeg, "s")} != ${c(isNeg, "a")}`)}`;
    },
    subOverflows: () => {
      if (!signed) return ((lt) => (F) => flag(F, c(lt, "a", "b")))(L.lt());
      const [canon, sub, isNeg] = [T.canon(), L.sub(), T.isNeg()];
      return (F) => `let s = ${c(canon, c(sub, "a", "b"))}; ${flag(F, `${c(isNeg, "a")} != ${c(isNeg, "b")} && ${c(isNeg, "s")} != ${c(isNeg, "a")}`)}`;
    },
    // The whole product at twice the words, against the type's range.
    mulOverflows: () => {
      const w2 = w * OPERANDS;
      const W2 = limb(m, w2);
      const [mul, shr, isZero, lt] = [W2.mul(), W2.shr(), W2.isZero(), W2.lt()];
      const up = resize(m, w, w2);
      if (!signed) return (F) => flag(F, `!${c(isZero, c(shr, c(mul, c(up, "a"), c(up, "b")), u(bits)))}`);
      const [mag, isNeg] = [T.mag(), T.isNeg()];
      return (F) => `let p = ${c(mul, c(up, c(mag, "a")), c(up, c(mag, "b")))}; let lim = ${words(m, 1n << BigInt(bits - 1), w2)};
  if (${c(isNeg, "a")} != ${c(isNeg, "b")}) { ${flag(F, c(lt, "lim", "p"))} } ${flag(F, `!${c(lt, "p", "lim")}`)}`;
    },
  }[op];
  if (!truth) throw new TypeError(`no Op2 ${op}`);
  const print = truth();
  return { fn: m.def(f, { params, result: 1 }, (F) => print(F)), result: BOOLEAN };
}

function intUnary(m, op, type) {
  const T = intType(m, type);
  const { w, bits, signed } = T;
  const L = limb(m, w);
  const k = name(type);
  const wd = (v, K) => m.word(w, v, K);
  const c = (key, ...args) => m.call(key, ...args);
  const f = `${op}_${k}`;
  const bytes = Math.ceil(bits / BITS_PER_BYTE);
  const itself = () => (F) => F.ret("a");
  const body = {
    not: () => ((canon, not) => (F) => F.ret(c(canon, c(not, "a"))))(T.canon(), L.not()),
    neg: () => ((neg) => (F) => F.ret(c(neg, "a")))(T.neg()),
    succ: () => ((canon, add, unit) => (F) => F.ret(c(canon, c(add, "a", c(unit)))))(T.canon(), L.add(), L.unit()),
    pred: () => ((canon, sub, unit) => (F) => F.ret(c(canon, c(sub, "a", c(unit)))))(T.canon(), L.sub(), L.unit()),
    // abs reads two's complement only when signed (Ops::intUnary).
    abs: () => (signed ? ((mag) => (F) => F.ret(c(mag, "a")))(T.mag()) : itself()),
    popcount: () => ((popcount) => (F) => F.ret(T.count(c(popcount, "a"))))(L.popcount()),
    leadingZeros: () => ((msb) => (F) => F.ret(T.count(`u32(${i(bits - 1)} - ${c(msb, "a")})`)))(L.msb()),
    trailingZeros: () => ((lsb) => (F) => `let n = ${c(lsb, "a")}; if (n < 0i) { ${F.ret(T.count(u(bits)))} } ${F.ret(T.count("u32(n)"))}`)(L.lsb()),
    // The ceil(bits/8) bytes in reverse order, every one kept: on a width that is not whole bytes the result passes the
    // type's bits (Ops::wordUnary's reverseBytes (bytesFor bits) x 0).
    swapBytes: () => (F) =>
      `${F.out("r")}
  ${each(m, 0, bytes, (K) => `{ let j = ${u(bytes - 1)} - ${K}; ${wd("r", "j / WORD_BYTES")} = ${wd("r", "j / WORD_BYTES")} | (((${wd("a", `${K} / WORD_BYTES`)} >> ((${K} % WORD_BYTES) * BYTE_BITS)) & BYTE_MASK) << ((j % WORD_BYTES) * BYTE_BITS)); }`)}
  ${F.ret("r")}`,
    // Every word reversed, in reverse order, is the whole width reversed; the zero bits above the type end up at the
    // bottom and shift out.
    reverseBits: () =>
      ((shr) => (F) => `${F.local("r", w)} ${each(m, 0, w, (K) => `${wd("r", K)} = reverseBits(${wd("a", `${u(w - 1)} - ${K}`)});`)} ${F.ret(c(shr, "r", u(w * WORD_BITS - bits)))}`)(L.shr()),
    // On an integer these are the value itself.
    sqrt: itself,
    ceil: itself,
    floor: itself,
    trunc: itself,
    nearest: itself,
  }[op];
  if (!body) throw new TypeError(`no Op1 ${op}`);
  const print = body();
  return m.def(f, { params: [["a", w]], result: w }, (F) => print(F));
}

// ---- Floats: any IEEE 754 binary format, as integers (core/src/Float.lex.tex). ----

// Exponent arithmetic: WGSL expressions over a format's exponents. An exponent, plus or minus the significand's
// shifts, twice over in a product, is at most `bound` in magnitude; where that fits an i32 the arithmetic is i32, and
// past it two's complement over u32 limbs wide enough for it, so any exponent width runs. `kind` is what a function
// takes or returns one as (Module.def); local, set and snapshot declare, assign and keep one in the function `fr`.
const SIGN_BIT = "(1u << (WORD_BITS - 1u))";
const BINARY_RADIX = 2;
const bitLength = (n) => (n === 0n ? 0 : n.toString(BINARY_RADIX).length);
function exponents(m, bound) {
  if (bound < BigInt(I32_LIMIT)) {
    return {
      key: "i32",
      kind: "i32",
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
      field: (r, a, w, F) => m.call(limb(m, w).orBits(), r, u(F), `u32(${a})`),
      local: (fr, v, init) => fr.scalar(v, init),
      set: (fr, v, expr) => `${v} = ${expr};`,
      snapshot: (fr, v, expr) => `let ${v} = ${expr};`,
    };
  }
  const x = wordsForBits(bitLength(bound) + 1);
  const X = limb(m, x);
  const c = (key, ...args) => m.call(key, ...args);
  const wd = (v, K) => m.word(x, v, K);
  const top = u(x - 1);
  const Ex = {
    key: `w${x}`,
    kind: x,
    x,
    cap: (1n << BigInt(x * WORD_BITS - 1)) / BigInt(OPERANDS),
    lit: (n) => words(m, BigInt(n), x),
    add: (a, b) => c(X.add(), a, b),
    sub: (a, b) => c(X.sub(), a, b),
    lt: (a, b) =>
      c(
        m.def(
          `xlt_w${x}`,
          { params: [["a", x], ["b", x]], result: "bool" },
          (fr) => `${fr.local("p", x, "a")} ${fr.local("q", x, "b")} ${wd("p", top)} = ${wd("p", top)} ^ ${SIGN_BIT}; ${wd("q", top)} = ${wd("q", top)} ^ ${SIGN_BIT}; return ${c(X.lt(), "p", "q")};`,
        ),
        a,
        b,
      ),
    eq: (a, b) => c(X.eq(), a, b),
    max: (a, b) => c(X.sel(), Ex.lt(a, b), b, a),
    // Saturating: an amount past a u32 shifts out every bit, as ALL_ONES does.
    amt: (a) => c(m.def(`xamt_w${x}`, { params: [["a", x]], result: "u32" }, () => `${each(m, 1, x, (K) => `if (${wd("a", K)} != 0u) { return ALL_ONES; }`)} return ${wd("a", "0u")};`), a),
    odd: (a) => `((${wd(a, "0u")} & 1u) == 1u)`,
    half: (a) =>
      c(m.def(`xhalf_w${x}`, { params: [["a", x]], result: x }, (fr) => `${fr.out("r", c(X.shr(), "a", "1u"))} ${wd("r", top)} = ${wd("r", top)} | (${wd("a", top)} & ${SIGN_BIT}); ${fr.ret("r")}`), a),
    // An i32, sign-extended.
    of: (a) => c(m.def(`xof_w${x}`, { params: [["v", "i32"]], result: x }, (fr) => `${fr.out("r")} ${wd("r", "0u")} = u32(v); if (v < 0i) { ${each(m, 1, x, (K) => `${wd("r", K)} = ALL_ONES;`)} } ${fr.ret("r")}`), a),
    bits: x * WORD_BITS,
    bit: (a, n) => c(X.bit(), a, n),
    field: (r, a, w, F) => c(limb(m, w).or(), r, c(limb(m, w).shl(), c(resize(m, x, w), a), u(F))),
    local: (fr, v, init) => fr.local(v, x, init),
    set: (fr, v, expr) => fr.set(v, x, expr),
    snapshot: (fr, v, expr) => fr.snapshot(v, x, expr),
  };
  return Ex;
}
// An exponent of arithmetic S as one of arithmetic T: sign-extended into a wider one; into a narrower one, clamped
// to T's cap first. The cap is past every exponent T's format can round to and leaves T room for the rounding's
// sums, so a clamped exponent rounds as the exact one would: to an infinity or to zero.
function exponentTo(m, S, T, a) {
  if (S.key === T.key) return a;
  if (S.key === "i32") return T.of(a);
  const f = m.def(`xto_${S.key}_${T.key}`, { params: [["a", S.x]], result: T.kind }, (fr) => {
    if (T.key !== "i32" && T.x > S.x) {
      return `${fr.out("r", m.call(resize(m, S.x, T.x), "a"))} if ((${m.word(S.x, "a", u(S.x - 1))} & ${SIGN_BIT}) != 0u) { ${each(m, S.x, T.x, (K) => `${m.word(T.x, "r", K)} = ALL_ONES;`)} } ${fr.ret("r")}`;
    }
    const narrow = T.key === "i32" ? `i32(${m.word(S.x, "c", "0u")})` : m.call(resize(m, S.x, T.x), "c");
    return `${fr.local("c", S.x, "a")} if (${S.lt("a", S.lit(-T.cap))}) { ${fr.set("c", S.x, S.lit(-T.cap))} } if (${S.lt(S.lit(T.cap), "a")}) { ${fr.set("c", S.x, S.lit(T.cap))} } ${fr.ret(narrow)}`;
  });
  return m.call(f, a);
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
  const sqrtShift = F + ROOT_STEP * ROUND_BITS;
  const work = wordsForBits(Math.max(F + 1 + ALIGN_BITS + 1, OPERANDS * (F + 1), F + 1 + divShift(F) + 1, F + 1 + sqrtShift + 1 + ROOT_STEP));
  const k = name(type);
  const L = limb(m, w);
  const c = (key, ...args) => m.call(key, ...args);
  const nan = (expMax << BigInt(F)) | (1n << BigInt(F - 1));
  const lowE = Ex.key === "i32" ? null : limb(m, Ex.x);
  const one = [["a", w]];
  const Fl = {
    w,
    E,
    F,
    N,
    work,
    Ex,
    nan: () => m.def(`nan_${k}`, { result: w }, (fr) => fr.ret(words(m, nan, w))),
    sign: () => m.def(`sign_${k}`, { params: one, result: "u32" }, () => `return ${c(L.bit(), "a", u(N - 1))};`),
    // The biased exponent field, as an exponent.
    biased: () =>
      m.def(`biased_${k}`, { params: one, result: Ex.kind }, (fr) =>
        lowE ? fr.ret(c(lowE.and(), c(resize(m, w, Ex.x), c(L.shr(), "a", u(F))), c(lowE.lowMask(), u(E)))) : `return i32(${m.word(w, c(L.shr(), "a", u(F)), "0u")} & ${u(expMax)});`,
      ),
    frac: () => m.def(`frac_${k}`, { params: one, result: w }, (fr) => fr.ret(c(L.and(), "a", c(L.lowMask(), u(F))))),
    isNan: () => m.def(`isnan_${k}`, { params: one, result: "bool" }, () => `return ${Ex.eq(c(Fl.biased(), "a"), Ex.lit(expMax))} && !${c(L.isZero(), c(Fl.frac(), "a"))};`),
    isInf: () => m.def(`isinf_${k}`, { params: one, result: "bool" }, () => `return ${Ex.eq(c(Fl.biased(), "a"), Ex.lit(expMax))} && ${c(L.isZero(), c(Fl.frac(), "a"))};`),
    // The magnitude bits: everything but the sign (Float::floatMag).
    abs: () => m.def(`fmag_${k}`, { params: one, result: w }, (fr) => fr.ret(c(L.and(), "a", c(L.lowMask(), u(N - 1))))),
    isZero: () => m.def(`isfzero_${k}`, { params: one, result: "bool" }, () => `return ${c(L.isZero(), c(Fl.abs(), "a"))};`),
    signed: (what, bits) => m.def(`${what}_${k}`, { params: [["s", "u32"]], result: w }, (fr) => fr.ret(c(L.orBits(), words(m, bits, w), u(N - 1), "s"))),
    zero: () => Fl.signed("zero", 0n),
    inf: () => Fl.signed("inf", expMax << BigInt(F)),
    // A finite nonzero value is sig * 2^exp: the significand with its hidden bit, at x words.
    sig: (x) =>
      m.def(
        `sig_${k}_w${x}`,
        { params: one, result: x },
        (fr) => `${fr.out("f", c(resize(m, w, x), c(Fl.frac(), "a")))} if (!${Ex.eq(c(Fl.biased(), "a"), Ex.lit(0))}) { ${fr.set("f", x, c(limb(m, x).setBit(), "f", u(F)))} } ${fr.ret("f")}`,
      ),
    exp: () => m.def(`exp_${k}`, { params: one, result: Ex.kind }, (fr) => fr.ret(Ex.sub(Ex.max(c(Fl.biased(), "a"), Ex.lit(1)), Ex.lit(bias + BigInt(F))))),
    // sig scaled so its top bit is the hidden bit's place, and the exponent to match.
    norm: (x) => {
      const X = limb(m, x);
      return m.def(
        `norm_${k}_w${x}`,
        { params: one, result: { name: `Norm_${k}_w${x}`, fields: [["m", x], ["e", Ex.kind]] } },
        (fr) => `let s = ${c(Fl.sig(x), "a")}; let d = ${i(F)} - ${c(X.msb(), "s")}; ${fr.retFields({ m: c(X.shl(), "s", "u32(d)"), e: Ex.sub(c(Fl.exp(), "a"), Ex.of("d")) })}`,
      );
    },
    // Round sig * 2^e (exact, or with the sticky bit ORed into its lowest bit below the round bit) to this format.
    round: (x) => {
      const X = limb(m, x);
      return m.def(`round_${k}_w${x}`, { params: [["sign", "u32"], ["sig", x], ["e", Ex.kind]], result: w }, (fr) => {
        const zero = Ex.lit(0);
        return `let p = ${c(X.msb(), "sig")};
  if (p < 0i) { ${fr.ret(c(Fl.zero(), "sign"))} }
  let q = ${Ex.sub(Ex.max(Ex.add(Ex.of("p"), "e"), Ex.lit(1n - bias)), Ex.lit(F))};
  let s = ${Ex.sub("q", "e")};
  ${fr.local("kept", x)}
  if (!${Ex.lt(zero, "s")}) { ${fr.set("kept", x, c(X.shl(), "sig", Ex.amt(Ex.sub(zero, "s"))))} } else {
    let n = ${Ex.amt("s")};
    ${fr.set("kept", x, c(X.shr(), "sig", "n"))}
    if (${c(X.bit(), "sig", "n - 1u")} == 1u && (${c(X.sticky(), "sig", "n - 1u")} || (${m.word(x, "kept", "0u")} & 1u) == 1u)) { ${fr.set("kept", x, c(X.add(), "kept", c(X.unit())))} }
  }
  ${Ex.local(fr, "lsb", "q")}
  if (${c(X.bit(), "kept", u(F + 1))} == 1u) { ${fr.set("kept", x, c(X.shr(), "kept", "1u"))} ${Ex.set(fr, "lsb", Ex.add("lsb", Ex.lit(1)))} }
  ${Ex.local(fr, "biased", zero)}
  if (${c(X.bit(), "kept", u(F))} == 1u) { ${Ex.set(fr, "biased", Ex.add("lsb", Ex.lit(bias + BigInt(F))))} }
  if (!${Ex.lt("biased", Ex.lit(expMax))}) { ${fr.ret(c(Fl.inf(), "sign"))} }
  ${fr.ret(c(L.orBits(), Ex.field(c(resize(m, x, w), c(X.and(), "kept", c(X.lowMask(), u(F)))), "biased", w, F), u(N - 1), "sign"))}`;
      });
    },
    // Float::floatBelow on bits that differ: the negative one first, then by magnitude (-0 below +0).
    less: () =>
      m.def(
        `fless_${k}`,
        { params: [...one, ["b", w]], result: "bool" },
        () => `let sa = ${c(Fl.sign(), "a")}; let sb = ${c(Fl.sign(), "b")};
  if (sa != sb) { return sa == 1u; }
  if (sa == 0u) { return ${c(L.lt(), c(Fl.abs(), "a"), c(Fl.abs(), "b"))}; }
  return ${c(L.lt(), c(Fl.abs(), "b"), c(Fl.abs(), "a"))};`,
      ),
  };
  return Fl;
}
// The fused product's top bit: the product of two significands (2F+2 bits) over the alignment bits.
const fmaTop = (F) => OPERANDS * (F + 1) + ALIGN_BITS;
const divShift = (F) => F + ALIGN_BITS;

// Two significands of x words with their exponents and signs, each the names of three variables of `fr`: swapped so
// the first has the larger exponent, the second shifted right to it with the bits shifted out jammed into its lowest,
// then summed by sign into a variable `m`, its sign in `s` (Float::floatAdd's alignment, and fma's).
const alignAndSum = (m, fr, x, Ex, [ma, ea, sa], [mb, eb, sb]) => {
  const X = limb(m, x);
  const c = (key, ...args) => m.call(key, ...args);
  return `if (${Ex.lt(ea, eb)}) { ${fr.snapshot("tm", x, ma)} ${fr.set(ma, x, mb)} ${fr.set(mb, x, "tm")} ${Ex.snapshot(fr, "te", ea)} ${Ex.set(fr, ea, eb)} ${Ex.set(fr, eb, "te")} let ts = ${sa}; ${sa} = ${sb}; ${sb} = ts; }
  ${fr.set(mb, x, c(X.shrJam(), mb, Ex.amt(Ex.sub(ea, eb))))}
  ${fr.local("m", x)} ${fr.scalar("s", sa)}
  if (${sa} == ${sb}) { ${fr.set("m", x, c(X.add(), ma, mb))} } else if (${c(X.lt(), ma, mb)}) { ${fr.set("m", x, c(X.sub(), mb, ma))} s = ${sb}; } else { ${fr.set("m", x, c(X.sub(), ma, mb))} }`;
};

function floatBinary(m, op, type) {
  const Fl = floatType(m, type);
  const { w, F, work: x, Ex } = Fl;
  const k = name(type);
  const X = limb(m, x);
  const L = limb(m, w);
  const c = (key, ...args) => m.call(key, ...args);
  const two = [
    ["a", w],
    ["b", w],
  ];
  const special = (fr) => `if (${c(Fl.isNan(), "a")} || ${c(Fl.isNan(), "b")}) { ${fr.ret(c(Fl.nan()))} }
  let sa = ${c(Fl.sign(), "a")}; let sb = ${c(Fl.sign(), "b")}; let ia = ${c(Fl.isInf(), "a")}; let ib = ${c(Fl.isInf(), "b")}; let za = ${c(Fl.isZero(), "a")}; let zb = ${c(Fl.isZero(), "b")};`;
  const body = {
    add: (fr) => `${special(fr)}
  if (ia && ib) { if (sa == sb) { ${fr.ret("a")} } ${fr.ret(c(Fl.nan()))} }
  if (ia) { ${fr.ret("a")} } if (ib) { ${fr.ret("b")} }
  if (za && zb) { ${fr.ret(c(Fl.zero(), "sa & sb"))} }
  if (za) { ${fr.ret("b")} } if (zb) { ${fr.ret("a")} }
  ${fr.local("ma", x, c(X.shl(), c(Fl.sig(x), "a"), u(ALIGN_BITS)))} ${Ex.local(fr, "ea", Ex.sub(c(Fl.exp(), "a"), Ex.lit(ALIGN_BITS)))} ${fr.scalar("xa", "sa")}
  ${fr.local("mb", x, c(X.shl(), c(Fl.sig(x), "b"), u(ALIGN_BITS)))} ${Ex.local(fr, "eb", Ex.sub(c(Fl.exp(), "b"), Ex.lit(ALIGN_BITS)))} ${fr.scalar("xb", "sb")}
  ${alignAndSum(m, fr, x, Ex, ["ma", "ea", "xa"], ["mb", "eb", "xb"])}
  if (${c(X.isZero(), "m")}) { ${fr.ret(c(Fl.zero(), "0u"))} }
  ${fr.ret(c(Fl.round(x), "s", "m", "ea"))}`,
    sub: (fr) => fr.ret(c(floatBinary(m, "add", type).fn, "a", c(L.xor(), "b", c(L.orBits(), L.zero(), u(Fl.N - 1), "1u")))),
    mul: (fr) => `${special(fr)}
  let s = sa ^ sb;
  if (ia || ib) { if (za || zb) { ${fr.ret(c(Fl.nan()))} } ${fr.ret(c(Fl.inf(), "s"))} }
  if (za || zb) { ${fr.ret(c(Fl.zero(), "s"))} }
  ${fr.ret(c(Fl.round(x), "s", c(X.mul(), c(Fl.sig(x), "a"), c(Fl.sig(x), "b")), Ex.add(c(Fl.exp(), "a"), c(Fl.exp(), "b"))))}`,
    div: (fr) => `${special(fr)}
  let s = sa ^ sb;
  if (ia && ib) { ${fr.ret(c(Fl.nan()))} } if (ia) { ${fr.ret(c(Fl.inf(), "s"))} } if (ib) { ${fr.ret(c(Fl.zero(), "s"))} }
  if (zb) { if (za) { ${fr.ret(c(Fl.nan()))} } ${fr.ret(c(Fl.inf(), "s"))} }
  if (za) { ${fr.ret(c(Fl.zero(), "s"))} }
  let na = ${c(Fl.norm(x), "a")}; let nb = ${c(Fl.norm(x), "b")};
  let d = ${c(X.divmod(), c(X.shl(), "na.m", u(divShift(F))), "nb.m")};
  ${fr.local("q", x, "d.q")} if (!${c(X.isZero(), "d.r")}) { ${m.word(x, "q", "0u")} = ${m.word(x, "q", "0u")} | 1u; }
  ${fr.ret(c(Fl.round(x), "s", "q", Ex.sub(Ex.sub("na.e", "nb.e"), Ex.lit(divShift(F)))))}`,
    // Float::floatRem: the remainder of truncating division, exact, with a's sign; ga * 2^(ea-eb) mod gb by
    // square-and-multiply over the exponent gap's bits.
    rem: (fr) => {
      const r = wordsForBits(F + 1 + ROUND_CARRY);
      const r2 = r * OPERANDS;
      const [R, R2] = [limb(m, r), limb(m, r2)];
      const [up, down] = [resize(m, r, r2), resize(m, r2, r)];
      const mulmod = m.def(`mulmod_w${r}`, { params: [["a", r], ["b", r], ["n", r]], result: r }, (g) =>
        g.ret(c(down, `${c(R2.divmod(), c(R2.mul(), c(up, "a"), c(up, "b")), c(up, "n"))}.r`)),
      );
      return `${special(fr)}
  if (ia || zb) { ${fr.ret(c(Fl.nan()))} }
  if (ib || za) { ${fr.ret("a")} }
  let ea = ${c(Fl.exp(), "a")}; let eb = ${c(Fl.exp(), "b")};
  if (${Ex.lt("ea", "eb")}) { ${fr.ret("a")} }
  let gb = ${c(Fl.sig(r), "b")};
  let d = ${Ex.sub("ea", "eb")};
  ${fr.local("p", r, c(down, `${c(R2.divmod(), c(up, c(R.unit())), c(up, "gb"))}.r`))}
  ${fr.snapshot("one", r, "p")}
  for (${fr.scalar("n", u(Ex.bits))} n > 0u; n--) {
    ${fr.set("p", r, c(mulmod, "p", "p", "gb"))}
    if (${Ex.bit("d", "n - 1u")} == 1u) { ${fr.set("p", r, c(R.shl(), "p", "1u"))} if (!${c(R.lt(), "p", "gb")}) { ${fr.set("p", r, c(R.sub(), "p", "gb"))} } }
  }
  if (${c(R.isZero(), "one")}) { ${fr.set("p", r, "one")} }
  ${fr.ret(c(Fl.round(r), "sa", c(mulmod, c(Fl.sig(r), "a"), "p", "gb"), "eb"))}`;
    },
    // IEEE 754-2019 minimum and maximum: NaN wins, -0 is below +0.
    min: (fr) => `if (${c(Fl.isNan(), "a")} || ${c(Fl.isNan(), "b")}) { ${fr.ret(c(Fl.nan()))} } if (${c(Fl.less(), "b", "a")}) { ${fr.ret("b")} } ${fr.ret("a")}`,
    max: (fr) => `if (${c(Fl.isNan(), "a")} || ${c(Fl.isNan(), "b")}) { ${fr.ret(c(Fl.nan()))} } if (${c(Fl.less(), "a", "b")}) { ${fr.ret("b")} } ${fr.ret("a")}`,
    // a's magnitude with b's sign, NaN or not.
    copySign: (fr) => fr.ret(c(L.orBits(), c(Fl.abs(), "a"), u(Fl.N - 1), c(Fl.sign(), "b"))),
    // -1/0/1 in the type's bits by Float::floatBelow, a total order on bits (NaNs included).
    cmp: (fr) => `if (${c(L.eq(), "a", "b")}) { ${fr.ret(L.zero())} } if (${c(Fl.less(), "a", "b")}) { ${fr.ret(c(intType(m, asInteger(type)).allOnes()))} } ${fr.ret(c(L.unit()))}`,
  }[op];
  const f = `${op}_${k}`;
  if (body) return { fn: m.def(f, { params: two, result: w }, body), result: type };
  if (["and", "or", "xor", "shl", "shr", "rotl", "rotr", "pow"].includes(op)) return { fn: intBinary(m, op, asInteger(type)).fn, result: type };
  const eqf = m.def(
    `feqb_${k}`,
    { params: two, result: "bool" },
    () => `return !${c(Fl.isNan(), "a")} && !${c(Fl.isNan(), "b")} && (${c(L.eq(), "a", "b")} || (${c(Fl.isZero(), "a")} && ${c(Fl.isZero(), "b")}));`,
  );
  const ltf = m.def(
    `fltb_${k}`,
    { params: two, result: "bool" },
    () => `return !${c(Fl.isNan(), "a")} && !${c(Fl.isNan(), "b")} && !(${c(Fl.isZero(), "a")} && ${c(Fl.isZero(), "b")}) && ${c(Fl.less(), "a", "b")};`,
  );
  const never = () => "false";
  const cond = {
    eq: () => c(eqf, "a", "b"),
    ne: () => `!${c(eqf, "a", "b")}`,
    lt: () => c(ltf, "a", "b"),
    le: () => `(${c(ltf, "a", "b")} || ${c(eqf, "a", "b")})`,
    gt: () => c(ltf, "b", "a"),
    ge: () => `(${c(ltf, "b", "a")} || ${c(eqf, "a", "b")})`,
    addOverflows: never,
    subOverflows: never,
    mulOverflows: never,
  }[op];
  if (!cond) throw new TypeError(`no Op2 ${op}`);
  return { fn: m.def(f, { params: two, result: 1 }, (fr) => fr.ret(truthOf(m, cond()))), result: BOOLEAN };
}

// Float::floatIntegral: to an integral value by a rounding direction, given the kept significand's lowest word.
const INTEGRAL = { trunc: () => "false", floor: () => "s == 1u && any", ceil: () => "s == 0u && any", nearest: (low) => `half == 1u && (low || (${low} & 1u) == 1u)` };

function floatUnary(m, op, type) {
  const Fl = floatType(m, type);
  const { w, F, work: x, Ex } = Fl;
  const k = name(type);
  const L = limb(m, w);
  const X = limb(m, x);
  const c = (key, ...args) => m.call(key, ...args);
  const f = `${op}_${k}`;
  const one = [["a", w]];
  const body = {
    // neg and abs touch the sign bit only (Float::floatNeg, floatAbs), NaN or not.
    neg: (fr) => fr.ret(c(L.xor(), "a", c(L.orBits(), L.zero(), u(Fl.N - 1), "1u"))),
    abs: (fr) => fr.ret(c(Fl.abs(), "a")),
    sqrt: (fr) => {
      const shift = F + ROOT_STEP * ROUND_BITS;
      return `if (${c(Fl.isNan(), "a")}) { ${fr.ret(c(Fl.nan()))} }
  if (${c(Fl.isZero(), "a")}) { ${fr.ret("a")} }
  if (${c(Fl.sign(), "a")} == 1u) { ${fr.ret(c(Fl.nan()))} }
  if (${c(Fl.isInf(), "a")}) { ${fr.ret("a")} }
  let n = ${c(Fl.norm(x), "a")};
  ${fr.scalar("sh", i(shift))} if (${Ex.odd(Ex.sub("n.e", Ex.of("sh")))}) { sh = sh + 1i; }
  let r = ${c(X.isqrt(), c(X.shl(), "n.m", "u32(sh)"))};
  ${fr.local("s", x, "r.s")} if (!${c(X.isZero(), "r.r")}) { ${m.word(x, "s", "0u")} = ${m.word(x, "s", "0u")} | 1u; }
  ${fr.ret(c(Fl.round(x), "0u", "s", Ex.half(Ex.sub("n.e", Ex.of("sh")))))}`;
    },
  }[op];
  if (body) return m.def(f, { params: one, result: w }, body);
  if (INTEGRAL[op]) {
    const r = wordsForBits(F + 1 + ROUND_CARRY);
    const R = limb(m, r);
    // At or past 2^F a value is integral; below, at most F+2 bits go (Float::floatIntegral's cap).
    return m.def(
      f,
      { params: one, result: w },
      (fr) => `if (${c(Fl.isNan(), "a")}) { ${fr.ret(c(Fl.nan()))} }
  if (${c(Fl.isInf(), "a")}) { ${fr.ret("a")} }
  let e = ${c(Fl.exp(), "a")};
  if (!${Ex.lt("e", Ex.lit(0))}) { ${fr.ret("a")} }
  let s = ${c(Fl.sign(), "a")}; let g = ${c(Fl.sig(r), "a")};
  let n = min(${Ex.amt(Ex.sub(Ex.lit(0), "e"))}, ${u(F + 1 + ROUND_CARRY)});
  ${fr.local("q", r, c(R.shr(), "g", "n"))}
  let half = ${c(R.bit(), "g", "n - 1u")}; let low = ${c(R.sticky(), "g", "n - 1u")}; let any = half == 1u || low;
  if (${INTEGRAL[op](m.word(r, "q", "0u"))}) { ${fr.set("q", r, c(R.add(), "q", c(R.unit())))} }
  ${fr.ret(c(Fl.round(r), "s", "q", Ex.lit(0)))}`,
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
  const c = (key, ...args) => m.call(key, ...args);
  const def = (body) => m.def(f, { params: [["a", wf]], result: wt }, body);
  if (op === "bitcast") {
    if (elementBits(from) !== elementBits(to)) throw new TypeError("bitcast keeps the width");
    return def((fr) => fr.ret("a"));
  }
  if (op !== "convert") throw new TypeError(`no conversion ${op}`);
  // A boolean converts as a 1-bit unsigned integer; to a boolean is "not zero" (for a float, a nonzero magnitude).
  if (to.boolean) {
    const isZero = from.float ? floatType(m, from).isZero() : limb(m, wf).isZero();
    return def((fr) => fr.ret(truthOf(m, `!${c(isZero, "a")}`)));
  }
  if (from.boolean) return conversion(m, op, UNSIGNED(1), to);
  if (from.integer && to.integer) {
    const S = intType(m, from);
    const T = intType(m, to);
    const widen = from.integer.signed && to.integer.bits > from.integer.bits;
    return def(
      (fr) => `let r = ${c(resize(m, wf, wt), "a")};
  ${widen ? `if (${c(S.isNeg(), "a")}) { ${fr.ret(c(T.canon(), c(limb(m, wt).or(), "r", c(limb(m, wt).shl(), c(T.allOnes()), u(from.integer.bits)))))} }` : ""}
  ${fr.ret(c(T.canon(), "r"))}`,
    );
  }
  if (from.integer && to.float) {
    const S = intType(m, from);
    const T = floatType(m, to);
    const x = Math.max(wf, wordsForBits(T.F + 1 + ROUND_CARRY));
    return def(
      (fr) => `${from.integer.signed ? `let s = select(0u, 1u, ${c(S.isNeg(), "a")}); let mag = ${c(S.mag(), "a")};` : "let s = 0u; let mag = a;"}
  ${fr.ret(c(T.round(x), "s", c(resize(m, wf, x), "mag"), T.Ex.lit(0)))}`,
    );
  }
  if (from.float && to.float) {
    const S = floatType(m, from);
    const T = floatType(m, to);
    const x = Math.max(wordsForBits(S.F + 1), wordsForBits(T.F + 1 + ROUND_CARRY));
    return def(
      (fr) => `if (${c(S.isNan(), "a")}) { ${fr.ret(c(T.nan()))} }
  let sign = ${c(S.sign(), "a")};
  if (${c(S.isInf(), "a")}) { ${fr.ret(c(T.inf(), "sign"))} }
  if (${c(S.isZero(), "a")}) { ${fr.ret(c(T.zero(), "sign"))} }
  ${fr.ret(c(T.round(x), "sign", c(S.sig(x), "a"), exponentTo(m, S.Ex, T.Ex, c(S.exp(), "a"))))}`,
    );
  }
  if (from.float && to.integer) {
    // Truncate toward zero and saturate; NaN gives 0 (Float::floatToInt, floatToNat).
    const S = floatType(m, from);
    const T = intType(m, to);
    const B = to.integer.bits;
    const x = Math.max(wordsForBits(B + 1), wordsForBits(S.F + 1));
    const X = limb(m, x);
    const back = resize(m, x, wt);
    const limit = to.integer.signed ? 1n << BigInt(B - 1) : 1n << BigInt(B);
    const fit = (fr) =>
      to.integer.signed
        ? `let lim = ${words(m, limit, x)};
  if (s == 0u) { if (sat || !${c(X.lt(), "mag", "lim")}) { ${fr.ret(c(T.canon(), c(back, c(X.sub(), "lim", c(X.unit())))))} } ${fr.ret(c(back, "mag"))} }
  if (sat || ${c(X.lt(), "lim", "mag")}) { ${fr.ret(c(T.canon(), c(back, "lim")))} }
  ${fr.ret(c(T.neg(), c(back, "mag")))}`
        : `if (s == 1u) { ${fr.ret(m.zero(wt))} }
  if (sat || !${c(X.lt(), "mag", words(m, limit, x))}) { ${fr.ret(c(T.allOnes()))} }
  ${fr.ret(c(back, "mag"))}`;
    const Ex = S.Ex;
    return def(
      (fr) => `if (${c(S.isNan(), "a")}) { ${fr.ret(m.zero(wt))} }
  let s = ${c(S.sign(), "a")};
  ${fr.scalar("sat", c(S.isInf(), "a"))}
  ${fr.local("mag", x)}
  if (!sat && !${c(S.isZero(), "a")}) {
    let g = ${c(S.sig(x), "a")}; let e = ${c(S.exp(), "a")};
    if (!${Ex.lt("e", Ex.lit(0))}) { if (${Ex.lt(Ex.lit(B), Ex.add(Ex.of(c(X.msb(), "g")), "e"))}) { sat = true; } else { ${fr.set("mag", x, c(X.shl(), "g", Ex.amt("e")))} } } else { ${fr.set("mag", x, c(X.shr(), "g", Ex.amt(Ex.sub(Ex.lit(0), "e"))))} }
  }
  ${fit(fr)}`,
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
  const c = (key, ...args) => m.call(key, ...args);
  if (!type.float) {
    const t = asInteger(type);
    const T = intType(m, t);
    const L = limb(m, T.w);
    return m.def(`fma_${name(t)}`, { params: [["a", T.w], ["b", T.w], ["c", T.w]], result: T.w }, (fr) => fr.ret(c(T.canon(), c(L.add(), c(L.mul(), "a", "b"), "c"))));
  }
  // One rounding: the exact product and the addend, each shifted so its top bit is at fmaTop with the alignment bits
  // zero below, the smaller aligned with its shifted-out bits jammed into the lowest bit (as in add), then rounded.
  const Fl = floatType(m, type);
  const { w, F, Ex } = Fl;
  const top = fmaTop(F);
  const x = wordsForBits(top + 1 + ROUND_CARRY);
  const X = limb(m, x);
  const k = name(type);
  return m.def(
    `fma_${k}`,
    { params: [["a", w], ["b", w], ["c", w]], result: w },
    (fr) => `if (${c(Fl.isNan(), "a")} || ${c(Fl.isNan(), "b")} || ${c(Fl.isNan(), "c")}) { ${fr.ret(c(Fl.nan()))} }
  let ps = ${c(Fl.sign(), "a")} ^ ${c(Fl.sign(), "b")}; let sc = ${c(Fl.sign(), "c")};
  let pzero = ${c(Fl.isZero(), "a")} || ${c(Fl.isZero(), "b")}; let pinf = ${c(Fl.isInf(), "a")} || ${c(Fl.isInf(), "b")};
  if (pinf && pzero) { ${fr.ret(c(Fl.nan()))} }
  if (pinf) { if (${c(Fl.isInf(), "c")} && ps != sc) { ${fr.ret(c(Fl.nan()))} } ${fr.ret(c(Fl.inf(), "ps"))} }
  if (${c(Fl.isInf(), "c")}) { ${fr.ret("c")} }
  if (pzero) { if (${c(Fl.isZero(), "c")}) { ${fr.ret(c(Fl.zero(), "ps & sc"))} } ${fr.ret("c")} }
  ${fr.local("mp", x, c(X.mul(), c(Fl.sig(x), "a"), c(Fl.sig(x), "b")))} ${Ex.local(fr, "ep", Ex.add(c(Fl.exp(), "a"), c(Fl.exp(), "b")))}
  if (${c(Fl.isZero(), "c")}) { ${fr.ret(c(Fl.round(x), "ps", "mp", "ep"))} }
  ${fr.local("mc", x, c(Fl.sig(x), "c"))} ${Ex.local(fr, "ec", c(Fl.exp(), "c"))}
  let dp = ${i(top)} - ${c(X.msb(), "mp")}; ${fr.set("mp", x, c(X.shl(), "mp", "u32(dp)"))} ${Ex.set(fr, "ep", Ex.sub("ep", Ex.of("dp")))}
  let dc = ${i(top)} - ${c(X.msb(), "mc")}; ${fr.set("mc", x, c(X.shl(), "mc", "u32(dc)"))} ${Ex.set(fr, "ec", Ex.sub("ec", Ex.of("dc")))}
  ${fr.scalar("s1", "ps")} ${fr.scalar("s2", "sc")}
  ${alignAndSum(m, fr, x, Ex, ["mp", "ep", "s1"], ["mc", "ec", "s2"])}
  if (${c(X.isZero(), "m")}) { ${fr.ret(c(Fl.zero(), "0u"))} }
  ${fr.ret(c(Fl.round(x), "s", "m", "ep"))}`,
  );
}

// ---- Kernels. ----

const header = (bindings) =>
  `${bindings.map((b, n) => `@group(0) @binding(${n}) var<storage, ${b.access}> ${b.name}: array<u32>;`).join("\n")}
override invocations: u32;
`;
// strip[0] is the strip's first element and strip[1] its element count; `invocations` is what the host dispatched.
// An invocation's frame is the `frame` words of scratch from gid.x * frame.
const entry = (workgroupSize, frame, body) => `@compute @workgroup_size(${workgroupSize})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= invocations || gid.x >= strip[1u]) { return; }
${frame ? `  let sp = gid.x * ${u(frame)};\n` : ""}${body}
}`;
// A kernel's text from its module and entry point `main` (Module.main): `strip` (its first element and count, the one
// binding that differs from one strip's dispatch to the next) and `params` (the kernel's words for its phase) bound
// first, then `bindings`, then `scratch` when a value is held there; and the words of it each invocation takes, `frame`.
const STRIP_BINDINGS = [
  { name: "strip", access: "read" },
  { name: "params", access: "read" },
];
const kernelOf = (m, main, bindings, workgroupSize, body) => {
  const frame = m.frameOf("main");
  const all = [...STRIP_BINDINGS, ...bindings, ...(m.scratchy ? [{ name: "scratch", access: "read_write" }] : [])];
  const slots = main.sp ? `const slots_main: u32 = ${u(main.slots)};\n` : "";
  return { m, wgsl: `${PRELUDE}${header(all)}${m.text()}\n${slots}${entry(workgroupSize, frame, body)}\n`, frame, scratch: m.scratchy };
};
// A kernel printed by `print` with every width held as an array, then again with each width whose arrays break the
// spec's bytes in some function (Module.overflowing) held in scratch, until none does; with `storage` "all", every
// width in scratch from the start.
const fitted = (storage, print) => {
  let scratch = storage === "all" ? "all" : new Set();
  for (;;) {
    const { m, ...kernel } = print(scratch);
    const over = m.overflowing();
    if (!over.size) return kernel;
    scratch = new Set([...scratch, ...over]);
  }
};
// A column's element at an index modulo its length (a one-element column broadcasts, an empty one reads zero); the
// pyramid's loader (no length) reads where it is told.
const loader = (m, buffer, w, length, name = buffer, base = "0u") =>
  m.def(
    `load_${name}`,
    { params: [["at", "u32"]], result: w },
    (fr) => `${fr.whole("r")} ${length ? `if (${length} == 0u) { ${fr.ret(m.zero(w))} } let n = at % ${length};` : "let n = at;"} ${each(m, 0, w, (K) => `${m.word(w, "r", K)} = ${buffer}[${base} + n * ${u(w)} + ${K}];`)} ${fr.ret("r")}`,
  );
// An element stored at an index, past `base` words when given; past the buffer's end it is not stored.
const storer = (m, buffer, w, name = buffer, base = null) => {
  const from = base ? `${base} + ` : "";
  return m.def(
    `store_${name}`,
    { params: [["n", "u32"], ["v", w]] },
    () => `if (${from}(n + 1u) * ${u(w)} > arrayLength(&${buffer})) { return; } ${each(m, 0, w, (K) => `${buffer}[${from}n * ${u(w)} + ${K}] = ${m.word(w, "v", K)};`)}`,
  );
};
// A word of type `from` read as the (no narrower) type `to`: its bits zero-extended.
const widen = (m, value, from, to) => (wordsOf(from) === wordsOf(to) ? value : m.call(resize(m, wordsOf(from), wordsOf(to)), value));
// The combining function of a tree: Op2 `op` read on `type`, its result as a word of `type`.
const combiner = (m, op, type) => {
  const { fn, result } = binaryOp(m, op, type);
  const w = wordsOf(type);
  return m.def(`combine_${op}_${name(type)}`, { params: [["a", w], ["b", w]], result: w }, (fr) => fr.ret(widen(m, m.call(fn, "a", "b"), result, type)));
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
 * stores the expression's value at element `strip[0] + gid.x` of its output buffer, as a word of `type`.
 *
 * `budget` is the host's: a WGSL compiler's time on a kernel can grow faster than the kernel's size, and no device
 * reports a size, so the host measures one (webgpu.mjs budgetOf). Kernels of like nodes print the same text and
 * compile once. `storage` "all" holds every value in scratch (Module), as only values past the spec's limits are
 * otherwise: the same arithmetic, printed the other way.
 *
 * Each kernel is `{ wgsl, columns, params, spills, weights, frame, scratch }`: the columns the host copies into its
 * bundle, in order (a rule's column by name, a spill by its `{ node, type }`); what each params word holds
 * ({length: column}, {base: column}, {readAt: {column, scale | offset}} or {store: spill}), for the host to fill; the spills it stores, none for the last; each member's printed size; and, when `scratch`, the words of the
 * scratch buffer (bound after the output) each invocation takes.
 */
export function printExpressionKernels({ plan, types, type, workgroupSize, budget, storage }) {
  const { nodes } = plan;
  const isLeaf = (k) => nodes[k].operands.length === 0;
  const root = nodes.length - 1;
  const membersOf = (run) => [...new Set(run.flatMap((k) => [...nodes[k].operands.filter(isLeaf), k]))];
  const cut = nodes.map((_, k) => k).filter((k) => !isLeaf(k) || k === root);
  const printed = (members, spills, stores) => fitted(storage, (scratch) => printRun({ plan, types, type, workgroupSize, budget, scratch, members, spills, stores }));
  // The whole expression as one kernel, which is also each node's printed size.
  const whole = printed(membersOf(cut), new Map(), []);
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
  return runs.map((r) =>
    printed(
      membersOf(r),
      spills,
      r.filter((k) => spills.has(k)).map((k) => spills.get(k)),
    ),
  );
}
/** A printed kernel's size: its members' printed sizes, each call counted as its function inlined. */
export const printedSize = (kernel) => [...kernel.weights.values()].reduce((a, b) => a + b, 0);

// The kernel printing `members` of `plan` (nodes in order, each after the leaves it reads) and storing `stores`, or,
// with none, the root as a word of `type`; every other node it reads is read from its spill.
function printRun({ plan, types, type, workgroupSize, budget, scratch, members, spills, stores }) {
  const { nodes, types: nodeTypes } = plan;
  const m = new Module({ budget, scratch });
  const main = m.main();
  const c = (key, ...args) => m.call(key, ...args);
  const params = [];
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
    lines.push(`  let ${v}: ${m.type(wordsOf(t))} = ${value};`);
    return v;
  };
  // Names count within the kernel, so kernels of like nodes print the same text.
  const names = new Map(members.map((k, n) => [k, `v${n}`]));
  // Node k's value, as a word of its own type: a node of an earlier kernel is read from its spill, once.
  const valueOf = (k) => {
    if (!names.has(k)) names.set(k, bind(`p${names.size - members.length}`, nodeTypes[k], c(columnLoad(spills.get(k)).load, "i")));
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
        if (t.float) bind(v, t, c(conversion(m, "convert", index, t), m.single("i")));
        else bind(v, t, c(intType(m, asInteger(t)).canon(), c(resize(m, 1, W), m.single("i"))));
        break;
      }
      case "read":
        bind(v, t, c(columnLoad(e.column).load, "i"));
        break;
      case "readAt": {
        const { load, len } = columnLoad(e.column);
        if (e.map.gather) {
          // The index is the word the index column holds at this element (read as `read` reads it), modulo the
          // target's length; the target's loader takes it modulo again and reads zero from an empty column.
          const ix = e.map.gather.column;
          const wi = wordsOf(types.get(ix));
          const at = bind(`${v}_at`, types.get(ix), c(columnLoad(ix).load, "i"));
          const index = wi === 1 ? `${m.word(1, at, "0u")} % max(${len}, 1u)` : c(limb(m, wi).modSmall(), at, `max(${len}, 1u)`);
          bind(v, t, c(load, index));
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
        bind(v, t, c(limb(m, W).sel(), `${len} != 0u`, c(load, `addmod(mulmod(${scale}, i % max(${len}, 1u), max(${len}, 1u)), ${offset}, max(${len}, 1u))`), m.zero(W)));
        break;
      }
      case "unary": {
        const arg = operand(operands[0], e.type);
        bind(v, t, c(CONVERSIONS.includes(e.op) ? conversion(m, e.op, e.type, e.target) : unaryOp(m, e.op, e.type), arg));
        break;
      }
      case "binary": {
        const [a, b] = operands.map((o) => operand(o, e.type));
        bind(v, t, c(binaryOp(m, e.op, e.type).fn, a, b));
        break;
      }
      case "ternary": {
        if (e.op === "fma") {
          bind(v, t, c(fmaOp(m, e.type), ...operands.map((o) => operand(o, e.type))));
          break;
        }
        if (e.op !== "select") throw new TypeError(`no Op3 ${e.op}`);
        // b where a is not zero, else c; a of any type.
        const [sa, sb, sc] = operands;
        const a = valueOf(sa);
        const [b, cc] = [sb, sc].map((o) => operand(o, e.type));
        bind(v, t, c(limb(m, W).sel(), `!${c(limb(m, wordsOf(nodeTypes[sa])).isZero(), a)}`, b, cc));
        break;
      }
      case "table": {
        // The selector's bits as an unsigned index; out of range gives zero.
        const [selector, ...rest] = operands;
        const s = valueOf(selector);
        const candidates = rest.map((o) => operand(o, t));
        const ws = wordsOf(nodeTypes[selector]);
        const high = ws > 1 ? `${c(limb(m, ws).isZero(), c(limb(m, ws).shr(), s, "WORD_BITS"))}` : "true";
        lines.push(`  ${main.local(v, W)}`);
        // WGSL caps a switch's selectors, so the candidates go to one switch after another, each taking as many as
        // the cap leaves beside its default; at most one matches.
        const perSwitch = SWITCH_SELECTORS - 1;
        const switches = range(0, Math.ceil(candidates.length / perSwitch))
          .map((n) => {
            const cases = candidates.slice(n * perSwitch, (n + 1) * perSwitch).map((cand, j) => `case ${u(n * perSwitch + j)}: { ${main.set(v, W, cand)} }`);
            return `switch (${m.word(ws, s, "0u")}) { ${cases.join(" ")} default: {} }`;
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
  if (!stores.length) lines.push(`  ${c(storer(m, "out", wordsOf(type)), "i", operand(members.at(-1), type))};`);
  stores.forEach((spill, n) => lines.push(`  ${c(storer(m, "out", wordsOf(spill.type), `s${n}`, slot({ store: spill })), "i", valueOf(spill.node))};`));
  const bindings = [{ name: "cols", access: "read" }, { name: "out", access: "read_write" }];
  return { ...kernelOf(m, main, bindings, workgroupSize, `  let i = strip[0u] + gid.x;\n${lines.join("\n")}`), columns, params, spills: stores, weights };
}

/**
 * One level of the canonical reduction tree, in place in the pyramid buffer: element j of the next level is
 * level[2j] op level[2j+1], or level[2j] carried when it is the odd last. params: [from, from's count, to], in
 * elements. The kernel is `{ wgsl, frame, scratch }`, as printExpressionKernels' are.
 */
export function printLevelKernel({ op, type, workgroupSize, budget, storage }) {
  return fitted(storage, (scratch) => {
    const m = new Module({ budget, scratch });
    const main = m.main();
    const c = (key, ...args) => m.call(key, ...args);
    const w = wordsOf(type);
    const [combine, load, store] = [combiner(m, op, type), loader(m, "pyramid", w, null), storer(m, "pyramid", w)];
    const body = `  let j = strip[0u] + gid.x; let src = params[0u]; let count = params[1u]; let to = params[2u];
  let a = ${c(load, "src + j * 2u")};
  if (j * 2u + 1u < count) { ${c(store, "to + j", c(combine, "a", c(load, "src + j * 2u + 1u")))}; } else { ${c(store, "to + j", "a")}; }`;
    return kernelOf(m, main, [{ name: "pyramid", access: "read_write" }], workgroupSize, body);
  });
}

/**
 * A scan from the pyramid: element i is the reduction of elements 0..i, the complete aligned runs given by the binary
 * digits of i+1 (rule.mjs prefixRuns), each a node of the pyramid, folded from the right. params: [levels,
 * offset of level 0, offset of level 1, ...] in elements.
 */
export function printScanKernel({ op, type, workgroupSize, budget, storage }) {
  return fitted(storage, (scratch) => {
    const m = new Module({ budget, scratch });
    const main = m.main();
    const c = (key, ...args) => m.call(key, ...args);
    const w = wordsOf(type);
    const [combine, load, store] = [combiner(m, op, type), loader(m, "pyramid", w, null), storer(m, "out", w)];
    const body = `  let i = strip[0u] + gid.x; let count = i + 1u;
  ${main.local("acc", w)} ${main.scalar("first", "true")}
  for (${main.scalar("k", "0u")} k < params[0u]; k++) {
    if (((count >> k) & 1u) == 1u) {
      let node = ${c(load, "params[1u + k] + ((count & ~((2u << k) - 1u)) >> k)")};
      if (first) { ${main.set("acc", w, "node")} first = false; } else { ${main.set("acc", w, c(combine, "node", "acc"))} }
    }
  }
  ${c(store, "i", "acc")};`;
    return kernelOf(m, main, [{ name: "pyramid", access: "read" }, { name: "out", access: "read_write" }], workgroupSize, body);
  });
}

/** A probe kernel reading the device's subgroup size into word 0. */
export const SUBGROUP_PROBE = `enable subgroups;
@group(0) @binding(0) var<storage, read_write> out: array<u32>;
@compute @workgroup_size(1)
fn main(@builtin(subgroup_size) size: u32) { out[0] = size; }
`;
