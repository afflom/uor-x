// The wasm simd128 backend: a lane rule compiled to a WebAssembly module whose strip loop runs on v128.
//
// wasm's v128 is the portable baseline a Verdant guest runs (Wasm 3.0's deterministic profile, so no relaxed-simd op is
// ever emitted). The width is read from the engine, never written: a probe module stores an all-ones i8 splat and the
// bytes it covers are the vector's size. A rule compiles once per κ (rule.mjs ruleKappa) to a module, instantiated
// once, that reads its columns from linear memory (grown as operands need) and runs every statement as
//   while elements remain: count = take(remaining); run whole vectors of lanes; finish the strip with scalar steps
// so any strip size gives the same bytes. Reductions and scans walk the left-balanced tree level by level (pairwise,
// the odd last element carried), the same tree at every width.
//
// Every op means what lanes/src/Ops.lex.tex says (wordUnary, wordBinary, wordFma, convertWord over core/src/Float.lex.tex
// and Bits.lex.tex), read on the type the op names; an operand narrower than that type is its bits zero-extended.
//
// How values are held:
//   * in a vector, every element of a statement sits in a lane as wide as the statement's widest container,
//     zero-extended; signed ops sign-extend from the type's bits first. An op with no v128 instruction (division, a
//     per-lane shift amount, cmp, overflow flags, fma, every float format but binary32/binary64, ...) runs lane by
//     lane with the scalar code below, inside the vector step;
//   * in scalar code, a value is one i64 local per 64-bit limb, zero above the word it holds (the type's bits, or the
//     whole bytes of a swapBytes result, which Ops.lex.tex keeps);
//   * floats are bits. binary32 and binary64 use wasm's own float ops where the op is one (add, sub, mul, div, sqrt,
//     min, max, ceil, floor, trunc, nearest, compares), each NaN result made the canonical quiet NaN. Every other float
//     op, and every op on any other format, is soft-float in limb integer code (round to nearest-even, subnormals, the
//     canonical NaN) for any exponent and fraction, exponents being signed integers in as many limbs as the field
//     needs, and floatRem's 2^d mod m by square and multiply when d is long. Formats with a precision p where binary64 carries 2p+2 bits take a
//     shortcut for add, sub, mul, div and sqrt: widen exactly to binary64, one binary64 op, one rounding back, which is
//     one correct rounding (Figueroa, "When is double rounding innocuous?", 1995).
//
// Locals do not grow with the rule, and an op's code is emitted once: every scalar op is a helper function of the
// module, one per op and type, called with its operands' limbs. The main function evaluates an expression from its list of
// nodes (rule.mjs expressionNodes) in a loop, never recursing, so it may nest to any depth: operands the neediest first
// (Sethi-Ullman), each node in a scope of locals whose locals but the result's are free when it is done, and each
// result given back after its last read, so a statement holds only the values still to be read and each statement
// starts from the same locals.
//
// Reads (rule.mjs): `read` is the column at the element index modulo the column's length (a one-element column
// broadcasts) and an empty column reads zero; readAt maps are reduced modulo the column's length by the host before a
// run, so any scale and offset is taken. `lane` of an integer type is the index wrapped, of a boolean its low bit, of
// a float the index rounded to the format. A table's selector is read as an unsigned word.
import { encodeModule, FunctionBody, isVectorOp, LIMITS, TYPE_BITS } from "./wasm-encode.mjs";
import { BITS_PER_BYTE, checkRule, CONVERSIONS, elementBits, elementBytes, expressionNodes, ruleKappa, TRUTHS, typeKey } from "./rule.mjs";

// Sizes from the wasm spec's value types.
const LIMB_BITS = TYPE_BITS.i64;
const LIMB_BYTES = LIMB_BITS / BITS_PER_BYTE;
const INDEX_BYTES = TYPE_BITS.i32 / BITS_PER_BYTE;
const TOP_BIT = LIMB_BITS - 1;
const HALF_LIMB = LIMB_BITS / 2;
const WORD = (1n << BigInt(LIMB_BITS)) - 1n;
const asI64 = (v) => BigInt.asIntN(LIMB_BITS, BigInt(v));
// IEEE 754-2019 table 3.5: binary32 and binary64, the formats wasm's f32 and f64 are.
const BINARY32 = Object.freeze({ exponent: 8, fraction: 23 });
const BINARY64 = Object.freeze({ exponent: 11, fraction: 52 });
const F64 = (() => {
  const { exponent: e, fraction: f } = BINARY64;
  return { e, f, bias: 2 ** (e - 1) - 1, expAll: 2 ** e - 1, p: f + 1 };
})();
// The binary64 shortcut: precision p with 2p + 2 <= binary64's p, and an exponent narrower than binary64's so every
// value, and every product or quotient of two, is exact-range in binary64 or beyond the format's range.
const FAST_MAX_FRACTION = Math.floor((F64.p - 2) / 2) - 1;
const FAST_MAX_EXPONENT = F64.e - 1;
// Soft-float keeps two guard bits (Float.lex.tex floatGuardRoundBits) and a sticky bit below a significand.
const FLOAT_GUARD_ROUND_BITS = 2;
const GUARD_BITS = FLOAT_GUARD_ROUND_BITS + 1;
// Soft-float exponents (a value's exponent, sums and differences of two, a significand's width taken off) are signed
// integers in whole limbs: as many bits as the exponent field or the widest significand's bit count, whichever is
// more, and headroom for the sign and for the sums of up to four such terms that floatRound forms.
const EXPONENT_HEADROOM_BITS = 1 + 3;
const exponentLimbs = (e, width) => limbsOfBits(Math.max(e, bitLength(width)) + EXPONENT_HEADROOM_BITS);
// The widest significand a soft op of precision p works on: floatSqrt's radicand of p + 1 + 2(p + guard bits) bits
// and fma's product of 2p, each in whole limbs; four times p and a limb bounds them all.
const widestSignificand = (p) => 4 * (p + LIMB_BITS);
const sameFormat = (t, fmt) => t.float.exponent === fmt.exponent && t.float.fraction === fmt.fraction;

const mask = (bits) => (1n << BigInt(bits)) - 1n;
const pow2Ceil = (n) => {
  let p = 1;
  while (p < n) p *= 2;
  return p;
};
const bitLength = (n) => {
  let b = 0;
  while (n >= 2 ** b) b += 1;
  return b;
};
const BOOLEAN = Object.freeze({ boolean: {} });
const isIntLike = (t) => Boolean(t.integer || t.boolean);
const unsignedOf = (t) => ({ integer: { bits: elementBits(t), signed: false } });
const intInfo = (t) => {
  const b = elementBits(t);
  const signed = Boolean(t.integer?.signed);
  const k = Math.ceil(b / LIMB_BITS);
  const tb = b - LIMB_BITS * (k - 1);
  return { b, signed, k, tb };
};
const limbsOfBits = (bits) => Math.max(1, Math.ceil(bits / LIMB_BITS));
const limbs = (t) => limbsOfBits(elementBits(t));
// The bytes a column element takes in the module's memory: a power of two up to a limb, then whole limbs.
const containerBytes = (t) => (elementBits(t) <= LIMB_BITS ? pow2Ceil(elementBytes(t)) : limbs(t) * LIMB_BYTES);
const widest = (types) => types.reduce((a, b) => (elementBits(b) > elementBits(a) ? b : a));

function floatFormat(t, options) {
  const { exponent: e, fraction: f } = t.float;
  const native = sameFormat(t, BINARY32) && !options.softBinary32 ? "f32" : sameFormat(t, BINARY64) && !options.softBinary64 ? "f64" : null;
  const fast = !native && !options.noShortcut && f >= 1 && e >= 2 && f <= FAST_MAX_FRACTION && e <= FAST_MAX_EXPONENT;
  const expAll = mask(e);
  const inf = expAll << BigInt(f);
  const bias = mask(e - 1);
  return {
    kind: native ?? (fast ? "fast" : "soft"),
    t,
    e,
    f,
    p: f + 1,
    bits: 1 + e + f,
    kb: limbsOfBits(1 + e + f),
    km: limbsOfBits(f + 1),
    ke: exponentLimbs(e, widestSignificand(f + 1)),
    bias,
    expAll,
    inf,
    nan: inf | (f >= 1 ? 1n << BigInt(f - 1) : 0n),
    sign: 1n << BigInt(e + f),
    qmin: 1n - bias - BigInt(f),
    word: unsignedOf(t),
  };
}

const WOP = { add: "add", sub: "sub", mul: "mul", div: "div", min: "min", max: "max", sqrt: "sqrt", ceil: "ceil", floor: "floor", trunc: "trunc", nearest: "nearest" };
const FCMP = { eq: "eq", ne: "ne", lt: "lt", le: "le", gt: "gt", ge: "ge" };
const BIT_OPS1 = ["not", "succ", "pred", "popcount", "leadingZeros", "trailingZeros", "swapBytes", "reverseBits"];
const BIT_OPS2 = ["pow", "and", "or", "xor", "shl", "shr", "rotl", "rotr"];
const ROUNDINGS = ["ceil", "floor", "trunc", "nearest"];
const OVERFLOWS = ["addOverflows", "subOverflows", "mulOverflows"];
// A mask of 64 bits whose runs of `s` ones alternate with runs of `s` zeros, starting with ones at bit 0.
const alternating = (s) => {
  let m = 0n;
  for (let i = 0; i < LIMB_BITS; i++) if (Math.floor(i / s) % 2 === 0) m |= 1n << BigInt(i);
  return m;
};

// ---------------------------------------------------------------------------------------------------------------------
// Code generation for one function body. Instructions are composed as thunks that emit themselves; values live in
// locals and are never changed once set (fresh locals per result), except accumulators the code owns.

class Gen {
  constructor(f, module) {
    this.f = f;
    this.m = module;
  }
  // -- emission primitives
  o(name, ...args) {
    return () => {
      for (const a of args) a();
      this.f.op(name);
    };
  }
  oi(name, imm, ...args) {
    return () => {
      for (const a of args) a();
      this.f.op(name, ...imm);
    };
  }
  // A local's value; a thunk (a value read from memory where it is used, say) stands for itself.
  get(l) {
    return typeof l === "function" ? l : () => this.f.op("local.get", l);
  }
  // Run `build` in a scope of locals: every local it takes is free again afterwards except those of its result
  // (`held` lists them), so code that runs a scope per expression node holds only what is still to be read.
  scoped(build, held) {
    this.f.openScope();
    let result;
    try {
      result = build();
    } finally {
      this.f.closeScope(result === undefined ? [] : held(result));
    }
    return result;
  }
  set(l, x) {
    x();
    this.f.op("local.set", l);
  }
  tmp(type, x) {
    const l = this.f.local(type);
    if (x) this.set(l, x);
    return l;
  }
  i32(v) {
    return () => this.f.op("i32.const", Number(BigInt.asIntN(TYPE_BITS.i32, BigInt(v))));
  }
  i64(v) {
    return () => this.f.op("i64.const", asI64(v));
  }
  sel(a, b, cond) {
    return this.o("select", a, b, cond);
  }
  when(cond, then, otherwise) {
    cond();
    this.f.open("if");
    then();
    if (otherwise) {
      this.f.else();
      otherwise();
    }
    this.f.close();
  }
  loop(cond, body) {
    const out = this.f.open("block");
    const top = this.f.open("loop");
    this.o("i32.eqz", cond)();
    this.f.op("br_if", out);
    body();
    this.f.op("br", top);
    this.f.close();
    this.f.close();
  }
  call(index, ...args) {
    return () => {
      for (const a of args) a();
      this.f.op("call", index);
    };
  }
  // A call whose results are `count` i64 limbs, taken into fresh locals.
  callLimbs(index, args, count) {
    for (const a of args) a();
    this.f.op("call", index);
    const out = Array.from({ length: count }, () => this.f.local("i64"));
    for (let i = count - 1; i >= 0; i--) this.f.op("local.set", out[i]);
    return { s: out };
  }
  b2i(x) {
    return this.o("i64.extend_i32_u", x);
  }
  tmpI32(x) {
    return this.get(this.tmp("i32", x));
  }
  // -- scalar handles: { s: [i64 local per limb] }
  one(x) {
    return { s: [this.tmp("i64", x)] };
  }
  many(xs) {
    return { s: xs.map((x) => this.tmp("i64", x)) };
  }
  v(h, i = 0) {
    return i < h.s.length ? this.get(h.s[i]) : this.i64(0);
  }
  args(h) {
    return h.s.map((l) => this.get(l));
  }
  constBits(k, value) {
    let v = BigInt(value);
    const out = [];
    for (let i = 0; i < k; i++, v >>= BigInt(LIMB_BITS)) out.push(this.i64(v & WORD));
    return this.many(out);
  }
  constant(t, value) {
    return this.constBits(limbs(t), BigInt(value) & mask(elementBits(t)));
  }
  zeros(k) {
    return this.many(Array.from({ length: k }, () => this.i64(0)));
  }
  fresh(k) {
    return { s: Array.from({ length: k }, () => this.f.local("i64")) };
  }
  copyInto(dst, src) {
    dst.s.forEach((l, i) => this.set(l, this.v(src, i)));
  }
  // The same value in k limbs: zero limbs added (or high zero limbs dropped).
  ext(h, k) {
    if (h.s.length === k) return h;
    if (h.s.length > k) return { s: h.s.slice(0, k) };
    return { s: [...h.s, ...this.zeros(k - h.s.length).s] };
  }
  as(h, t) {
    return this.ext(h, limbs(t));
  }
  wrap(b, x) {
    return b >= LIMB_BITS ? x : this.o("i64.and", x, this.i64(mask(b)));
  }
  sext(b, x) {
    if (b >= LIMB_BITS) return x;
    const sh = this.i64(LIMB_BITS - b);
    return this.o("i64.shr_s", this.o("i64.shl", x, sh), sh);
  }
  // The low `bits` of a value, in limbs(bits) limbs.
  maskBits(h, bits) {
    const k = limbsOfBits(bits);
    const top = bits - LIMB_BITS * (k - 1);
    return this.many(Array.from({ length: k }, (_, j) => (j === k - 1 && top < LIMB_BITS ? this.o("i64.and", this.v(h, j), this.i64(mask(Math.max(top, 0)))) : this.v(h, j))));
  }
  norm(t, h) {
    const { k, tb } = intInfo(t);
    const e = this.ext(h, k);
    if (tb >= LIMB_BITS) return e;
    return { s: [...e.s.slice(0, k - 1), this.tmp("i64", this.wrap(tb, this.get(e.s[k - 1])))] };
  }
  bitAt(h, n) {
    return this.o("i64.and", this.o("i64.shr_u", this.v(h, Math.floor(n / LIMB_BITS)), this.i64(n % LIMB_BITS)), this.i64(1));
  }
  // The value with bit n set where cond (an i32 thunk) holds.
  orBit(h, n, cond) {
    const at = Math.floor(n / LIMB_BITS);
    const e = this.ext(h, Math.max(h.s.length, at + 1));
    return { s: e.s.map((l, i) => (i === at ? this.tmp("i64", this.o("i64.or", this.get(l), this.sel(this.i64(1n << BigInt(n % LIMB_BITS)), this.i64(0), cond))) : l)) };
  }
  selectH(a, b, cond) {
    const c = this.tmp("i32", cond);
    const k = Math.max(a.s.length, b.s.length);
    return this.many(Array.from({ length: k }, (_, i) => this.sel(this.v(a, i), this.v(b, i), this.get(c))));
  }
  isNeg(t, h) {
    const { signed, k, tb } = intInfo(t);
    if (!signed) return this.i32(0);
    return this.o("i32.wrap_i64", this.o("i64.and", this.o("i64.shr_u", this.v(h, k - 1), this.i64(tb - 1)), this.i64(1)));
  }
  truth(cond) {
    return this.one(this.b2i(cond));
  }

  // -- multi-limb arithmetic (also correct for one limb)
  mlAdd(a, b) {
    const out = [];
    let carry = null;
    const k = Math.max(a.s.length, b.s.length);
    for (let i = 0; i < k; i++) {
      const r = this.tmp("i64", this.o("i64.add", this.v(a, i), this.v(b, i)));
      const c1 = this.tmp("i32", this.o("i64.lt_u", this.get(r), this.v(a, i)));
      if (carry !== null) {
        this.set(r, this.o("i64.add", this.get(r), this.get(carry)));
        const c2 = this.o("i64.lt_u", this.get(r), this.get(carry));
        carry = this.tmp("i64", this.b2i(this.o("i32.or", this.get(c1), c2)));
      } else carry = this.tmp("i64", this.b2i(this.get(c1)));
      out.push(r);
    }
    return { s: out };
  }
  mlSub(a, b) {
    const out = [];
    let borrow = null;
    const k = Math.max(a.s.length, b.s.length);
    for (let i = 0; i < k; i++) {
      const b1 = this.tmp("i32", this.o("i64.lt_u", this.v(a, i), this.v(b, i)));
      const r = this.tmp("i64", this.o("i64.sub", this.v(a, i), this.v(b, i)));
      if (borrow !== null) {
        const b2 = this.tmp("i32", this.o("i64.lt_u", this.get(r), this.get(borrow)));
        this.set(r, this.o("i64.sub", this.get(r), this.get(borrow)));
        borrow = this.tmp("i64", this.b2i(this.o("i32.or", this.get(b1), this.get(b2))));
      } else borrow = this.tmp("i64", this.b2i(this.get(b1)));
      out.push(r);
    }
    return { s: out };
  }
  mlNeg(a) {
    return this.mlSub(this.zeros(a.s.length), a);
  }
  mulWide(x, y) {
    const low = this.i64(mask(HALF_LIMB));
    const half = this.i64(HALF_LIMB);
    const g = (l) => this.get(l);
    const x0 = this.tmp("i64", this.o("i64.and", x, low));
    const x1 = this.tmp("i64", this.o("i64.shr_u", x, half));
    const y0 = this.tmp("i64", this.o("i64.and", y, low));
    const y1 = this.tmp("i64", this.o("i64.shr_u", y, half));
    const p00 = this.tmp("i64", this.o("i64.mul", g(x0), g(y0)));
    const p01 = this.tmp("i64", this.o("i64.mul", g(x0), g(y1)));
    const p10 = this.tmp("i64", this.o("i64.mul", g(x1), g(y0)));
    const p11 = this.tmp("i64", this.o("i64.mul", g(x1), g(y1)));
    const mid = this.tmp("i64", this.o("i64.add", this.o("i64.add", this.o("i64.shr_u", g(p00), half), this.o("i64.and", g(p01), low)), this.o("i64.and", g(p10), low)));
    const lo = this.tmp("i64", this.o("i64.or", this.o("i64.and", g(p00), low), this.o("i64.shl", g(mid), half)));
    const hi = this.tmp("i64", this.o("i64.add", this.o("i64.add", g(p11), this.o("i64.shr_u", g(p01), half)), this.o("i64.add", this.o("i64.shr_u", g(p10), half), this.o("i64.shr_u", g(mid), half))));
    return [lo, hi];
  }
  // The product modulo 2^(64k), k the wider operand's limbs (extend the operands to hold a whole product).
  mlMul(a, b) {
    const k = Math.max(a.s.length, b.s.length);
    const r = this.zeros(k);
    for (let i = 0; i < k && i < a.s.length; i++) {
      let carry = this.tmp("i64", this.i64(0));
      for (let j = 0; i + j < k; j++) {
        const at = r.s[i + j];
        if (i + j === k - 1) {
          this.set(at, this.o("i64.add", this.o("i64.add", this.get(at), this.o("i64.mul", this.v(a, i), this.v(b, j))), this.get(carry)));
          break;
        }
        const [lo, hi] = this.mulWide(this.v(a, i), this.v(b, j));
        const t = this.tmp("i64", this.o("i64.add", this.get(at), this.get(lo)));
        const c1 = this.tmp("i64", this.b2i(this.o("i64.lt_u", this.get(t), this.get(lo))));
        this.set(t, this.o("i64.add", this.get(t), this.get(carry)));
        const c2 = this.b2i(this.o("i64.lt_u", this.get(t), this.get(carry)));
        this.set(at, this.get(t));
        carry = this.tmp("i64", this.o("i64.add", this.o("i64.add", this.get(hi), this.get(c1)), c2));
      }
    }
    return r;
  }
  mlEq(a, b) {
    const k = Math.max(a.s.length, b.s.length);
    let res = null;
    for (let i = 0; i < k; i++) {
      const e = this.o("i64.eq", this.v(a, i), this.v(b, i));
      res = res === null ? e : this.o("i32.and", res, e);
    }
    return this.tmpI32(res);
  }
  mlIsZero(a) {
    return this.tmpI32(this.o("i64.eqz", a.s.map((l) => this.get(l)).reduce((x, y) => this.o("i64.or", x, y))));
  }
  // a < b, unsigned, or signed when `t` is a signed type (the top limbs compared after sign extension).
  mlLt(a, b, t = null) {
    const k = Math.max(a.s.length, b.s.length);
    const signed = t && intInfo(t).signed;
    let res = null;
    for (let i = 0; i < k; i++) {
      const top = i === k - 1 && signed;
      const x = top ? this.sext(intInfo(t).tb, this.v(a, i)) : this.v(a, i);
      const y = top ? this.sext(intInfo(t).tb, this.v(b, i)) : this.v(b, i);
      const lt = this.o(top ? "i64.lt_s" : "i64.lt_u", x, y);
      res = res === null ? lt : this.o("i32.or", lt, this.o("i32.and", this.o("i64.eq", this.v(a, i), this.v(b, i)), res));
    }
    return this.tmpI32(res);
  }
  shlConst(a, c) {
    const k = a.s.length;
    const q = Math.floor(c / LIMB_BITS);
    const r = c % LIMB_BITS;
    return this.many(
      Array.from({ length: k }, (_, j) => {
        const src = j - q;
        if (src < 0) return this.i64(0);
        const main = r ? this.o("i64.shl", this.v(a, src), this.i64(r)) : this.v(a, src);
        return r && src >= 1 ? this.o("i64.or", main, this.o("i64.shr_u", this.v(a, src - 1), this.i64(LIMB_BITS - r))) : main;
      }),
    );
  }
  // Logical right shift by a constant; `fill` (a local) stands for the limbs above the top, for arithmetic shifts.
  shrConst(a, c, fill = null) {
    const k = a.s.length;
    const q = Math.floor(c / LIMB_BITS);
    const r = c % LIMB_BITS;
    const limb = (n) => (n < k ? this.v(a, n) : fill !== null ? this.get(fill) : this.i64(0));
    return this.many(
      Array.from({ length: k }, (_, j) => {
        const src = j + q;
        if (!r) return limb(src);
        return this.o("i64.or", this.o("i64.shr_u", limb(src), this.i64(r)), this.o("i64.shl", limb(src + 1), this.i64(LIMB_BITS - r)));
      }),
    );
  }
  // Shifts by a run-time amount `s` (an i64 local, at most the limbs' total bits): a barrel of constant shifts.
  shiftVar(a, s, left, fill = null) {
    const total = a.s.length * LIMB_BITS;
    let cur = a;
    for (let step = 0; step < bitLength(total); step++) {
      const amount = 2 ** step;
      const moved = amount >= total ? this.many(a.s.map(() => (fill !== null && !left ? this.get(fill) : this.i64(0)))) : left ? this.shlConst(cur, amount) : this.shrConst(cur, amount, fill);
      cur = this.selectH(moved, cur, this.o("i64.ne", this.o("i64.and", this.o("i64.shr_u", this.get(s), this.i64(step)), this.i64(1)), this.i64(0)));
    }
    return cur;
  }
  // A shift by any non-negative amount (an i64 thunk): amounts past the width give zero.
  shiftBy(a, amount, left) {
    const total = a.s.length * LIMB_BITS;
    const s = this.tmp("i64", amount);
    this.set(s, this.sel(this.get(s), this.i64(total), this.o("i64.lt_u", this.get(s), this.i64(total))));
    return this.shiftVar(a, s, left);
  }
  // The value with its top limb sign-extended to a full limb, and the fill limb above it.
  signFill(t, h) {
    const { k, tb } = intInfo(t);
    const top = this.tmp("i64", this.sext(tb, this.v(h, k - 1)));
    const fill = this.tmp("i64", this.o("i64.shr_s", this.get(top), this.i64(TOP_BIT)));
    return { h: { s: [...h.s.slice(0, k - 1), top] }, fill };
  }
  // value mod m for a small constant m (m < 2^32): Horner over the limbs with 2^64 mod m.
  modSmall(h, m) {
    const M = BigInt(m);
    const radix = (1n << BigInt(LIMB_BITS)) % M;
    const acc = this.tmp("i64", this.i64(0));
    for (let i = h.s.length - 1; i >= 0; i--)
      this.set(acc, this.o("i64.rem_u", this.o("i64.add", this.o("i64.rem_u", this.o("i64.mul", this.get(acc), this.i64(radix)), this.i64(M)), this.o("i64.rem_u", this.v(h, i), this.i64(M))), this.i64(M)));
    return acc;
  }
  shl1InPlace(x, low = null) {
    for (let i = x.s.length - 1; i >= 0; i--) {
      const carried = i > 0 ? this.o("i64.shr_u", this.v(x, i - 1), this.i64(TOP_BIT)) : low ?? this.i64(0);
      this.set(x.s[i], this.o("i64.or", this.o("i64.shl", this.v(x, i), this.i64(1)), carried));
    }
  }
  // Unsigned division of b-bit values by restoring shift and subtract: one quotient bit per step. d = 0 gives a
  // quotient of all ones and a remainder of a, RISC-V's total division.
  divRemU(a, d, b) {
    const k = Math.max(a.s.length, d.s.length, limbsOfBits(b));
    const total = k * LIMB_BITS;
    const as = this.many(this.shlConst(this.ext(a, k), total - b).s.map((l) => this.get(l)));
    const dd = this.ext(this.ext(d, k), k + 1);
    const q = this.zeros(k);
    const r = this.zeros(k + 1);
    const count = this.tmp("i32", this.i32(b));
    this.loop(this.get(count), () => {
      const bit = this.tmp("i64", this.o("i64.shr_u", this.v(as, k - 1), this.i64(TOP_BIT)));
      this.shl1InPlace(as);
      this.shl1InPlace(r, this.get(bit));
      const ge = this.tmp("i32", this.o("i32.eqz", this.mlLt(r, dd)));
      const diff = this.mlSub(r, dd);
      r.s.forEach((l, i) => this.set(l, this.sel(this.v(diff, i), this.get(l), this.get(ge))));
      this.shl1InPlace(q, this.b2i(this.get(ge)));
      this.set(count, this.o("i32.sub", this.get(count), this.i32(1)));
    });
    return { q, r: { s: r.s.slice(0, k) } };
  }
  negIf(t, h, cond) {
    return this.selectH(this.norm(t, this.mlNeg(h)), h, cond);
  }
  divRem(t, a, b) {
    const { b: bits, signed } = intInfo(t);
    if (!signed) return this.divRemU(a, b, bits);
    const na = this.tmp("i32", this.isNeg(t, a));
    const nb = this.tmp("i32", this.isNeg(t, b));
    const { q, r } = this.divRemU(this.negIf(t, a, this.get(na)), this.negIf(t, b, this.get(nb)), bits);
    const qs = this.negIf(t, this.norm(t, q), this.o("i32.xor", this.get(na), this.get(nb)));
    const rs = this.negIf(t, this.norm(t, r), this.get(na));
    return { q: this.selectH(this.constant(t, mask(bits)), qs, this.mlIsZero(b)), r: rs };
  }
  popcountN(h) {
    return h.s.map((l) => this.o("i64.popcnt", this.get(l))).reduce((x, y) => this.o("i64.add", x, y));
  }
  clzN(t, h) {
    const { k, tb } = intInfo(t);
    let res = this.o("i64.clz", this.v(h, 0));
    for (let i = 1; i < k; i++) {
      const width = i === k - 1 ? tb : LIMB_BITS;
      const lead = this.o("i64.sub", this.o("i64.clz", this.v(h, i)), this.i64(LIMB_BITS - width));
      const prev = this.tmp("i64", res);
      res = this.sel(lead, this.o("i64.add", this.i64(width), this.get(prev)), this.o("i64.ne", this.v(h, i), this.i64(0)));
    }
    if (k === 1) res = this.o("i64.sub", res, this.i64(LIMB_BITS - tb));
    return res;
  }
  ctzN(t, h) {
    const { k, tb } = intInfo(t);
    let res = tb >= LIMB_BITS ? this.o("i64.ctz", this.v(h, k - 1)) : this.o("i64.ctz", this.o("i64.or", this.v(h, k - 1), this.i64(1n << BigInt(tb))));
    for (let i = k - 2; i >= 0; i--) {
      const prev = this.tmp("i64", res);
      res = this.sel(this.o("i64.ctz", this.v(h, i)), this.o("i64.add", this.i64(LIMB_BITS), this.get(prev)), this.o("i64.ne", this.v(h, i), this.i64(0)));
    }
    return res;
  }
  // The bit length of a value of `k` limbs (0 for zero), an i64 thunk.
  bitLen(h) {
    const k = h.s.length;
    return this.o("i64.sub", this.i64(k * LIMB_BITS), this.clzN({ integer: { bits: k * LIMB_BITS, signed: false } }, h));
  }
  countValue(t, x) {
    return { s: [this.tmp("i64", x), ...this.zeros(limbs(t) - 1).s] };
  }
  // Reverse the order of `unit`-bit groups in each limb: swaps of halves, quarters, ... down to the unit.
  reverseLimb(x, unit) {
    let cur = x;
    for (let s = unit; s < LIMB_BITS; s *= 2) {
      const m = this.i64(alternating(s));
      const prev = this.tmp("i64", cur);
      cur = this.o("i64.or", this.o("i64.and", this.o("i64.shr_u", this.get(prev), this.i64(s)), m), this.o("i64.shl", this.o("i64.and", this.get(prev), m), this.i64(s)));
    }
    return cur;
  }
  // The low `width` bits of h in reverse order of `unit`-bit groups.
  reverseGroups(h, width, unit) {
    const k = h.s.length;
    const reversed = this.many(h.s.map((_, i) => this.reverseLimb(this.v(h, k - 1 - i), unit)));
    return this.shrConst(reversed, k * LIMB_BITS - width);
  }

  // -- integer ops on scalars (operands already in the type's limbs)
  intBinary(op, t, a, b) {
    const { b: bits, signed, k } = intInfo(t);
    const W = (x) => this.wrap(bits, x);
    const limbwise = (name) => this.norm(t, this.many(a.s.map((l, i) => this.o(name, this.get(l), this.v(b, i)))));
    switch (op) {
      case "add":
        return k === 1 ? this.one(W(this.o("i64.add", this.v(a), this.v(b)))) : this.norm(t, this.mlAdd(a, b));
      case "sub":
        return k === 1 ? this.one(W(this.o("i64.sub", this.v(a), this.v(b)))) : this.norm(t, this.mlSub(a, b));
      case "mul":
        return k === 1 ? this.one(W(this.o("i64.mul", this.v(a), this.v(b)))) : this.norm(t, this.mlMul(a, b));
      case "and":
      case "or":
      case "xor":
        return limbwise(`i64.${op}`);
      case "copySign":
        return a;
      case "pow": {
        // Ops.lex.tex powerBits: square and multiply over the exponent's bits, low bit first, everything modulo
        // 2^bits. The loop stops when no exponent bit is left, where the model's remaining steps change nothing.
        const base = this.fresh(k);
        const exponent = this.fresh(k);
        const acc = this.fresh(k);
        this.copyInto(base, a);
        this.copyInto(exponent, b);
        this.copyInto(acc, this.constant(t, 1));
        // The condition is read afresh on every pass (a thunk over the exponent's limbs, not a local set once).
        const more = this.o("i64.ne", exponent.s.map((l) => this.get(l)).reduce((x, y) => this.o("i64.or", x, y)), this.i64(0));
        this.loop(more, () => {
          const odd = this.o("i64.ne", this.o("i64.and", this.v(exponent), this.i64(1)), this.i64(0));
          this.copyInto(acc, this.selectH(this.norm(t, this.mlMul(acc, base)), acc, odd));
          this.copyInto(base, this.norm(t, this.mlMul(base, base)));
          this.copyInto(exponent, this.shrConst(exponent, 1));
        });
        return this.many(acc.s.map((l) => this.get(l)));
      }
      case "div":
      case "rem": {
        if (k > 1) return this.divRem(t, a, b)[op === "div" ? "q" : "r"];
        if (signed) {
          const A = this.tmp("i64", this.sext(bits, this.v(a)));
          const B = this.tmp("i64", this.sext(bits, this.v(b)));
          const zero = this.tmp("i32", this.o("i64.eqz", this.get(B)));
          const min = this.i64(-(1n << BigInt(TOP_BIT)));
          const over = this.o("i32.and", this.o("i64.eq", this.get(A), min), this.o("i64.eq", this.get(B), this.i64(-1)));
          const safe = this.tmp("i64", this.sel(this.i64(1), this.get(B), this.o("i32.or", this.get(zero), over)));
          if (op === "div") return this.one(W(this.sel(this.i64(-1), this.o("i64.div_s", this.get(A), this.get(safe)), this.get(zero))));
          return this.one(W(this.sel(this.get(A), this.o("i64.rem_s", this.get(A), this.get(safe)), this.get(zero))));
        }
        const zero = this.tmp("i32", this.o("i64.eqz", this.v(b)));
        const safe = this.tmp("i64", this.sel(this.i64(1), this.v(b), this.get(zero)));
        if (op === "div") return this.one(this.sel(this.i64(mask(bits)), this.o("i64.div_u", this.v(a), this.get(safe)), this.get(zero)));
        return this.one(this.sel(this.v(a), this.o("i64.rem_u", this.v(a), this.get(safe)), this.get(zero)));
      }
      case "shl":
      case "shr":
      case "rotl":
      case "rotr": {
        const s = k === 1 ? this.tmp("i64", this.o("i64.rem_u", this.v(b), this.i64(bits))) : this.modSmall(b, bits);
        return this.shiftOp(op, t, a, s);
      }
      case "min":
      case "max": {
        const lt = this.lessThan(t, a, b);
        return op === "min" ? this.selectH(b, a, this.lessThan(t, b, a)) : this.selectH(b, a, lt);
      }
      case "eq":
        return this.truth(this.mlEq(a, b));
      case "ne":
        return this.truth(this.o("i32.eqz", this.mlEq(a, b)));
      case "lt":
        return this.truth(this.lessThan(t, a, b));
      case "gt":
        return this.truth(this.lessThan(t, b, a));
      case "le":
        return this.truth(this.o("i32.eqz", this.lessThan(t, b, a)));
      case "ge":
        return this.truth(this.o("i32.eqz", this.lessThan(t, a, b)));
      case "cmp": {
        const eq = this.tmp("i32", this.mlEq(a, b));
        const lt = this.lessThan(t, a, b);
        return this.selectH(this.zeros(k), this.selectH(this.constant(t, mask(bits)), this.constant(t, 1), lt), this.get(eq));
      }
      case "addOverflows":
      case "subOverflows":
      case "mulOverflows":
        return this.truth(this.overflows(op, t, a, b));
    }
    throw new Error(`wasm-simd128 has no integer op ${op}`);
  }
  // The flag a checked op needs (Ops.lex.tex intBinary *Overflows), an i32 thunk.
  overflows(op, t, a, b) {
    const { b: bits, signed } = intInfo(t);
    const sign = (h) => this.o("i32.wrap_i64", this.bitAt(h, bits - 1));
    if (op === "addOverflows" || op === "subOverflows") {
      if (!signed) {
        if (op === "subOverflows") return this.lessThan(t, a, b);
        const k2 = limbsOfBits(bits + 1);
        return this.tmpI32(this.o("i32.wrap_i64", this.bitAt(this.mlAdd(this.ext(a, k2), this.ext(b, k2)), bits)));
      }
      const r = this.intBinary(op === "addOverflows" ? "add" : "sub", t, a, b);
      const sa = this.tmp("i32", sign(a));
      const sb = this.tmp("i32", sign(b));
      const sr = this.tmp("i32", sign(r));
      const operandsAgree = op === "addOverflows" ? this.o("i32.eq", this.get(sa), this.get(sb)) : this.o("i32.ne", this.get(sa), this.get(sb));
      return this.tmpI32(this.o("i32.and", operandsAgree, this.o("i32.ne", this.get(sr), this.get(sa))));
    }
    const k2 = limbsOfBits(2 * bits);
    if (!signed) return this.tmpI32(this.o("i32.eqz", this.mlIsZero(this.shrConst(this.mlMul(this.ext(a, k2), this.ext(b, k2)), bits))));
    const na = this.tmp("i32", this.isNeg(t, a));
    const nb = this.tmp("i32", this.isNeg(t, b));
    const P = this.mlMul(this.ext(this.negIf(t, a, this.get(na)), k2), this.ext(this.negIf(t, b, this.get(nb)), k2));
    const nonzero = this.tmp("i32", this.o("i32.eqz", this.mlIsZero(P)));
    const atLeastHalf = this.o("i32.eqz", this.mlIsZero(this.shrConst(P, bits - 1)));
    const aboveHalf = this.o("i32.eqz", this.mlIsZero(this.shrConst(this.mlSub(P, this.constBits(k2, 1)), bits - 1)));
    const negative = this.o("i32.xor", this.get(na), this.get(nb));
    return this.tmpI32(this.sel(this.o("i32.and", this.get(nonzero), aboveHalf), atLeastHalf, negative));
  }
  lessThan(t, a, b) {
    const { b: bits, signed, k } = intInfo(t);
    if (k === 1) return this.tmpI32(signed ? this.o("i64.lt_s", this.sext(bits, this.v(a)), this.sext(bits, this.v(b))) : this.o("i64.lt_u", this.v(a), this.v(b)));
    return this.mlLt(a, b, t);
  }
  // shl, shr, rotl, rotr by `s`, an i64 local already reduced modulo the bits.
  shiftOp(op, t, a, s) {
    const { b: bits, signed, k } = intInfo(t);
    if (op === "rotr") {
      const back = this.tmp("i64", this.o("i64.rem_u", this.o("i64.sub", this.i64(bits), this.get(s)), this.i64(bits)));
      return this.shiftOp("rotl", t, a, back);
    }
    if (k === 1) {
      const W = (x) => this.wrap(bits, x);
      if (op === "shl") return this.one(W(this.o("i64.shl", this.v(a), this.get(s))));
      if (op === "shr") return this.one(signed ? W(this.o("i64.shr_s", this.sext(bits, this.v(a)), this.get(s))) : this.o("i64.shr_u", this.v(a), this.get(s)));
      // rotl: (a << s) | (a >> (bits - s)); with s = 0 the right part is a >> bits, zero for canonical a (or a itself at
      // 64 bits, where wasm takes the count modulo 64, and a | a = a).
      return this.one(W(this.o("i64.or", this.o("i64.shl", this.v(a), this.get(s)), this.o("i64.shr_u", this.v(a), this.o("i64.sub", this.i64(bits), this.get(s))))));
    }
    if (op === "shl") return this.norm(t, this.shiftVar(a, s, true));
    if (op === "shr") {
      if (!signed) return this.shiftVar(a, s, false);
      const { h, fill } = this.signFill(t, a);
      return this.norm(t, this.shiftVar(h, s, false, fill));
    }
    const back = this.tmp("i64", this.o("i64.sub", this.i64(bits), this.get(s)));
    const left = this.shiftVar(a, s, true);
    const right = this.shiftVar(a, back, false);
    return this.norm(t, this.many(left.s.map((l, i) => this.o("i64.or", this.get(l), this.v(right, i)))));
  }
  intUnary(op, t, a) {
    const { b: bits, signed } = intInfo(t);
    switch (op) {
      case "not":
        return this.norm(t, this.many(a.s.map((l) => this.o("i64.xor", this.get(l), this.i64(-1)))));
      case "neg":
        return this.norm(t, this.mlNeg(a));
      case "succ":
        return this.norm(t, this.mlAdd(a, this.constant(t, 1)));
      case "pred":
        return this.norm(t, this.mlAdd(a, this.constant(t, mask(bits))));
      case "abs":
        return signed ? this.negIf(t, a, this.isNeg(t, a)) : a;
      case "popcount":
        return this.countValue(t, this.popcountN(a));
      case "leadingZeros":
        return this.countValue(t, this.clzN(t, a));
      case "trailingZeros":
        return this.countValue(t, this.ctzN(t, a));
      case "reverseBits":
        return this.norm(t, this.reverseGroups(a, bits, 1));
      case "swapBytes":
        // The bytes of the word (bytesFor bits of them) in reverse order. Ops.lex.tex keeps every reversed byte, so
        // when bits is not whole bytes the word has bits above `bits` (a container always has room for them), and an
        // op that reads it (a shift amount, say) sees them, as the model's does.
        return this.reverseGroups(a, Math.ceil(bits / BITS_PER_BYTE) * BITS_PER_BYTE, BITS_PER_BYTE);
      case "sqrt":
      case "ceil":
      case "floor":
      case "trunc":
      case "nearest":
        return a;
    }
    throw new Error(`wasm-simd128 has no integer op ${op}`);
  }

  // -- floats on scalars
  toNative(fmt, x) {
    return fmt.kind === "f32" ? this.o("f32.reinterpret_i32", this.o("i32.wrap_i64", x)) : this.o("f64.reinterpret_i64", x);
  }
  fromNative(fmt, x) {
    return fmt.kind === "f32" ? this.o("i64.extend_i32_u", this.o("i32.reinterpret_f32", x)) : this.o("i64.reinterpret_f64", x);
  }
  // A native float result as canonical bits: NaN (r != r) becomes the canonical quiet NaN.
  canonical(fmt, x) {
    const r = this.tmp(fmt.kind, x);
    return this.one(this.sel(this.i64(fmt.nan), this.fromNative(fmt, this.get(r)), this.o(`${fmt.kind}.ne`, this.get(r), this.get(r))));
  }
  toF64(fmt, x) {
    if (fmt.kind === "f64") return this.o("f64.reinterpret_i64", x);
    if (fmt.kind === "f32") return this.o("f64.promote_f32", this.toNative(fmt, x));
    return this.call(this.m.helper(`widen ${typeKey(fmt.t)}`, (g) => g.widenBody(fmt), ["i64"], ["f64"]), x);
  }
  fromF64(fmt, d) {
    if (fmt.kind === "f64") return this.canonical(fmt, d);
    if (fmt.kind === "f32") return this.canonical(fmt, this.o("f32.demote_f64", d));
    return this.one(this.call(this.m.helper(`narrow ${typeKey(fmt.t)}`, (g) => g.narrowBody(fmt), ["f64"], ["i64"]), d));
  }
  signBit(fmt) {
    return this.constBits(fmt.kb, fmt.sign);
  }
  floatUnary(op, t, a) {
    const fmt = this.m.format(t);
    if (BIT_OPS1.includes(op)) return this.intUnary(op, fmt.word, a);
    if (op === "neg") return this.many(a.s.map((l, i) => this.o("i64.xor", this.get(l), this.v(this.signBit(fmt), i))));
    if (op === "abs") return this.many(a.s.map((l, i) => this.o("i64.and", this.get(l), this.o("i64.xor", this.v(this.signBit(fmt), i), this.i64(-1)))));
    if (fmt.kind === "f32" || fmt.kind === "f64") return this.canonical(fmt, this.o(`${fmt.kind}.${WOP[op]}`, this.toNative(fmt, this.v(a))));
    if (op === "sqrt" && fmt.kind === "fast") return this.fromF64(fmt, this.o("f64.sqrt", this.toF64(fmt, this.v(a))));
    if (op === "sqrt") return this.softCall(fmt, "sqrt", [a]);
    if (ROUNDINGS.includes(op)) return this.softCall(fmt, op, [a]);
    throw new Error(`wasm-simd128 has no float op ${op}`);
  }
  floatBinary(op, t, a, b) {
    const fmt = this.m.format(t);
    if (BIT_OPS2.includes(op)) return this.intBinary(op, fmt.word, a, b);
    if (OVERFLOWS.includes(op)) return this.one(this.i64(0));
    const native = fmt.kind === "f32" || fmt.kind === "f64";
    if (op === "copySign") {
      const sign = this.signBit(fmt);
      return this.many(a.s.map((l, i) => this.o("i64.or", this.o("i64.and", this.get(l), this.o("i64.xor", this.v(sign, i), this.i64(-1))), this.o("i64.and", this.v(b, i), this.v(sign, i)))));
    }
    if (FCMP[op] && native) return this.truth(this.o(`${fmt.kind}.${FCMP[op]}`, this.toNative(fmt, this.v(a)), this.toNative(fmt, this.v(b))));
    if (FCMP[op] || op === "cmp") return this.softCompare(op, fmt, a, b);
    if (["add", "sub", "mul", "div", "min", "max"].includes(op) && native) return this.canonical(fmt, this.o(`${fmt.kind}.${WOP[op]}`, this.toNative(fmt, this.v(a)), this.toNative(fmt, this.v(b))));
    if (["min", "max"].includes(op)) return this.softMinMax(op, fmt, a, b);
    if (["add", "sub", "mul", "div"].includes(op) && fmt.kind === "fast") return this.fromF64(fmt, this.o(`f64.${WOP[op]}`, this.toF64(fmt, this.v(a)), this.toF64(fmt, this.v(b))));
    if (op === "sub") return this.softCall(fmt, "add", [a, this.floatUnary("neg", t, b)]);
    if (["add", "mul", "div", "rem"].includes(op)) return this.softCall(fmt, op, [a, b]);
    throw new Error(`wasm-simd128 has no float op ${op}`);
  }
  fma(t, a, b, c) {
    if (isIntLike(t)) return this.intBinary("add", t, this.intBinary("mul", t, a, b), c);
    return this.softCall(this.m.format(t), "fma", [a, b, c]);
  }

  // -- conversions (Ops.lex.tex convertWord)
  convert(src, dst, h) {
    const { b: db } = intInfo(dst);
    if (dst.boolean) {
      if (src.float) {
        const fmt = this.m.format(src);
        return this.truth(this.o("i32.eqz", this.mlIsZero(this.maskBits(h, fmt.bits - 1))));
      }
      return this.truth(this.o("i32.eqz", this.mlIsZero(h)));
    }
    if (isIntLike(src) && isIntLike(dst)) return this.convertInt(src, dst, h);
    if (isIntLike(src)) return this.intToFloat(src, dst, h);
    const from = this.m.format(src);
    if (isIntLike(dst)) {
      const native = from.kind === "f32" || from.kind === "f64";
      if (native && db <= LIMB_BITS) return this.nativeToInt(from, dst, h);
      return this.softCallTo(from, `to ${typeKey(dst)}`, [h], limbs(dst), (g) => g.floatToIntBody(from, dst));
    }
    const to = this.m.format(dst);
    const native = (k) => k === "f32" || k === "f64";
    if (native(from.kind) && from.kind === to.kind) return this.canonical(to, this.toNative(to, this.v(h)));
    if (native(from.kind) && native(to.kind)) return this.fromF64(to, this.toF64(from, this.v(h)));
    return this.softCallTo(to, `from ${typeKey(src)}`, [h], to.kb, (g) => g.floatConvertBody(from, to));
  }
  convertInt(src, dst, h) {
    const s = intInfo(src);
    const d = intInfo(dst);
    const filled = s.signed ? this.signFill(src, h) : { h, fill: null };
    const out = Array.from({ length: d.k }, (_, j) => (j < s.k ? this.v(filled.h, j) : filled.fill !== null ? this.get(filled.fill) : this.i64(0)));
    return this.norm(dst, this.many(out));
  }
  intToFloat(src, dst, h) {
    const s = intInfo(src);
    const fmt = this.m.format(dst);
    if (s.k === 1 && (fmt.kind === "f32" || fmt.kind === "f64")) {
      const x = s.signed ? this.sext(s.b, this.v(h)) : this.v(h);
      return this.one(this.fromNative(fmt, this.o(`${fmt.kind}.convert_i64_${s.signed ? "s" : "u"}`, x)));
    }
    // Ops.lex.tex floatOfInt/floatOfNat: the magnitude rounded once, with the sign.
    const neg = this.tmp("i32", this.isNeg(src, h));
    const mag = this.negIf(src, h, this.get(neg));
    return this.roundPack(fmt, this.get(neg), this.xConst(fmt.ke, 0), mag, this.i32(0));
  }
  // binary32/binary64 to an integer of at most 64 bits: wasm's saturating truncation, clamped to the bits.
  nativeToInt(fmt, dst, h) {
    const d = this.tmp("f64", this.toF64(fmt, this.v(h)));
    const { b, signed } = intInfo(dst);
    const min = signed ? -(1n << BigInt(b - 1)) : 0n;
    const max = signed ? (1n << BigInt(b - 1)) - 1n : mask(b);
    const x = this.tmp("i64", this.o(`i64.trunc_sat_f64_${signed ? "s" : "u"}`, this.get(d)));
    if (b < LIMB_BITS) {
      if (signed) this.set(x, this.sel(this.i64(min), this.get(x), this.o("i64.lt_s", this.get(x), this.i64(min))));
      this.set(x, this.sel(this.i64(max), this.get(x), this.o(signed ? "i64.gt_s" : "i64.gt_u", this.get(x), this.i64(max))));
    }
    return this.one(this.wrap(b, this.get(x)));
  }

  // -- soft-float: limb integer code for any format (Float.lex.tex), in helper functions per format and op
  softCall(fmt, op, args) {
    const params = args.flatMap(() => Array(fmt.kb).fill("i64"));
    const index = this.m.helper(`${op} ${typeKey(fmt.t)}`, (g) => g.softBody(fmt, op, args.length), params, Array(fmt.kb).fill("i64"));
    return this.callLimbs(index, args.flatMap((h) => this.args(this.ext(h, fmt.kb))), fmt.kb);
  }
  softCallTo(fmt, key, args, results, build) {
    const params = args.flatMap((h) => Array(h.s.length).fill("i64"));
    const index = this.m.helper(`${key} ${typeKey(fmt.t)}`, build, params, Array(results).fill("i64"));
    return this.callLimbs(index, args.flatMap((h) => this.args(h)), results);
  }
  // -- exponents: signed integers in whole limbs (two's complement over all of them), any number of limbs
  xType(k) {
    return { integer: { bits: k * LIMB_BITS, signed: true } };
  }
  xConst(k, v) {
    return this.constBits(k, BigInt.asUintN(k * LIMB_BITS, BigInt(v)));
  }
  // An i64 value (a thunk) as an exponent of k limbs.
  xOf(k, x) {
    const low = this.tmp("i64", x);
    return this.many(Array.from({ length: k }, (_, i) => (i === 0 ? this.get(low) : this.o("i64.shr_s", this.get(low), this.i64(TOP_BIT)))));
  }
  // The same exponent in k limbs (k at least its own).
  xExt(x, k) {
    const top = x.s.length - 1;
    return this.many(Array.from({ length: k }, (_, i) => (i <= top ? this.v(x, i) : this.o("i64.shr_s", this.v(x, top), this.i64(TOP_BIT)))));
  }
  xAdd(a, b) {
    return this.mlAdd(a, b);
  }
  xSub(a, b) {
    return this.mlSub(a, b);
  }
  // a < b, an i32 thunk.
  xLt(a, b) {
    return this.mlLt(a, b, this.xType(Math.max(a.s.length, b.s.length)));
  }
  xNegative(x) {
    return this.o("i64.lt_s", this.v(x, x.s.length - 1), this.i64(0));
  }
  // x clamped to [0, hi] (hi a non-negative i64), an i64 thunk: a shift amount.
  xClamp(x, hi) {
    let above = this.o("i64.gt_u", this.v(x, 0), this.i64(hi));
    for (let i = 1; i < x.s.length; i++) above = this.o("i32.or", above, this.o("i64.ne", this.v(x, i), this.i64(0)));
    return this.tmpI64(this.sel(this.i64(0), this.sel(this.i64(hi), this.v(x, 0), above), this.xNegative(x)));
  }
  // floor(x / 2).
  xHalf(x) {
    const fill = this.tmp("i64", this.o("i64.shr_s", this.v(x, x.s.length - 1), this.i64(TOP_BIT)));
    return this.shrConst(x, 1, fill);
  }
  tmpI64(x) {
    return this.get(this.tmp("i64", x));
  }
  // Round sign * M * 2^exp (+ sticky below M) to the format: Float.lex.tex floatRound. `exp` is an exponent handle.
  roundPack(fmt, sign, exp, M, sticky) {
    const Wl = M.s.length;
    const kx = exp.s.length;
    const index = this.m.helper(`round ${typeKey(fmt.t)} ${Wl} ${kx}`, (g) => g.roundBody(fmt, Wl, kx), ["i32", ...Array(kx).fill("i64"), ...Array(Wl).fill("i64"), "i32"], Array(fmt.kb).fill("i64"));
    return this.callLimbs(index, [sign, ...this.args(exp), ...this.args(M), sticky], fmt.kb);
  }
  // A float's parts: sign (i32), the significand M (the fraction with the hidden bit of a normal number), the
  // exponent of M's lowest bit, and its class.
  unpack(fmt, h) {
    const frac = this.maskBits(this.ext(h, fmt.km), fmt.f);
    const field = this.maskBits(this.shrConst(this.ext(h, fmt.kb), fmt.f), fmt.e);
    const sign = this.tmp("i32", this.o("i32.wrap_i64", this.bitAt(h, fmt.e + fmt.f)));
    const fracZero = this.tmp("i32", this.mlIsZero(frac));
    const top = this.tmp("i32", this.mlEq(field, this.constBits(field.s.length, fmt.expAll)));
    const normal = this.tmp("i32", this.o("i32.eqz", this.mlIsZero(field)));
    const M = this.orBit(this.ext(frac, fmt.km), fmt.f, this.get(normal));
    const exp = this.xSub(this.selectH(this.ext(field, fmt.ke), this.xConst(fmt.ke, 1), this.get(normal)), this.xConst(fmt.ke, fmt.bias + BigInt(fmt.f)));
    return {
      h,
      sign,
      M,
      exp,
      nan: this.tmp("i32", this.o("i32.and", this.get(top), this.o("i32.eqz", this.get(fracZero)))),
      inf: this.tmp("i32", this.o("i32.and", this.get(top), this.get(fracZero))),
      zero: this.tmp("i32", this.o("i32.and", this.o("i32.eqz", this.get(normal)), this.get(fracZero))),
    };
  }
  signed(fmt, sign, mag) {
    return this.selectH(this.constBits(fmt.kb, mag | fmt.sign), this.constBits(fmt.kb, mag), sign);
  }
  // Float.lex.tex floatKey: the sign bit's value minus the magnitude for a negative x, plus x otherwise.
  key(fmt, h) {
    const signC = this.constBits(fmt.kb, fmt.sign);
    const mag = this.maskBits(this.ext(h, fmt.kb), fmt.bits - 1);
    const neg = this.o("i32.wrap_i64", this.bitAt(h, fmt.bits - 1));
    return this.selectH(this.mlSub(signC, this.ext(mag, fmt.kb)), this.mlAdd(signC, this.ext(mag, fmt.kb)), neg);
  }
  isNan(fmt, h) {
    return this.mlLt(this.constBits(fmt.kb, fmt.inf), this.ext(this.maskBits(h, fmt.bits - 1), fmt.kb));
  }
  // floatBelow: key a < key b, or equal keys with a negative.
  below(fmt, a, b) {
    const ka = this.key(fmt, a);
    const kb = this.key(fmt, b);
    const lt = this.mlLt(ka, kb);
    const eq = this.mlEq(ka, kb);
    return this.tmpI32(this.o("i32.or", lt, this.o("i32.and", eq, this.o("i32.wrap_i64", this.bitAt(a, fmt.bits - 1)))));
  }
  softCompare(op, fmt, a, b) {
    if (op === "cmp") {
      const same = this.tmp("i32", this.mlEq(a, b));
      const below = this.below(fmt, a, b);
      return this.selectH(this.zeros(fmt.kb), this.selectH(this.constBits(fmt.kb, mask(fmt.bits)), this.constBits(fmt.kb, 1), below), this.get(same));
    }
    const ordered = this.tmp("i32", this.o("i32.eqz", this.o("i32.or", this.isNan(fmt, a), this.isNan(fmt, b))));
    const ka = this.key(fmt, a);
    const kb = this.key(fmt, b);
    const facts = {
      eq: () => this.mlEq(ka, kb),
      ne: () => this.o("i32.eqz", this.mlEq(ka, kb)),
      lt: () => this.mlLt(ka, kb),
      le: () => this.o("i32.eqz", this.mlLt(kb, ka)),
      gt: () => this.mlLt(kb, ka),
      ge: () => this.o("i32.eqz", this.mlLt(ka, kb)),
    };
    if (op === "ne") return this.truth(this.o("i32.eqz", this.o("i32.and", this.get(ordered), facts.eq())));
    return this.truth(this.o("i32.and", this.get(ordered), facts[op]()));
  }
  softMinMax(op, fmt, a, b) {
    const nan = this.tmp("i32", this.o("i32.or", this.isNan(fmt, a), this.isNan(fmt, b)));
    const pick = op === "min" ? this.selectH(a, b, this.below(fmt, a, b)) : this.selectH(a, b, this.below(fmt, b, a));
    return this.selectH(this.constBits(fmt.kb, fmt.nan), pick, this.get(nan));
  }
  // The bodies of the soft helpers: params are the operands' limbs, the result is left on the stack.
  params(k, at) {
    return { s: Array.from({ length: k }, (_, i) => at + i) };
  }
  result(h) {
    for (const l of h.s) this.get(l)();
  }
  softBody(fmt, op, arity) {
    const ops = Array.from({ length: arity }, (_, i) => this.params(fmt.kb, i * fmt.kb));
    const out = this.fresh(fmt.kb);
    const U = ops.map((h) => this.unpack(fmt, h));
    const nanOut = () => this.copyInto(out, this.constBits(fmt.kb, fmt.nan));
    const anyNan = U.map((u) => this.get(u.nan)).reduce((x, y) => this.o("i32.or", x, y));
    const bodies = { add: () => this.addBody(fmt, out, U), mul: () => this.mulBody(fmt, out, U), div: () => this.divBody(fmt, out, U), rem: () => this.remBody(fmt, out, U), sqrt: () => this.sqrtBody(fmt, out, U), fma: () => this.fmaBody(fmt, out, U) };
    const body = bodies[op] ?? (() => this.integralBody(fmt, out, U[0], op));
    this.when(anyNan, nanOut, body);
    this.result(out);
  }
  addBody(fmt, out, [A, B]) {
    const g = this;
    g.when(
      g.get(A.inf),
      () => g.copyInto(out, g.selectH(g.constBits(fmt.kb, fmt.nan), A.h, g.o("i32.and", g.get(B.inf), g.o("i32.ne", g.get(A.sign), g.get(B.sign))))),
      () =>
        g.when(
          g.get(B.inf),
          () => g.copyInto(out, B.h),
          () =>
            g.when(
              g.o("i32.and", g.get(A.zero), g.get(B.zero)),
              () => g.copyInto(out, g.signed(fmt, g.o("i32.and", g.get(A.sign), g.get(B.sign)), 0n)),
              () =>
                g.when(
                  g.get(A.zero),
                  () => g.copyInto(out, B.h),
                  () => g.when(g.get(B.zero), () => g.copyInto(out, A.h), () => g.copyInto(out, g.addCore(fmt, fmt.p, A.sign, A.exp, A.M, B.sign, B.exp, B.M))),
                ),
            ),
        ),
    );
  }
  // sx*Mx*2^ex + sy*My*2^ey rounded once, both nonzero with at most N significant bits: aligned with guard bits and a
  // sticky bit jammed into the smaller operand's lowest bit.
  addCore(fmt, N, sx, ex, Mx, sy, ey, My) {
    const Wl = limbsOfBits(N + GUARD_BITS + 1);
    const W = Wl * LIMB_BITS;
    const k = Math.max(ex.s.length, ey.s.length);
    const normalize = (M, e) => {
      const X = this.ext(M, Wl);
      const lead = this.tmp("i64", this.o("i64.sub", this.o("i64.sub", this.i64(W), this.bitLen(X)), this.i64(W - N)));
      return { M: this.shiftBy(X, this.get(lead), true), e: this.xSub(this.xExt(e, k), this.xOf(k, this.get(lead))) };
    };
    const x = normalize(Mx, ex);
    const y = normalize(My, ey);
    const xBig = this.tmp("i32", this.o("i32.or", this.xLt(y.e, x.e), this.o("i32.and", this.mlEq(x.e, y.e), this.o("i32.eqz", this.mlLt(x.M, y.M)))));
    const hiM = this.selectH(x.M, y.M, this.get(xBig));
    const loM = this.selectH(y.M, x.M, this.get(xBig));
    const hiE = this.selectH(x.e, y.e, this.get(xBig));
    const loE = this.selectH(y.e, x.e, this.get(xBig));
    const hiS = this.tmp("i32", this.sel(this.get(sx), this.get(sy), this.get(xBig)));
    const loS = this.sel(this.get(sy), this.get(sx), this.get(xBig));
    const H = this.shlConst(hiM, GUARD_BITS);
    const L = this.shlConst(loM, GUARD_BITS);
    // The alignment shift, at most the width (all of L is then sticky).
    const d = this.tmp("i64", this.xClamp(this.xSub(hiE, loE), W));
    const Lr = this.shiftBy(L, this.get(d), false);
    const lost = this.o("i32.eqz", this.mlEq(this.shiftBy(Lr, this.get(d), true), L));
    const Y = this.orBit(Lr, 0, lost);
    const same = this.o("i32.eq", this.get(hiS), loS);
    const S = this.selectH(this.mlAdd(H, Y), this.mlSub(H, Y), same);
    const sign = this.sel(this.i32(0), this.get(hiS), this.mlIsZero(S));
    return this.roundPack(fmt, sign, this.xSub(hiE, this.xConst(k, GUARD_BITS)), S, this.i32(0));
  }
  mulBody(fmt, out, [A, B]) {
    const g = this;
    const s = g.tmp("i32", g.o("i32.xor", g.get(A.sign), g.get(B.sign)));
    const zero = g.tmp("i32", g.o("i32.or", g.get(A.zero), g.get(B.zero)));
    g.when(
      g.o("i32.or", g.get(A.inf), g.get(B.inf)),
      () => g.copyInto(out, g.selectH(g.constBits(fmt.kb, fmt.nan), g.signed(fmt, g.get(s), fmt.inf), g.get(zero))),
      () =>
        g.when(
          g.get(zero),
          () => g.copyInto(out, g.signed(fmt, g.get(s), 0n)),
          () => {
            const k2 = limbsOfBits(2 * fmt.p);
            const P = g.mlMul(g.ext(A.M, k2), g.ext(B.M, k2));
            g.copyInto(out, g.roundPack(fmt, g.get(s), g.xAdd(A.exp, B.exp), P, g.i32(0)));
          },
        ),
    );
  }
  // M with its top bit at bit `top` (M nonzero), in Wl limbs, and its exponent lowered to match.
  normalizeTo(M, e, top, Wl) {
    const X = this.ext(M, Wl);
    const lead = this.tmp("i64", this.o("i64.sub", this.i64(top + 1), this.bitLen(X)));
    return { M: this.shiftBy(X, this.get(lead), true), e: this.xSub(e, this.xOf(e.s.length, this.get(lead))) };
  }
  divBody(fmt, out, [A, B]) {
    const g = this;
    const s = g.tmp("i32", g.o("i32.xor", g.get(A.sign), g.get(B.sign)));
    const nanH = g.constBits(fmt.kb, fmt.nan);
    g.when(
      g.get(A.inf),
      () => g.copyInto(out, g.selectH(nanH, g.signed(fmt, g.get(s), fmt.inf), g.get(B.inf))),
      () =>
        g.when(
          g.get(B.inf),
          () => g.copyInto(out, g.signed(fmt, g.get(s), 0n)),
          () =>
            g.when(
              g.get(B.zero),
              () => g.copyInto(out, g.selectH(nanH, g.signed(fmt, g.get(s), fmt.inf), g.get(A.zero))),
              () =>
                g.when(
                  g.get(A.zero),
                  () => g.copyInto(out, g.signed(fmt, g.get(s), 0n)),
                  () => {
                    const shift = fmt.p + GUARD_BITS;
                    const width = fmt.p + shift;
                    const Wl = limbsOfBits(width);
                    const a = g.normalizeTo(A.M, A.exp, fmt.p - 1, Wl);
                    const b = g.normalizeTo(B.M, B.exp, fmt.p - 1, Wl);
                    const { q, r } = g.divRemU(g.shlConst(a.M, shift), b.M, width);
                    const exp = g.xSub(g.xSub(a.e, b.e), g.xConst(fmt.ke, shift));
                    g.copyInto(out, g.roundPack(fmt, g.get(s), exp, q, g.o("i32.eqz", g.mlIsZero(r))));
                  },
                ),
            ),
        ),
    );
  }
  sqrtBody(fmt, out, [A]) {
    const g = this;
    g.when(
      g.o("i32.or", g.get(A.zero), g.o("i32.and", g.get(A.inf), g.o("i32.eqz", g.get(A.sign)))),
      () => g.copyInto(out, A.h),
      () =>
        g.when(
          g.get(A.sign),
          () => g.copyInto(out, g.constBits(fmt.kb, fmt.nan)),
          () => {
            // sqrt(M * 2^e) with e even: isqrt(M * 4^s) * 2^((e - 2s) / 2), s = p + guard bits, remainder as sticky.
            const s = fmt.p + GUARD_BITS;
            const width = fmt.p + 1 + 2 * s;
            const even = width + (width % 2);
            const Wl = limbsOfBits(even);
            const n = g.normalizeTo(A.M, A.exp, fmt.p - 1, Wl);
            const odd = g.tmp("i32", g.o("i32.wrap_i64", g.o("i64.and", g.v(n.e), g.i64(1))));
            const M = g.selectH(g.shlConst(n.M, 1), n.M, g.get(odd));
            const e = g.xSub(n.e, g.xOf(fmt.ke, g.b2i(g.get(odd))));
            const { root, rem } = g.isqrt(g.shlConst(M, 2 * s), even);
            const exp = g.xHalf(g.xSub(e, g.xConst(fmt.ke, 2 * s)));
            g.copyInto(out, g.roundPack(fmt, g.i32(0), exp, root, g.o("i32.eqz", g.mlIsZero(rem))));
          },
        ),
    );
  }
  // Integer square root of an `bits`-bit value (bits even), two bits per step, with its remainder.
  isqrt(X, bits) {
    const k = X.s.length;
    const as = this.many(this.shlConst(X, k * LIMB_BITS - bits).s.map((l) => this.get(l)));
    const root = this.zeros(k + 1);
    const rem = this.zeros(k + 1);
    const count = this.tmp("i32", this.i32(bits / 2));
    this.loop(this.get(count), () => {
      for (let twice = 0; twice < 2; twice++) {
        const bit = this.tmp("i64", this.o("i64.shr_u", this.v(as, k - 1), this.i64(TOP_BIT)));
        this.shl1InPlace(as);
        this.shl1InPlace(rem, this.get(bit));
      }
      const trial = this.orBit(this.shlConst(root, 2), 0, this.i32(1));
      const ge = this.tmp("i32", this.o("i32.eqz", this.mlLt(rem, trial)));
      const diff = this.mlSub(rem, trial);
      rem.s.forEach((l, i) => this.set(l, this.sel(this.v(diff, i), this.get(l), this.get(ge))));
      this.shl1InPlace(root, this.b2i(this.get(ge)));
      this.set(count, this.o("i32.sub", this.get(count), this.i32(1)));
    });
    return { root, rem };
  }
  // Float.lex.tex floatRem: the remainder of truncating division, exact, with a's sign.
  remBody(fmt, out, [A, B]) {
    const g = this;
    g.when(
      g.o("i32.or", g.get(A.inf), g.get(B.zero)),
      () => g.copyInto(out, g.constBits(fmt.kb, fmt.nan)),
      () =>
        g.when(
          g.o("i32.or", g.get(B.inf), g.get(A.zero)),
          () => g.copyInto(out, A.h),
          () =>
            g.when(
              g.o("i32.eqz", g.xLt(A.exp, B.exp)),
              () => {
                // (Ma * 2^d) mod Mb, d = ea - eb. A short d is one doubling and reduction a step; a long one is
                // 2^d mod Mb by square and multiply over d's bits (Float.lex.tex floatPowMod), each product reduced by
                // a division of 2k limbs bit by bit. The doublings are taken while they cost less than the squarings
                // could: one division per bit of an exponent of the field's width and one more for its multiply.
                const k = fmt.km + 1;
                const Mb = g.ext(B.M, k);
                const r = g.fresh(k);
                g.copyInto(r, g.divRemU(g.ext(A.M, k), Mb, k * LIMB_BITS).r);
                const d = g.xSub(A.exp, B.exp);
                const divisionSteps = 2 * k * LIMB_BITS;
                const doublingsWorthIt = 2 * divisionSteps * (fmt.e + 1);
                const mulMod = (x, y) => g.ext(g.divRemU(g.mlMul(g.ext(x, 2 * k), g.ext(y, 2 * k)), g.ext(Mb, 2 * k), 2 * k * LIMB_BITS).r, k);
                g.when(
                  g.xLt(d, g.xConst(d.s.length, doublingsWorthIt)),
                  () => {
                    const count = g.tmp("i64", g.v(d, 0));
                    g.loop(g.o("i64.ne", g.get(count), g.i64(0)), () => {
                      g.shl1InPlace(r);
                      const ge = g.tmp("i32", g.o("i32.eqz", g.mlLt(r, Mb)));
                      const diff = g.mlSub(r, Mb);
                      r.s.forEach((l, i) => g.set(l, g.sel(g.v(diff, i), g.get(l), g.get(ge))));
                      g.set(count, g.o("i64.sub", g.get(count), g.i64(1)));
                    });
                  },
                  () => {
                    const bits = g.fresh(d.s.length);
                    g.copyInto(bits, d);
                    const base = g.fresh(k);
                    g.copyInto(base, g.divRemU(g.constBits(k, 2), Mb, k * LIMB_BITS).r);
                    // Read afresh each pass (a thunk over the limbs), never a local set once.
                    const more = g.o("i64.ne", bits.s.map((l) => g.get(l)).reduce((x, y) => g.o("i64.or", x, y)), g.i64(0));
                    g.loop(more, () => {
                      g.when(g.o("i32.wrap_i64", g.o("i64.and", g.v(bits, 0), g.i64(1))), () => g.copyInto(r, mulMod(r, base)));
                      g.copyInto(base, mulMod(base, base));
                      g.copyInto(bits, g.shrConst(bits, 1));
                    });
                  },
                );
                g.copyInto(out, g.roundPack(fmt, g.get(A.sign), B.exp, r, g.i32(0)));
              },
              () => {
                const d = g.xSub(B.exp, A.exp);
                g.when(
                  g.o("i32.eqz", g.xLt(d, g.xConst(d.s.length, fmt.p))),
                  () => g.copyInto(out, A.h),
                  () => {
                    const k = limbsOfBits(2 * fmt.p);
                    const scaled = g.shiftBy(g.ext(B.M, k), g.xClamp(d, fmt.p), true);
                    const { r } = g.divRemU(g.ext(A.M, k), scaled, k * LIMB_BITS);
                    g.copyInto(out, g.roundPack(fmt, g.get(A.sign), A.exp, r, g.i32(0)));
                  },
                );
              },
            ),
        ),
    );
  }
  // Float.lex.tex floatFma: a*b + c with one rounding.
  fmaBody(fmt, out, [A, B, C]) {
    const g = this;
    const sp = g.tmp("i32", g.o("i32.xor", g.get(A.sign), g.get(B.sign)));
    const pzero = g.tmp("i32", g.o("i32.or", g.get(A.zero), g.get(B.zero)));
    const pinf = g.tmp("i32", g.o("i32.or", g.get(A.inf), g.get(B.inf)));
    const nanH = g.constBits(fmt.kb, fmt.nan);
    g.when(
      g.o("i32.and", g.get(pinf), g.get(pzero)),
      () => g.copyInto(out, nanH),
      () =>
        g.when(
          g.get(pinf),
          () => g.copyInto(out, g.selectH(nanH, g.signed(fmt, g.get(sp), fmt.inf), g.o("i32.and", g.get(C.inf), g.o("i32.ne", g.get(sp), g.get(C.sign))))),
          () =>
            g.when(
              g.get(C.inf),
              () => g.copyInto(out, C.h),
              () =>
                g.when(
                  g.get(pzero),
                  () => g.copyInto(out, g.selectH(g.signed(fmt, g.o("i32.and", g.get(sp), g.get(C.sign)), 0n), C.h, g.get(C.zero))),
                  () => {
                    const k2 = limbsOfBits(2 * fmt.p);
                    const P = g.mlMul(g.ext(A.M, k2), g.ext(B.M, k2));
                    const ep = g.xAdd(A.exp, B.exp);
                    g.when(
                      g.get(C.zero),
                      () => g.copyInto(out, g.roundPack(fmt, g.get(sp), ep, P, g.i32(0))),
                      () => g.copyInto(out, g.addCore(fmt, 2 * fmt.p, sp, ep, P, C.sign, C.exp, C.M)),
                    );
                  },
                ),
            ),
        ),
    );
  }
  // Float.lex.tex floatIntegral: ceil, floor, trunc, nearest (ties to even).
  integralBody(fmt, out, A, mode) {
    const g = this;
    g.when(
      g.o("i32.or", g.get(A.inf), g.o("i32.eqz", g.xNegative(A.exp))),
      () => g.copyInto(out, A.h),
      () => {
        const W = A.M.s.length * LIMB_BITS;
        // The fraction bits below the point, at most p + 1 (all of M).
        const fb = g.tmp("i64", g.xClamp(g.xSub(g.xConst(fmt.ke, 0), A.exp), fmt.p + 1));
        const q = g.shiftBy(A.M, g.get(fb), false);
        const roundBit = g.tmp("i32", g.o("i32.wrap_i64", g.v(g.shiftBy(A.M, g.o("i64.sub", g.get(fb), g.i64(1)), false))));
        g.set(roundBit, g.o("i32.and", g.get(roundBit), g.i32(1)));
        const lower = g.tmp("i32", g.o("i32.eqz", g.mlIsZero(g.shiftBy(A.M, g.o("i64.sub", g.i64(W + 1), g.get(fb)), true))));
        const some = g.o("i32.or", g.get(roundBit), g.get(lower));
        const up = {
          trunc: () => g.i32(0),
          floor: () => g.o("i32.and", g.get(A.sign), some),
          ceil: () => g.o("i32.and", g.o("i32.eqz", g.get(A.sign)), some),
          nearest: () => g.o("i32.and", g.get(roundBit), g.o("i32.or", g.get(lower), g.o("i32.wrap_i64", g.o("i64.and", g.v(q), g.i64(1))))),
        }[mode]();
        const q2 = g.mlAdd(g.ext(q, A.M.s.length + 1), g.ext(g.one(g.b2i(up)), A.M.s.length + 1));
        g.copyInto(out, g.roundPack(fmt, g.get(A.sign), g.xConst(fmt.ke, 0), q2, g.i32(0)));
      },
    );
  }
  floatConvertBody(from, to) {
    const h = this.params(from.kb, 0);
    const out = this.fresh(to.kb);
    const A = this.unpack(from, h);
    this.when(
      this.get(A.nan),
      () => this.copyInto(out, this.constBits(to.kb, to.nan)),
      () =>
        this.when(
          this.get(A.inf),
          () => this.copyInto(out, this.signed(to, this.get(A.sign), to.inf)),
          () =>
            this.when(
              this.get(A.zero),
              () => this.copyInto(out, this.signed(to, this.get(A.sign), 0n)),
              () => this.copyInto(out, this.roundPack(to, this.get(A.sign), A.exp, A.M, this.i32(0))),
            ),
        ),
    );
    this.result(out);
  }
  // Float.lex.tex floatToInt / floatToNat: truncate, saturate, NaN to 0.
  floatToIntBody(from, dst) {
    const h = this.params(from.kb, 0);
    const { b, signed, k } = intInfo(dst);
    const out = this.zeros(k);
    const A = this.unpack(from, h);
    const Wl = limbsOfBits(b + from.p + 1);
    const top = this.constBits(Wl, mask(b));
    const t = this.fresh(Wl);
    this.when(
      this.get(A.nan),
      () => {},
      () => {
        this.when(
          this.o("i32.or", this.get(A.inf), this.o("i32.eqz", this.xLt(A.exp, this.xConst(from.ke, b)))),
          () => this.copyInto(t, top),
          () => {
            const left = this.shiftBy(this.ext(A.M, Wl), this.xClamp(A.exp, b), true);
            const y = this.shiftBy(left, this.xClamp(this.xSub(this.xConst(from.ke, 0), A.exp), Wl * LIMB_BITS), false);
            this.copyInto(t, this.selectH(top, y, this.mlLt(top, y)));
          },
        );
        let result;
        if (signed) {
          const half = this.constBits(Wl, 1n << BigInt(b - 1));
          const halfLess = this.constBits(Wl, (1n << BigInt(b - 1)) - 1n);
          const neg = this.selectH(half, t, this.mlLt(half, t));
          const pos = this.selectH(halfLess, t, this.mlLt(halfLess, t));
          result = this.selectH(this.norm(dst, this.mlNeg(this.ext(neg, k))), this.ext(pos, k), this.get(A.sign));
        } else result = this.selectH(this.zeros(k), this.ext(t, k), this.get(A.sign));
        this.copyInto(out, this.norm(dst, result));
      },
    );
    this.result(out);
  }
  // Float.lex.tex floatRound: params sign (0), exp (kx limbs from 1), M (Wl limbs), sticky (last). Rounds M * 2^exp
  // to nearest-even. Exponent sums are formed in enough limbs for the format's field and M's width.
  roundBody(fmt, Wl, kx) {
    const W = Wl * LIMB_BITS;
    const kr = Math.max(kx, exponentLimbs(fmt.e, W), fmt.ke);
    const sign = 0;
    const exp = this.xExt(this.params(kx, 1), kr);
    const M = this.params(Wl, 1 + kx);
    const sticky = 1 + kx + Wl;
    const out = this.fresh(fmt.kb);
    this.when(
      this.mlIsZero(M),
      () => this.copyInto(out, this.signed(fmt, this.get(sign), 0n)),
      () => {
        const byPrecision = this.xOf(kr, this.o("i64.sub", this.bitLen(M), this.i64(fmt.p)));
        const byRange = this.xSub(this.xConst(kr, fmt.qmin), exp);
        const sh = this.selectH(byPrecision, byRange, this.xLt(byRange, byPrecision));
        // The kept significand has room for the format's precision: M shifted left (a short M, an integer's say)
        // must not lose its top bits.
        const Wk = Math.max(Wl, fmt.km);
        const kept = this.fresh(Wk);
        const up = this.tmp("i32", this.i32(0));
        this.when(
          this.o("i32.eqz", this.xLt(this.xConst(kr, 0), sh)),
          // sh is at least byPrecision, so -sh is below p.
          () => this.copyInto(kept, this.shiftBy(this.ext(M, Wk), this.xClamp(this.xSub(this.xConst(kr, 0), sh), Wk * LIMB_BITS), true)),
          () => {
            const shs = this.tmp("i64", this.xClamp(sh, W + 1));
            this.copyInto(kept, this.shiftBy(M, this.get(shs), false));
            const roundBit = this.o("i32.wrap_i64", this.o("i64.and", this.v(this.shiftBy(M, this.o("i64.sub", this.get(shs), this.i64(1)), false)), this.i64(1)));
            const lower = this.o("i32.eqz", this.mlIsZero(this.shiftBy(M, this.o("i64.sub", this.i64(W + 1), this.get(shs)), true)));
            const odd = this.o("i32.wrap_i64", this.o("i64.and", this.v(kept), this.i64(1)));
            this.set(up, this.o("i32.and", roundBit, this.o("i32.or", this.o("i32.or", lower, this.get(sticky)), odd)));
          },
        );
        const k2 = Math.max(fmt.kb, Wk) + 1;
        const rounded = this.mlAdd(this.ext(kept, k2), this.ext(this.one(this.b2i(this.get(up))), k2));
        // The biased field less one, times 2^f, plus the kept significand (its hidden bit carries into the field).
        // (exp + sh - qmin is never negative: sh is at least qmin - exp.)
        const fieldPart = this.xSub(this.xAdd(exp, sh), this.xConst(kr, fmt.qmin));
        const expAll = this.xConst(kr, fmt.expAll);
        const field = this.selectH(fieldPart, expAll, this.xLt(fieldPart, expAll));
        const mag = this.mlAdd(this.shlConst(this.ext(field, k2), fmt.f), rounded);
        const infH = this.constBits(k2, fmt.inf);
        const clamped = this.selectH(infH, mag, this.o("i32.eqz", this.mlLt(mag, infH)));
        const withSign = this.orBit(this.ext(clamped, fmt.kb), fmt.e + fmt.f, this.get(sign));
        this.copyInto(out, withSign);
      },
    );
    this.result(out);
  }

  // -- the binary64 shortcut's helpers for a format (param: local 0)
  // Widen the format's bits to binary64, exactly.
  widenBody(fmt) {
    const x = this.get(0);
    const E = this.tmp("i64", this.o("i64.and", this.o("i64.shr_u", x, this.i64(fmt.f)), this.i64(fmt.expAll)));
    const F = this.tmp("i64", this.o("i64.and", x, this.i64(mask(fmt.f))));
    const negative = this.o("i64.ne", this.o("i64.and", x, this.i64(fmt.sign)), this.i64(0));
    const special = this.o("i64.eq", this.get(E), this.i64(fmt.expAll));
    const f64inf = BigInt(F64.expAll) << BigInt(F64.f);
    const f64nan = f64inf | (1n << BigInt(F64.f - 1));
    const subnormal = this.tmp("i32", this.o("i64.eqz", this.get(E)));
    const sig = this.sel(this.get(F), this.o("i64.or", this.get(F), this.i64(1n << BigInt(fmt.f))), this.get(subnormal));
    const exp = this.o("i64.sub", this.sel(this.i64(1), this.get(E), this.get(subnormal)), this.i64(fmt.bias + BigInt(fmt.f)));
    const pow2 = this.o("f64.reinterpret_i64", this.o("i64.shl", this.o("i64.add", exp, this.i64(F64.bias)), this.i64(F64.f)));
    const magnitude = this.tmp("f64", this.o("f64.mul", this.o("f64.convert_i64_u", sig), pow2));
    const inf = this.o("f64.reinterpret_i64", this.sel(this.i64(f64nan), this.i64(f64inf), this.o("i64.ne", this.get(F), this.i64(0))));
    const value = this.tmp("f64", this.sel(inf, this.get(magnitude), special));
    this.sel(this.o("f64.neg", this.get(value)), this.get(value), negative)();
  }
  // Round a binary64 value to the format, to nearest with ties to even, with subnormals and the canonical NaN.
  narrowBody(fmt) {
    const X = this.tmp("i64", this.o("i64.reinterpret_f64", this.get(0)));
    const sign = this.tmp("i64", this.o("i64.shl", this.o("i64.shr_u", this.get(X), this.i64(TOP_BIT)), this.i64(fmt.e + fmt.f)));
    const ax = this.tmp("i64", this.o("i64.and", this.get(X), this.i64(mask(TOP_BIT))));
    const f64inf = BigInt(F64.expAll) << BigInt(F64.f);
    const out = this.tmp("i64", this.i64(fmt.nan));
    const E = this.tmp("i64", this.o("i64.shr_u", this.get(ax), this.i64(F64.f)));
    this.when(this.o("i64.le_u", this.get(ax), this.i64(f64inf)), () =>
      this.when(
        this.o("i64.eqz", this.get(E)),
        // binary64 zeros and subnormals lie below half the format's least subnormal: signed zero.
        () => this.set(out, this.get(sign)),
        () => {
          const Et = this.tmp("i64", this.o("i64.add", this.o("i64.sub", this.get(E), this.i64(F64.bias)), this.i64(fmt.bias)));
          const sig = this.tmp("i64", this.o("i64.or", this.o("i64.and", this.get(ax), this.i64(mask(F64.f))), this.i64(1n << BigInt(F64.f))));
          const normal = this.tmp("i32", this.o("i64.ge_s", this.get(Et), this.i64(1)));
          const drop = F64.f - fmt.f;
          const sh = this.tmp("i64", this.sel(this.i64(drop), this.o("i64.sub", this.i64(drop + 1), this.get(Et)), this.get(normal)));
          this.set(sh, this.sel(this.get(sh), this.i64(TOP_BIT), this.o("i64.lt_u", this.get(sh), this.i64(TOP_BIT))));
          const base = this.sel(this.o("i64.shl", this.o("i64.sub", this.get(Et), this.i64(1)), this.i64(fmt.f)), this.i64(0), this.get(normal));
          const keep = this.tmp("i64", this.o("i64.shr_u", this.get(sig), this.get(sh)));
          const rem = this.tmp("i64", this.o("i64.and", this.get(sig), this.o("i64.sub", this.o("i64.shl", this.i64(1), this.get(sh)), this.i64(1))));
          const half = this.tmp("i64", this.o("i64.shl", this.i64(1), this.o("i64.sub", this.get(sh), this.i64(1))));
          const up = this.o(
            "i32.or",
            this.o("i64.gt_u", this.get(rem), this.get(half)),
            this.o("i32.and", this.o("i64.eq", this.get(rem), this.get(half)), this.o("i32.wrap_i64", this.o("i64.and", this.get(keep), this.i64(1)))),
          );
          const mag = this.tmp("i64", this.o("i64.add", this.o("i64.add", base, this.get(keep)), this.b2i(up)));
          const tooBig = this.o("i32.or", this.o("i64.ge_u", this.get(mag), this.i64(fmt.inf)), this.o("i64.ge_s", this.get(Et), this.i64(fmt.expAll)));
          this.set(out, this.o("i64.or", this.get(sign), this.sel(this.i64(fmt.inf), this.get(mag), tooBig)));
        },
      ),
    );
    this.get(out)();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Vector code: values of one statement in lanes of `W` bytes, each lane canonical and zero-extended.

const intShape = (VB, W) => `i${W * BITS_PER_BYTE}x${VB / W}`;

class VecGen {
  constructor(g, VB, W) {
    this.g = g;
    this.VB = VB;
    this.W = W;
    this.L = VB / W;
    this.shape = intShape(VB, W);
  }
  bytesOf(value) {
    const out = [];
    for (let l = 0; l < this.L; l++) {
      let v = BigInt(value);
      for (let i = 0; i < this.W; i++, v >>= BigInt(BITS_PER_BYTE)) out.push(Number(v & mask(BITS_PER_BYTE)));
    }
    return out;
  }
  splat(value) {
    return this.g.oi("v128.const", [this.bytesOf(value)]);
  }
  tmp(x) {
    return { v: this.g.tmp("v128", x) };
  }
  get(h) {
    return this.g.get(h.v);
  }
  op(name, ...args) {
    return this.g.o(name, ...args);
  }
  laneBits() {
    return this.W * BITS_PER_BYTE;
  }
  wrap(bits, x) {
    return bits >= this.laneBits() ? x : this.op("v128.and", x, this.splat(mask(bits)));
  }
  sext(bits, x) {
    if (bits >= this.laneBits()) return x;
    const sh = this.g.i32(this.laneBits() - bits);
    return this.op(`${this.shape}.shr_s`, this.op(`${this.shape}.shl`, x, sh), sh);
  }
  toMask(cmp) {
    return this.op("v128.and", cmp, this.splat(1));
  }
  full(m) {
    return this.op(`${this.shape}.neg`, m);
  }
  isZero(x) {
    return this.op(`${this.shape}.eq`, x, this.splat(0));
  }
  extract(h, lane) {
    const s = this.shape;
    if (this.W === LIMB_BYTES) return this.g.oi(`${s}.extract_lane`, [lane], this.get(h));
    if (this.W === INDEX_BYTES) return this.g.o("i64.extend_i32_u", this.g.oi(`${s}.extract_lane`, [lane], this.get(h)));
    return this.g.o("i64.extend_i32_u", this.g.oi(`${s}.extract_lane_u`, [lane], this.get(h)));
  }
  replace(h, lane, x) {
    const s = this.shape;
    this.g.set(h.v, this.W === LIMB_BYTES ? this.g.oi(`${s}.replace_lane`, [lane], this.get(h), x) : this.g.oi(`${s}.replace_lane`, [lane], this.get(h), this.g.o("i32.wrap_i64", x)));
  }
  // Run a scalar op lane by lane: each argument lane read out, the op's scalar code, the result put back.
  laneWise(args, scalar) {
    const out = this.tmp(this.splat(0));
    for (let lane = 0; lane < this.L; lane++)
      this.g.scoped(() => {
        const sargs = args.map((a) => this.g.one(this.extract(a, lane)));
        const r = scalar(sargs, lane);
        this.replace(out, lane, this.g.v(r));
      });
    return out;
  }
  // L elements of container c at element index idx (an i32 thunk), into W-byte lanes.
  load(base, idx, c) {
    const g = this.g;
    const addr = g.o("i32.add", g.get(base), g.o("i32.mul", idx, g.i32(c)));
    const bytes = this.L * c;
    let x = bytes === this.VB ? g.oi("v128.load", [{}], addr) : g.oi(`v128.load${bytes * BITS_PER_BYTE}_lane`, [{}, 0], addr, this.splat(0));
    for (let w = c; w < this.W; w *= 2) x = g.o(`${intShape(this.VB, w * 2)}.extend_low_${intShape(this.VB, w)}_u`, x);
    return x;
  }
  store(base, idx, c, h) {
    const g = this.g;
    const addr = g.o("i32.add", g.get(base), g.o("i32.mul", idx, g.i32(c)));
    let x = this.get(h);
    if (c < this.W) {
      const order = [];
      for (let lane = 0; lane < this.L; lane++) for (let b = 0; b < c; b++) order.push(lane * this.W + b);
      while (order.length < this.VB) order.push(0);
      x = g.oi("i8x16.shuffle", [order], x, x);
    }
    const bytes = this.L * c;
    if (bytes === this.VB) g.oi("v128.store", [{}], addr, x)();
    else g.oi(`v128.store${bytes * BITS_PER_BYTE}_lane`, [{}, 0], addr, x)();
  }
  // Even and odd lanes of two vectors (elements 2k and 2k+1 of a run of 2L): the pairs of one tree level.
  pairs(a, b) {
    const even = [];
    const odd = [];
    for (let lane = 0; lane < this.L; lane++)
      for (let byte = 0; byte < this.W; byte++) {
        even.push(2 * lane * this.W + byte);
        odd.push((2 * lane + 1) * this.W + byte);
      }
    return [this.tmp(this.g.oi("i8x16.shuffle", [even], this.get(a), this.get(b))), this.tmp(this.g.oi("i8x16.shuffle", [odd], this.get(a), this.get(b)))];
  }
  floatShape(t, fmt) {
    if ((fmt.kind !== "f32" && fmt.kind !== "f64") || containerBytes(t) !== this.W) return null;
    return `${fmt.kind}x${this.L}`;
  }
  canonical(fs, fmt, x) {
    const r = this.tmp(x);
    return this.tmp(this.op("v128.bitselect", this.splat(fmt.nan), this.get(r), this.op(`${fs}.ne`, this.get(r), this.get(r))));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// A rule's module.

class ModuleBuilder {
  // `split` (a test option, a count of steps) puts every statement in a function of its own, and every expression in
  // functions of that many steps each.
  constructor(ctx) {
    this.options = ctx.options;
    this.vectorBytes = ctx.vectorBytes;
    this.split = ctx.options.split ?? 0;
    // Whether the expression being compiled is outlined (Expr.outlined), and the spill area's slot and bytes.
    this.outline = this.split > 0;
    this.spillAt = null;
    this.spillBytes = 0;
    this.helpers = [];
    this.helperIndex = new Map();
    this.opHelpers = new Map();
    this.imports = [
      { module: "host", name: "take", func: { params: ["i32", "i32"], results: ["i32"] } },
      { module: "host", name: "memory", memory: { min: 0 } },
    ];
    this.importedFunctions = this.imports.filter((i) => i.func).length;
    this.formats = new Map();
  }
  format(t) {
    const key = typeKey(t);
    if (!this.formats.has(key)) this.formats.set(key, floatFormat(t, this.options));
    return this.formats.get(key);
  }
  // A function of the module after the main one: its index, counting the imports and the main function first.
  add(f) {
    this.helpers.push(f);
    return this.importedFunctions + this.helpers.length;
  }
  indexOf(at) {
    return this.importedFunctions + 1 + at;
  }
  // The functions as they stand, for `rewind`, which drops every function added since (and its key).
  mark() {
    return this.helpers.length;
  }
  rewind(mark) {
    this.helpers.length = mark;
    const gone = (index) => index >= this.indexOf(mark);
    for (const [key, index] of this.helperIndex) if (gone(index)) this.helperIndex.delete(key);
    for (const [key, entry] of this.opHelpers) if (gone(entry.index)) this.opHelpers.delete(key);
  }
  // The bytes of a value of a value type in memory: a number type's bits, or the vector's measured bytes.
  valueBytes(type) {
    return type === "v128" ? this.vectorBytes : TYPE_BITS[type] / BITS_PER_BYTE;
  }
  // A helper whose results are those of the handle `build` gives (i64 limbs), built once per key: { index, results }.
  opHelper(key, params, build) {
    if (this.opHelpers.has(key)) return this.opHelpers.get(key);
    const f = new FunctionBody(params, []);
    const index = this.add(f);
    const entry = { index, results: null };
    this.opHelpers.set(key, entry);
    const g = new Gen(f, this);
    const h = build(g);
    g.result(h);
    f.results = h.s.map(() => "i64");
    entry.results = h.s.length;
    return entry;
  }
  // A helper function, built once per key.
  helper(key, build, params, results) {
    if (this.helperIndex.has(key)) return this.helperIndex.get(key);
    const f = new FunctionBody(params, results);
    const index = this.add(f);
    this.helperIndex.set(key, index);
    build(new Gen(f, this));
    return index;
  }
}

const TAKE = 0; // the imported take function's index: the first import
const SPILL = "\u0000spill"; // the slot of the spill area, where live values too many to pass as arguments go
const SLOT_BYTES = 2 * INDEX_BYTES; // a slot is two words: a column's offset and length, or a map's scale and offset
const slotWord = (g, at) => g.oi("i32.load", [{ offset: at }], g.i32(0));

// A statement's expression as the list of nodes rule.mjs expressionNodes gives (operands first, a shared subexpression
// once), with what code generation reads of it: each node's type, and the steps that evaluate it, in order. Nothing
// here or in the code generation recurses on an expression, so it may nest to any depth.
//
// The steps take each node's operands the neediest first (Sethi-Ullman numbering: how many values a node holds at
// once while it is evaluated), so the live values of any node stay within its need; a table takes its selector, then
// each candidate it can select in turn into one accumulator. Every step names the nodes it reads (`reads`), and
// `uses` counts the reads of each node (the root's one being the statement's), so a value is given back after its
// last read.
function planOf(expression, columns) {
  const nodes = expressionNodes(expression);
  const types = [];
  const needs = [];
  for (const { kind, e, operands } of nodes) {
    types.push(nodeType(kind, e, operands.map((j) => types[j]), columns));
    if (kind === "table") {
      // A table holds its selector and its accumulator while each candidate is evaluated.
      const [selector, ...candidates] = operands;
      needs.push(candidates.reduce((n, j) => Math.max(n, needs[j] + 2), needs[selector]));
    } else
      needs.push(
        operands
          .map((j) => needs[j])
          .sort((x, y) => y - x)
          .reduce((n, x, at) => Math.max(n, x + at), 1),
      );
  }
  const itemsOf = (node) => {
    const { kind, operands } = nodes[node];
    if (kind !== "table") {
      const order = operands.map((_, at) => at).sort((a, b) => needs[operands[b]] - needs[operands[a]]);
      return [...order.map((at) => ({ visit: operands[at] })), { step: { node, part: "value", reads: operands } }];
    }
    const [selector, ...candidates] = operands;
    const most = mask(elementBits(types[selector]));
    const items = [{ visit: selector }, { step: { node, part: "start", reads: [] } }];
    for (let k = 0; k < candidates.length && BigInt(k) <= most; k++) items.push({ visit: candidates[k] }, { step: { node, part: "take", k, candidate: candidates[k], reads: [candidates[k]] } });
    items.push({ step: { node, part: "end", reads: [selector] } });
    return items;
  };
  const root = nodes.length - 1;
  const steps = [];
  const uses = nodes.map(() => 0);
  uses[root] = 1;
  const visited = new Set([root]);
  const stack = [{ items: itemsOf(root), at: 0 }];
  while (stack.length) {
    const frame = stack.at(-1);
    if (frame.at === frame.items.length) {
      stack.pop();
      continue;
    }
    const item = frame.items[frame.at++];
    if (item.step) {
      steps.push(item.step);
      for (const j of item.step.reads) uses[j] += 1;
    } else if (!visited.has(item.visit)) {
      visited.add(item.visit);
      stack.push({ items: itemsOf(item.visit), at: 0 });
    }
  }
  return { nodes, types, steps, uses, root };
}

// The type of a node from its operands' types (checkRule has already checked the rule; this reads it without checking
// again).
function nodeType(kind, e, operandTypes, columns) {
  switch (kind) {
    case "constant":
    case "lane":
      return e.type;
    case "read":
    case "readAt":
      return columns.get(e.column);
    case "table":
      return widest(operandTypes.slice(1));
    case "unary":
      return CONVERSIONS.includes(e.op) ? e.target : e.type;
    case "binary":
      return TRUTHS.includes(e.op) ? BOOLEAN : e.type;
    case "ternary":
      return e.type;
  }
  throw new Error(`unknown expression ${kind}`);
}

// Every type a plan's nodes name: the values they read and make, and the types their ops are read on.
function typesNamed(plan, columns) {
  const out = [];
  for (const { kind, e } of plan.nodes) {
    if (kind === "constant" || kind === "lane") out.push(e.type);
    if (kind === "read" || kind === "readAt") out.push(columns.get(e.column));
    if (e.type && kind !== "constant" && kind !== "lane") out.push(e.type);
    if (e.target) out.push(e.target);
  }
  return out;
}

// A rule's module. Its statements run in the main function; when that makes a function larger than the engine takes
// (LIMITS), the module is built again `grouped`: the statements in functions the main function calls, as many to each
// as LIMITS take, a statement that fits no function as it is having its expressions outlined (Expr.outlined).
function compileRule(rule, ctx, grouped = Boolean(ctx.options.split)) {
  for (const statement of rule.body) {
    const [kind] = Object.keys(statement);
    if (!["assign", "reduce", "scan"].includes(kind)) throw new Error(`wasm-simd128 refuses statement ${kind}: not lowered by this backend`);
  }
  const columns = checkRule(rule);
  const m = new ModuleBuilder(ctx);
  const main = new FunctionBody([], []);
  // The function code is emitted into: the main one, or the group a statement is in.
  let g = new Gen(main, m);
  const VB = ctx.vectorBytes;
  // Slots: one per column, plus a scratch column per reduction or scan, a level area per scan, and one per index map
  // (whose two words hold the map's scale and offset reduced modulo the column's length, written by the host).
  const slots = new Map();
  const slot = (key) => (slots.has(key) ? slots.get(key) : (slots.set(key, slots.size), slots.size - 1));
  for (const { column } of rule.inputs) slot(column);
  const phases = [];
  const maps = [];
  let vectorSteps = 0;
  // A slot's two words are at its byte offset in the slot table; they are read where they are used.
  const slotAt = (key) => slot(key) * SLOT_BYTES;
  const firstWord = (key) => slotWord(g, slotAt(key));
  const secondWord = (key) => slotWord(g, slotAt(key) + INDEX_BYTES);
  const scratch = [];
  m.spillAt = () => slotAt(SPILL);

  // The strip loop: take(remaining) elements at a time; `body(start, end)` runs one strip.
  const strips = (n, laneType, body) => {
    const phase = phases.push(laneType) - 1;
    const start = g.tmp("i32", g.i32(0));
    const end = g.f.local("i32");
    g.loop(g.o("i32.lt_u", g.get(start), g.get(n)), () => {
      g.set(end, g.o("i32.add", g.get(start), g.call(TAKE, g.o("i32.sub", g.get(n), g.get(start)), g.i32(phase))));
      body(start, end);
      g.set(start, g.get(end));
    });
  };
  // Run `vector(i)` while a whole vector of L elements fits the strip and `ok` holds, then `scalar(i)` to its end.
  const steps = (start, end, L, ok, vector, scalar) => {
    const i = g.tmp("i32", g.get(start));
    if (vector) {
      vectorSteps = Math.max(vectorSteps, 1);
      g.loop(g.o("i32.and", ok, g.o("i32.le_u", g.o("i32.add", g.get(i), g.i32(L)), g.get(end))), () => {
        vector(i);
        g.set(i, g.o("i32.add", g.get(i), g.i32(L)));
      });
    }
    g.loop(g.o("i32.lt_u", g.get(i), g.get(end)), () => {
      scalar(i);
      g.set(i, g.o("i32.add", g.get(i), g.i32(1)));
    });
  };
  const address = (base, idx, c) => g.o("i32.add", g.get(base), g.o("i32.mul", idx, g.i32(c)));
  const loadScalar = (t, base, idx) => {
    const c = containerBytes(t);
    const addr = g.tmp("i32", address(base, idx, c));
    if (limbs(t) > 1) return g.many(Array.from({ length: limbs(t) }, (_, l) => g.oi("i64.load", [{ offset: l * LIMB_BYTES }], g.get(addr))));
    const name = c === LIMB_BYTES ? "i64.load" : `i64.load${c * BITS_PER_BYTE}_u`;
    return g.one(g.oi(name, [{}], g.get(addr)));
  };
  const storeScalar = (t, base, idx, h) => {
    const c = containerBytes(t);
    const addr = g.tmp("i32", address(base, idx, c));
    const v = g.ext(h, limbs(t));
    if (limbs(t) > 1) return v.s.forEach((l, i) => g.oi("i64.store", [{ offset: i * LIMB_BYTES }], g.get(addr), g.get(l))());
    const name = c === LIMB_BYTES ? "i64.store" : `i64.store${c * BITS_PER_BYTE}`;
    g.oi(name, [{}], g.get(addr), g.v(v))();
  };

  // Each statement is a scope of locals: what it takes is free for the next one.
  const statementOf = (statement) => {
    const [kind] = Object.keys(statement);
    const s = statement[kind];
    const t = s.type;
    const c = containerBytes(t);
    const n = g.tmp("i32", secondWord(s.length.of));
    const out = g.tmp("i32", firstWord(s.column));
    slot(s.column);
    const cols = new Map();
    const direct = new Set();
    const mapSlots = new Map();
    const plan = planOf(s.expression, columns);
    for (const { kind: k, e } of plan.nodes) {
      if (k === "read" || k === "readAt") {
        if (!cols.has(e.column)) cols.set(e.column, { at: slotAt(e.column), type: columns.get(e.column) });
        if (k === "read") direct.add(e.column);
      }
      const indices = k === "readAt" ? e.map.gather?.column : undefined;
      if (indices !== undefined && !cols.has(indices)) cols.set(indices, { at: slotAt(indices), type: columns.get(indices) });
      if (k === "readAt" && indices === undefined && !mapSlots.has(e)) {
        const key = `\u0000map ${maps.length}`;
        maps.push({ key, column: e.column, map: e.map });
        mapSlots.set(e, slotAt(key));
      }
    }
    const named = [t, ...typesNamed(plan, columns)];
    const lane = widest(named);
    const laneType = named.reduce((a, b) => (containerBytes(b) > containerBytes(a) ? b : a), lane);
    const W = containerBytes(laneType);
    const vectorOk = ctx.simd && W <= LIMB_BYTES && W <= VB;
    // A whole vector may read a column directly only when the column holds every index of the statement.
    let ok = g.i32(1);
    for (const column of direct) ok = g.o("i32.and", ok, g.o("i32.ge_u", secondWord(column), g.get(n)));
    const okLocal = g.tmp("i32", ok);
    const ex = new Expr(g, m, cols, mapSlots, vectorOk ? new VecGen(g, VB, W) : null);
    // Evaluate the expression over [0, n) into (base, stride of t).
    const evaluate = (base) =>
      strips(n, laneType, (start, end) =>
        steps(
          start,
          end,
          VB / W,
          g.get(okLocal),
          vectorOk ? (i) => g.scoped(() => void ex.vec.store(base, g.get(i), c, ex.value(plan, i, true))) : null,
          (i) => g.scoped(() => void storeScalar(t, base, g.get(i), ex.value(plan, i, false))),
        ),
      );
    if (kind === "assign") return evaluate(out);
    const temp = g.tmp("i32", firstWord(`${s.column}\u0000scratch`));
    scratch.push({ key: `${s.column}\u0000scratch`, of: s.length.of, type: t });
    evaluate(temp);
    const levelVec = ctx.simd && c <= LIMB_BYTES && c <= VB ? new VecGen(g, VB, c) : null;
    const combineScalar = (a, b) => g.ext(ex.binaryScalar(s.op, t, a, b), limbs(t));
    // One level of the tree: dst[k] = src[2k] op src[2k+1] for k < pairs.
    const level = (src, dst, pairs) =>
      strips(pairs, t, (start, end) =>
        steps(
          start,
          end,
          levelVec ? levelVec.L : 1,
          g.i32(1),
          levelVec
            ? (k) => {
                const a = levelVec.tmp(levelVec.load(src, g.o("i32.shl", g.get(k), g.i32(1)), c));
                const b = levelVec.tmp(levelVec.load(src, g.o("i32.add", g.o("i32.shl", g.get(k), g.i32(1)), g.i32(levelVec.L)), c));
                const [even, odd] = levelVec.pairs(a, b);
                levelVec.store(dst, g.get(k), c, new Expr(g, m, cols, mapSlots, levelVec).binaryVector(s.op, t, even, odd));
              }
            : null,
          (k) => {
            const a = loadScalar(t, src, g.o("i32.shl", g.get(k), g.i32(1)));
            const b = loadScalar(t, src, g.o("i32.add", g.o("i32.shl", g.get(k), g.i32(1)), g.i32(1)));
            storeScalar(t, dst, g.get(k), combineScalar(a, b));
          },
        ),
      );
    if (kind === "reduce") {
      // In place, level by level: the pairs of a level are written over the front of the scratch column (a write at k
      // never reaches an element 2k or later still to be read); the odd last element is carried to the end. No
      // elements reduce to 0, the model's pad.
      const len = g.tmp("i32", g.get(n));
      g.loop(g.o("i32.gt_u", g.get(len), g.i32(1)), () => {
        const pairs = g.tmp("i32", g.o("i32.shr_u", g.get(len), g.i32(1)));
        level(temp, temp, pairs);
        g.when(g.o("i32.and", g.get(len), g.i32(1)), () => storeScalar(t, temp, g.get(pairs), loadScalar(t, temp, g.o("i32.sub", g.get(len), g.i32(1)))));
        g.set(len, g.o("i32.add", g.get(pairs), g.o("i32.and", g.get(len), g.i32(1))));
      });
      g.when(
        g.get(n),
        () => storeScalar(t, out, g.i32(0), loadScalar(t, temp, g.i32(0))),
        () => storeScalar(t, out, g.i32(0), g.zeros(limbs(t))),
      );
      return;
    }
    // Scan: every complete level of the tree (level 0 is the scratch column, the rest follow in the level area), then
    // each prefix folded from its runs (rule.mjs prefixRuns), the smallest run first, as `run op accumulated`.
    const levels = g.tmp("i32", firstWord(`${s.column}\u0000levels`));
    scratch.push({ key: `${s.column}\u0000levels`, of: s.length.of, type: t });
    const src = g.tmp("i32", g.get(temp));
    const dst = g.tmp("i32", g.get(levels));
    const len = g.tmp("i32", g.get(n));
    g.loop(g.o("i32.ge_u", g.get(len), g.i32(2)), () => {
      const pairs = g.tmp("i32", g.o("i32.shr_u", g.get(len), g.i32(1)));
      level(src, dst, pairs);
      g.set(src, g.get(dst));
      g.set(dst, g.o("i32.add", g.get(dst), g.o("i32.mul", g.get(pairs), g.i32(c))));
      g.set(len, g.get(pairs));
    });
    strips(n, t, (start, end) =>
      steps(start, end, 1, g.i32(0), null, (i) => {
        const count = g.tmp("i32", g.o("i32.add", g.get(i), g.i32(1)));
        const j = g.tmp("i32", g.i32(0));
        const base = g.tmp("i32", g.get(temp));
        const levelLen = g.tmp("i32", g.get(n));
        const have = g.tmp("i32", g.i32(0));
        const acc = g.zeros(limbs(t));
        g.loop(g.o("i32.ne", g.o("i32.shr_u", g.get(count), g.get(j)), g.i32(0)), () => {
          g.when(g.o("i32.and", g.o("i32.shr_u", g.get(count), g.get(j)), g.i32(1)), () => {
            const node = loadScalar(t, base, g.o("i32.shl", g.o("i32.shr_u", g.get(count), g.o("i32.add", g.get(j), g.i32(1))), g.i32(1)));
            g.when(
              g.get(have),
              () => g.copyInto(acc, combineScalar(node, acc)),
              () => g.copyInto(acc, node),
            );
            g.set(have, g.i32(1));
          });
          g.set(base, g.sel(g.get(levels), g.o("i32.add", g.get(base), g.o("i32.mul", g.get(levelLen), g.i32(c))), g.o("i32.eqz", g.get(j))));
          g.set(levelLen, g.o("i32.shr_u", g.get(levelLen), g.i32(1)));
          g.set(j, g.o("i32.add", g.get(j), g.i32(1)));
        });
        storeScalar(t, out, g.get(i), acc);
      }),
    );
  };
  if (!grouped) for (const statement of rule.body) g.scoped(() => void statementOf(statement));
  else {
    // Each statement is emitted into the open group and kept if the group still fits; otherwise everything it made is
    // taken back and it goes to a new group, or, alone in its group, is emitted again with its expressions outlined.
    let held = 0;
    const openGroup = () => {
      const group = new FunctionBody([], []);
      main.op("call", m.add(group));
      g = new Gen(group, m);
      held = 0;
    };
    openGroup();
    for (const statement of rule.body) {
      if (m.split && held) openGroup();
      m.outline = m.split > 0;
      for (;;) {
        const marks = { f: g.f.mark(), m: m.mark(), slots: slots.size, phases: phases.length, maps: maps.length, scratch: scratch.length };
        g.scoped(() => void statementOf(statement));
        if (g.f.fits()) break;
        g.f.rewind(marks.f);
        m.rewind(marks.m);
        for (const key of [...slots.keys()].slice(marks.slots)) slots.delete(key);
        phases.length = marks.phases;
        maps.length = marks.maps;
        scratch.length = marks.scratch;
        if (held) openGroup();
        else if (!m.outline) m.outline = true;
        else throw new RangeError("wasm-simd128: a statement does not fit a function even outlined (JS API limits)");
      }
      held += 1;
    }
  }

  const functions = [main, ...m.helpers];
  if (!grouped && !functions.every((f) => f.fits())) return compileRule(rule, ctx, true);
  const bytes = encodeModule({ imports: m.imports, functions, exports: [{ name: "run", func: m.importedFunctions }] });
  const counts = new Map();
  for (const f of functions) for (const [op, count] of f.counts) counts.set(op, (counts.get(op) ?? 0) + count);
  return { bytes, slots, phases, scratch, maps, columns, counts, grouped, spillBytes: m.spillBytes, registersPerStep: Math.max(vectorSteps, 1) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Expressions, scalar (one element at index i) and vector (L elements from index i).

// One evaluation of a plan: each node's value while a step is still to read it (`left` counts those reads), the
// accumulators of the tables begun, and how many live values hold each local (a value may share locals with its
// operand's), so a local is given back only when no value still to be read holds it.
class Evaluation {
  constructor(plan, vector) {
    this.plan = plan;
    this.vector = vector;
    this.values = [];
    this.live = new Set();
    this.accumulators = new Map();
    this.left = [...plan.uses];
    this.holders = new Map();
  }
  localsOf(h) {
    return new Set(this.vector ? [h.v] : h.s);
  }
  hold(h) {
    for (const l of this.localsOf(h)) this.holders.set(l, (this.holders.get(l) ?? 0) + 1);
  }
  // A step's code by `ex`, in a scope of its own: its result, or nothing for a candidate taken into an accumulator.
  emit(ex, step, idx) {
    const f = ex.g.f;
    f.openScope();
    const h = this.vector ? ex.vectorStep(this, step, idx) : ex.scalarStep(this, step, idx);
    f.closeScope(h === undefined ? [] : [...this.localsOf(h)]);
    return h;
  }
  // A step done in `f`: its result kept, and the values it read for the last time given back.
  record(step, h, f) {
    if (step.part === "start") this.accumulators.set(step.node, h);
    if (step.part === "end") this.accumulators.delete(step.node);
    if (step.part === "value" || step.part === "end") {
      this.values[step.node] = h;
      this.live.add(step.node);
      this.hold(h);
    }
    for (const j of step.reads) {
      this.left[j] -= 1;
      if (this.left[j]) continue;
      const free = [];
      for (const l of this.localsOf(this.values[j])) {
        const n = this.holders.get(l) - 1;
        if (n) this.holders.set(l, n);
        else {
          this.holders.delete(l);
          free.push(l);
        }
      }
      this.values[j] = undefined;
      this.live.delete(j);
      f.release(free);
    }
  }
  // The distinct locals of the live values and the accumulators, and of `also` (a result about to be kept).
  locals(also) {
    const out = new Set(this.holders.keys());
    for (const h of this.accumulators.values()) for (const l of this.localsOf(h)) out.add(l);
    if (also) for (const l of this.localsOf(also)) out.add(l);
    return [...out];
  }
  // The live values and accumulators moved to other locals (into a function, or back from one): `map` names each
  // local's new one.
  remap(map) {
    const to = (h) => (this.vector ? { v: map.get(h.v) } : { s: h.s.map((l) => map.get(l)) });
    for (const [node, h] of this.accumulators) this.accumulators.set(node, to(h));
    this.holders = new Map();
    for (const j of this.live) {
      this.values[j] = to(this.values[j]);
      this.hold(this.values[j]);
    }
  }
}

class Expr {
  constructor(g, m, cols, mapSlots, vec) {
    this.g = g;
    this.m = m;
    this.cols = cols;
    this.mapSlots = mapSlots;
    this.vec = vec;
  }
  // An op's scalar code is a helper function of the module, one per op and type, called with the operands' limbs:
  // the code of an op is emitted once however often the rule uses it, and the caller holds only the results.
  callOp(key, args, build) {
    const g = this.g;
    const params = args.flatMap((a) => a.s.map(() => "i64"));
    const { index, results } = this.m.opHelper(key, params, (h) => {
      let at = 0;
      const handles = args.map((a) => {
        const p = h.params(a.s.length, at);
        at += a.s.length;
        return p;
      });
      return build(h, handles);
    });
    return g.callLimbs(index, args.flatMap((a) => g.args(a)), results);
  }
  // The scalar meaning of an op on operands already read as the op's type (wordUnary, wordBinary, wordFma).
  binaryScalar(op, t, a, b) {
    const g = this.g;
    return this.callOp(`binary ${op} ${typeKey(t)}`, [g.as(a, t), g.as(b, t)], (h, [A, B]) => (t.float ? h.floatBinary(op, t, A, B) : h.intBinary(op, t, A, B)));
  }
  unaryScalar(op, t, a, target) {
    const g = this.g;
    const A = g.as(a, t);
    if (op === "bitcast") return A;
    if (op === "convert") return this.callOp(`convert ${typeKey(t)} ${typeKey(target)}`, [A], (h, [x]) => h.convert(t, target, x));
    return this.callOp(`unary ${op} ${typeKey(t)}`, [A], (h, [x]) => (t.float ? h.floatUnary(op, t, x) : h.intUnary(op, t, x)));
  }
  ternaryScalar(op, t, a, b, c) {
    const g = this.g;
    if (op === "select") return g.selectH(g.as(b, t), g.as(c, t), g.o("i32.eqz", g.mlIsZero(a)));
    return this.callOp(`ternary ${op} ${typeKey(t)}`, [g.as(a, t), g.as(b, t), g.as(c, t)], (h, [A, B, C]) => h.fma(t, A, B, C));
  }
  // A column's base and length (read from its slot where they are used) and its type.
  column(name) {
    const { at, type } = this.cols.get(name);
    return { base: slotWord(this.g, at), len: slotWord(this.g, at + INDEX_BYTES), type };
  }
  // The element at index `idx` (an i32 local) of a column, the index taken modulo its length; zero when empty.
  readScalar(column, idx) {
    const g = this.g;
    const { base, len, type } = this.column(column);
    const safe = g.sel(g.get(len), g.i32(1), g.get(len));
    const at = g.tmp("i32", g.sel(g.get(idx), g.o("i32.rem_u", g.get(idx), safe), g.o("i32.lt_u", g.get(idx), g.get(len))));
    return this.orZero(type, len, this.load(type, base, at));
  }
  orZero(type, len, h) {
    const g = this.g;
    return g.selectH(h, g.zeros(limbs(type)), g.get(len));
  }
  load(type, base, at) {
    const g = this.g;
    const c = containerBytes(type);
    const addr = g.tmp("i32", g.o("i32.add", g.get(base), g.o("i32.mul", g.get(at), g.i32(c))));
    if (limbs(type) > 1) return g.many(Array.from({ length: limbs(type) }, (_, l) => g.oi("i64.load", [{ offset: l * LIMB_BYTES }], g.get(addr))));
    return g.one(g.oi(c === LIMB_BYTES ? "i64.load" : `i64.load${c * BITS_PER_BYTE}_u`, [{}], g.get(addr)));
  }
  // The column at (scale * i + offset) mod n, scale and offset already reduced mod n by the host (each below n, so
  // the sum fits 64 bits for any 32-bit index).
  readAtScalar(e, idx) {
    const g = this.g;
    const { base, len, type } = this.column(e.column);
    if (e.map.gather) return this.gatherScalar(e, idx);
    const scale = slotWord(g, this.mapSlots.get(e));
    const offset = slotWord(g, this.mapSlots.get(e) + INDEX_BYTES);
    const n = g.tmp("i64", g.sel(g.o("i64.extend_i32_u", g.get(len)), g.i64(1), g.get(len)));
    const u = (l) => g.o("i64.extend_i32_u", g.get(l));
    const at = g.tmp("i32", g.o("i32.wrap_i64", g.o("i64.rem_u", g.o("i64.add", g.o("i64.mul", u(scale), u(idx)), u(offset)), g.get(n))));
    return this.orZero(type, len, this.load(type, base, at));
  }
  // The column at the word the index column holds at `idx` (read as `read` reads it), modulo the column's length:
  // Horner over the word's limbs, each step (acc * 2^64 + limb) mod n with 2^64 mod n = (2^64 - n) mod n. Every
  // value stays below 2^33, n being an i32 length.
  gatherScalar(e, idx) {
    const g = this.g;
    const { base, len, type } = this.column(e.column);
    const word = this.readScalar(e.map.gather.column, idx);
    const n = g.tmp("i64", g.sel(g.o("i64.extend_i32_u", g.get(len)), g.i64(1), g.get(len)));
    const radix = g.tmp("i64", g.o("i64.rem_u", g.o("i64.sub", g.i64(0), g.get(n)), g.get(n)));
    const acc = g.tmp("i64", g.i64(0));
    for (let i = word.s.length - 1; i >= 0; i--)
      g.set(acc, g.o("i64.rem_u", g.o("i64.add", g.o("i64.rem_u", g.o("i64.mul", g.get(acc), g.get(radix)), g.get(n)), g.o("i64.rem_u", g.v(word, i), g.get(n))), g.get(n)));
    const at = g.tmp("i32", g.o("i32.wrap_i64", g.get(acc)));
    return this.orZero(type, len, this.load(type, base, at));
  }
  laneScalar(t, idx) {
    const g = this.g;
    const index = g.one(g.o("i64.extend_i32_u", g.get(idx)));
    const indexType = { integer: { bits: LIMB_BITS, signed: false } };
    if (t.boolean) return g.one(g.o("i64.and", g.v(index), g.i64(1)));
    return this.unaryScalar("convert", indexType, index, t);
  }
  // A plan's value at index `idx` (an i32 local), one element (`vector` false) or L elements from it: its steps in order,
  // each in a scope of its own, each node's result given back after the last step that reads it. Only the root's
  // locals stay taken. In a module built to outline (an expression too large for one function), the steps run in
  // functions of their own, as many steps to each as the engine's limits take.
  value(plan, idx, vector) {
    const f = this.g.f;
    const run = new Evaluation(plan, vector);
    f.openScope();
    if (this.m.outline) this.outlined(run, idx);
    else for (const step of plan.steps) run.record(step, run.emit(this, step, idx), f);
    const h = run.values[plan.root];
    f.closeScope([...run.localsOf(h)]);
    return h;
  }
  // The steps of `run` in functions called from this one: each takes the index and the live values' locals and gives
  // back those live after its steps. A step's code is kept only if the function, given back what is then live, stays
  // within LIMITS; otherwise it is taken back and starts the next function. Live values more than a function takes as
  // parameters or gives as results pass through the spill area in memory instead, laid out one after another.
  outlined(run, idx) {
    const caller = this.g.f;
    const m = this.m;
    const steps = run.plan.steps;
    const IDX = 0; // the callee's first parameter
    const spilled = (count, limit) => count > limit;
    // Locals of `f` (by `g`) stored to, or values loaded from, the spill area.
    const offsets = (types) => {
      const out = [0];
      for (const t of types) out.push(out.at(-1) + m.valueBytes(t));
      return out;
    };
    const spill = (g, locals, types) => {
      const at = offsets(types);
      locals.forEach((l, i) => g.oi(`${types[i]}.store`, [{ offset: at[i] }], slotWord(g, m.spillAt()), g.get(l))());
    };
    const unspill = (g, types) => {
      const at = offsets(types);
      return types.map((t, i) => g.tmp(t, g.oi(`${t}.load`, [{ offset: at[i] }], slotWord(g, m.spillAt()))));
    };
    const reserve = (types) => (m.spillBytes = Math.max(m.spillBytes, offsets(types).at(-1)));
    // How the callee gives back `outputs`: as results, or through the spill area.
    const giveBack = (f, g, outputs) => {
      const types = outputs.map((l) => f.typeOf(l));
      if (spilled(outputs.length, LIMITS.results)) return spill(g, outputs, types);
      for (const l of outputs) f.op("local.get", l);
    };
    const giveBackBytes = (f, outputs) => {
      const scratch = new FunctionBody(f.params, []);
      scratch.locals = f.locals;
      giveBack(scratch, new Gen(scratch, m), outputs);
      return scratch.code.length;
    };
    let at = 0;
    while (at < steps.length) {
      const inputs = run.locals();
      const types = inputs.map((l) => caller.typeOf(l));
      const spillIn = spilled(IDX + 1 + inputs.length, LIMITS.params);
      const callee = new FunctionBody([caller.typeOf(idx), ...(spillIn ? [] : types)], []);
      const index = m.add(callee);
      const g = new Gen(callee, m);
      const ex = new Expr(g, m, this.cols, this.mapSlots, this.vec && new VecGen(g, this.vec.VB, this.vec.W));
      callee.openScope();
      const into = spillIn ? unspill(g, types) : inputs.map((_, i) => IDX + 1 + i);
      run.remap(new Map(inputs.map((l, i) => [l, into[i]])));
      const first = at;
      while (at < steps.length && !(m.split && at - first >= m.split)) {
        const step = steps[at];
        const mark = callee.mark();
        const h = run.emit(ex, step, IDX);
        const out = run.locals(h);
        const fits = callee.size(giveBackBytes(callee, out)) <= LIMITS.bodyBytes && callee.params.length + callee.locals.length <= LIMITS.locals;
        if (!fits) {
          if (at === first) throw new RangeError("wasm-simd128: one step of an expression does not fit a function (JS API limits)");
          callee.rewind(mark);
          break;
        }
        run.record(step, h, callee);
        at += 1;
      }
      const outputs = run.locals();
      const outTypes = outputs.map((l) => callee.typeOf(l));
      const spillOut = spilled(outputs.length, LIMITS.results);
      giveBack(callee, g, outputs);
      if (spillOut) reserve(outTypes);
      else callee.results = outTypes;
      if (spillIn) {
        reserve(types);
        spill(this.g, inputs, types);
      }
      caller.op("local.get", idx);
      if (!spillIn) for (const l of inputs) caller.op("local.get", l);
      caller.op("call", index);
      caller.release(inputs);
      let fresh;
      if (spillOut) fresh = unspill(this.g, outTypes);
      else {
        fresh = outTypes.map((t) => caller.local(t));
        for (let i = fresh.length - 1; i >= 0; i--) caller.op("local.set", fresh[i]);
      }
      run.remap(new Map(outputs.map((l, i) => [l, fresh[i]])));
    }
  }
  // One step of a plan, lane by lane: a node's value from its operands' (or a table's accumulator begun, a candidate
  // taken into it, or the table's value).
  scalarStep(run, step, idx) {
    const g = this.g;
    const { values, plan } = run;
    const { kind, e, operands } = plan.nodes[step.node];
    if (kind === "table") {
      const t = plan.types[step.node];
      const acc = run.accumulators.get(step.node);
      const selector = values[operands[0]];
      if (step.part === "start") return g.zeros(limbs(t));
      if (step.part === "take") g.copyInto(acc, g.selectH(g.as(values[step.candidate], t), acc, g.mlEq(selector, g.constBits(selector.s.length, step.k))));
      return step.part === "end" ? acc : undefined;
    }
    const [a, b, c] = operands.map((j) => values[j]);
    switch (kind) {
      case "constant":
        return g.constant(e.type, e.value);
      case "lane":
        return this.laneScalar(e.type, idx);
      case "read":
        return this.readScalar(e.column, idx);
      case "readAt":
        return this.readAtScalar(e, idx);
      case "unary":
        return this.unaryScalar(e.op, e.type, a, e.target);
      case "binary":
        return this.binaryScalar(e.op, e.type, a, b);
      case "ternary":
        return this.ternaryScalar(e.op, e.type, a, b, c);
    }
    throw new Error(`wasm-simd128 has no expression ${kind}`);
  }

  // -- vector
  // A leaf or op with no v128 form: lane by lane with the scalar code, each lane at its own element index.
  perLane(idx, args, scalar) {
    const g = this.g;
    return this.vec.laneWise(args, (sargs, lane) => {
      const at = g.tmp("i32", g.o("i32.add", g.get(idx), g.i32(lane)));
      return scalar(sargs, at);
    });
  }
  // One step of a plan, L lanes at once (as scalarStep).
  vectorStep(run, step, idx) {
    const g = this.g;
    const V = this.vec;
    const { values, plan } = run;
    const { kind, e, operands } = plan.nodes[step.node];
    if (kind === "table") {
      const acc = run.accumulators.get(step.node);
      if (step.part === "start") return V.tmp(V.splat(0));
      if (step.part === "take") g.set(acc.v, g.o("v128.bitselect", V.get(values[step.candidate]), V.get(acc), g.o(`${V.shape}.eq`, V.get(values[operands[0]]), V.splat(step.k))));
      return step.part === "end" ? acc : undefined;
    }
    const [a, b, c] = operands.map((j) => values[j]);
    switch (kind) {
      case "constant":
        return V.tmp(V.splat(BigInt(e.value) & mask(elementBits(e.type))));
      case "lane": {
        if (!isIntLike(e.type)) return this.perLane(idx, [], (_, at) => this.laneScalar(e.type, at));
        const splat = V.W === LIMB_BYTES ? g.o(`${V.shape}.splat`, g.o("i64.extend_i32_u", g.get(idx))) : g.o(`${V.shape}.splat`, g.get(idx));
        const iota = g.oi("v128.const", [Array.from({ length: V.L }, (_, l) => V.bytesOf(l).slice(0, V.W)).flat()]);
        return V.tmp(V.wrap(elementBits(e.type), g.o(`${V.shape}.add`, splat, iota)));
      }
      case "read": {
        const { base, type } = this.column(e.column);
        return V.tmp(V.load(base, g.get(idx), containerBytes(type)));
      }
      case "readAt":
        return this.perLane(idx, [], (_, at) => this.readAtScalar(e, at));
      case "unary":
        return this.unaryVector(e.op, e.type, a, e.target);
      case "binary":
        return this.binaryVector(e.op, e.type, a, b, e.right.constant ? BigInt(e.right.constant.value) : null);
      case "ternary":
        if (e.op === "select") return V.tmp(g.o("v128.bitselect", V.get(c), V.get(b), V.isZero(V.get(a))));
        if (isIntLike(e.type) && V.W > 1) return V.tmp(V.wrap(elementBits(e.type), g.o(`${V.shape}.add`, g.o(`${V.shape}.mul`, V.get(a), V.get(b)), V.get(c))));
        return V.laneWise([a, b, c], ([x, y, z]) => this.ternaryScalar(e.op, e.type, x, y, z));
    }
    throw new Error(`wasm-simd128 has no expression ${kind}`);
  }
  binaryVector(op, t, a, b, right = null) {
    const g = this.g;
    const V = this.vec;
    const S = V.shape;
    const fallback = () => V.laneWise([a, b], ([x, y]) => this.binaryScalar(op, t, x, y));
    const A = V.get(a);
    const B = V.get(b);
    if (t.float) {
      const fmt = this.m.format(t);
      if (BIT_OPS2.includes(op)) return this.binaryVector(op, fmt.word, a, b, right);
      if (OVERFLOWS.includes(op)) return V.tmp(V.splat(0));
      if (op === "copySign") return V.tmp(g.o("v128.or", g.o("v128.and", A, V.splat(mask(fmt.bits - 1))), g.o("v128.and", B, V.splat(fmt.sign))));
      const fs = V.floatShape(t, fmt);
      if (!fs) return fallback();
      if (FCMP[op]) return V.tmp(V.toMask(g.o(`${fs}.${FCMP[op]}`, A, B)));
      if (["add", "sub", "mul", "div", "min", "max"].includes(op)) return V.canonical(fs, fmt, g.o(`${fs}.${WOP[op]}`, A, B));
      return fallback();
    }
    const { b: bits, signed } = intInfo(t);
    const wide = V.W === LIMB_BYTES;
    const sx = (x) => (signed ? V.sext(bits, x) : x);
    const flip = (x) => (signed || bits < LIMB_BITS ? sx(x) : g.o("v128.xor", x, V.splat(1n << BigInt(TOP_BIT))));
    switch (op) {
      case "add":
      case "sub":
        return V.tmp(V.wrap(bits, g.o(`${S}.${op}`, A, B)));
      case "mul":
        return V.W === 1 ? fallback() : V.tmp(V.wrap(bits, g.o(`${S}.mul`, A, B)));
      case "and":
      case "or":
      case "xor":
        return V.tmp(g.o(`v128.${op}`, A, B));
      case "copySign":
        return a;
      case "eq":
      case "ne":
        return V.tmp(V.toMask(g.o(`${S}.${op}`, A, B)));
      case "lt":
      case "le":
      case "gt":
      case "ge":
        // i64x2 compares are signed only: unsigned values under 64 bits are already non-negative; 64-bit ones have
        // their top bit flipped.
        if (!wide) return V.tmp(V.toMask(g.o(`${S}.${op}_${signed ? "s" : "u"}`, sx(A), sx(B))));
        return V.tmp(V.toMask(g.o(`${S}.${op}_s`, flip(A), flip(B))));
      case "min":
      case "max": {
        if (!wide) return V.tmp(V.wrap(bits, g.o(`${S}.${op}_${signed ? "s" : "u"}`, sx(A), sx(B))));
        // min gives a only when a < b (else b), max gives b unless b < a: the model's choice on ties.
        if (op === "min") return V.tmp(g.o("v128.bitselect", A, B, g.o(`${S}.lt_s`, flip(A), flip(B))));
        return V.tmp(g.o("v128.bitselect", A, B, g.o(`${S}.lt_s`, flip(B), flip(A))));
      }
      case "shl":
      case "shr":
      case "rotl":
      case "rotr": {
        if (right === null) return fallback();
        // A constant amount: one shift for every lane.
        let s = Number((right & mask(bits)) % BigInt(bits));
        if (op === "rotr") s = (bits - s) % bits;
        if (op === "shl") return V.tmp(V.wrap(bits, g.o(`${S}.shl`, A, g.i32(s))));
        if (op === "shr") return V.tmp(signed ? V.wrap(bits, g.o(`${S}.shr_s`, V.sext(bits, A), g.i32(s))) : g.o(`${S}.shr_u`, A, g.i32(s)));
        if (s === 0) return a;
        return V.tmp(V.wrap(bits, g.o("v128.or", g.o(`${S}.shl`, A, g.i32(s)), g.o(`${S}.shr_u`, A, g.i32(bits - s)))));
      }
    }
    return fallback();
  }
  unaryVector(op, t, a, target) {
    const g = this.g;
    const V = this.vec;
    const S = V.shape;
    const A = V.get(a);
    const fallback = () => V.laneWise([a], ([x]) => this.unaryScalar(op, t, x, target));
    if (op === "bitcast") return a;
    if (op === "convert") {
      const u = target;
      if (u.boolean && isIntLike(t)) return V.tmp(g.o("v128.xor", V.toMask(V.isZero(A)), V.splat(1)));
      if (isIntLike(t) && isIntLike(u)) {
        const s = intInfo(t);
        const d = intInfo(u);
        if (d.b <= s.b) return V.tmp(V.wrap(d.b, A));
        return s.signed ? V.tmp(V.wrap(d.b, V.sext(s.b, A))) : a;
      }
      if (isIntLike(t) && u.float && V.W === INDEX_BYTES) {
        const fmt = this.m.format(u);
        const fs = V.floatShape(u, fmt);
        const s = intInfo(t);
        if (fs && fmt.kind === "f32" && s.b <= TYPE_BITS.i32) {
          if (s.signed) return V.tmp(g.o(`${fs}.convert_${S}_s`, V.sext(s.b, A)));
          return V.tmp(g.o(`${fs}.convert_${S}_${s.b < TYPE_BITS.i32 ? "s" : "u"}`, A));
        }
      }
      if (t.float && u.integer && V.W === INDEX_BYTES) {
        const fmt = this.m.format(t);
        const fs = V.floatShape(t, fmt);
        const d = intInfo(u);
        if (fs && fmt.kind === "f32" && d.b <= TYPE_BITS.i32) {
          let x = g.o(`${S}.trunc_sat_${fs}_${d.signed ? "s" : "u"}`, A);
          if (d.b < TYPE_BITS.i32) {
            if (d.signed) x = g.o(`${S}.min_s`, g.o(`${S}.max_s`, x, V.splat(-(1n << BigInt(d.b - 1)) & mask(V.laneBits()))), V.splat((1n << BigInt(d.b - 1)) - 1n));
            else x = g.o(`${S}.min_u`, x, V.splat(mask(d.b)));
            x = V.wrap(d.b, x);
          }
          return V.tmp(x);
        }
      }
      return fallback();
    }
    if (t.float) {
      const fmt = this.m.format(t);
      if (BIT_OPS1.includes(op)) return this.unaryVector(op, fmt.word, a, target);
      if (op === "neg") return V.tmp(g.o("v128.xor", A, V.splat(fmt.sign)));
      if (op === "abs") return V.tmp(g.o("v128.and", A, V.splat(mask(fmt.bits - 1))));
      const fs = V.floatShape(t, fmt);
      if (fs && WOP[op]) return V.canonical(fs, fmt, g.o(`${fs}.${WOP[op]}`, A));
      return fallback();
    }
    const { b: bits, signed } = intInfo(t);
    switch (op) {
      case "not":
        return V.tmp(g.o("v128.xor", A, V.splat(mask(bits))));
      case "neg":
        return V.tmp(V.wrap(bits, g.o(`${S}.neg`, A)));
      case "succ":
        return V.tmp(V.wrap(bits, g.o(`${S}.add`, A, V.splat(1))));
      case "pred":
        return V.tmp(V.wrap(bits, g.o(`${S}.sub`, A, V.splat(1))));
      case "abs":
        return signed ? V.tmp(V.wrap(bits, g.o(`${S}.abs`, V.sext(bits, A)))) : a;
      case "popcount": {
        if (V.W > INDEX_BYTES) return fallback();
        let x = g.o(`${intShape(V.VB, 1)}.popcnt`, A);
        for (let w = 1; w < V.W; w *= 2) x = g.o(`${intShape(V.VB, w * 2)}.extadd_pairwise_${intShape(V.VB, w)}_u`, x);
        return V.tmp(x);
      }
      case "sqrt":
      case "ceil":
      case "floor":
      case "trunc":
      case "nearest":
        return a;
    }
    return fallback();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The engine's facts, read once: does v128 validate, how many bytes it holds, and the page size of linear memory.

function probeModule(simd) {
  const f = new FunctionBody([], []);
  if (simd) f.op("i32.const", 0).op("i32.const", -1).op("i8x16.splat").op("v128.store", {});
  return encodeModule({ imports: [{ module: "host", name: "memory", memory: { min: 1 } }], functions: [f], exports: [{ name: "probe", func: 0 }] });
}

async function probe() {
  // The page size: one page of memory, measured (the spec fixes it at 64 KiB; custom page sizes are not standard).
  const pageBytes = new WebAssembly.Memory({ initial: 1 }).buffer.byteLength;
  const bytes = probeModule(true);
  if (!WebAssembly.validate(bytes)) return { simd: false, vectorBytes: 1, pageBytes, source: "wasm v128 does not validate here (WebAssembly.validate); scalar code only" };
  const memory = new WebAssembly.Memory({ initial: 1 });
  const { instance } = await WebAssembly.instantiate(bytes, { host: { memory } });
  instance.exports.probe();
  const filled = new Uint8Array(memory.buffer).findIndex((b) => b === 0);
  return { simd: true, vectorBytes: filled, pageBytes, source: "wasm v128, WebAssembly.validate; bytes measured by a v128.store of an all-ones i8x16.splat" };
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Open the wasm simd128 backend: { name, vectorBytes, source, take(n, type), run(rule, operands, { take }), inspect }.
 * Options for tests: `softBinary32` / `softBinary64` lower that format with the soft-float code, `noShortcut` turns off
 * the binary64 shortcut for narrow formats, `split` (a count) puts each statement in a function of its own and each
 * expression in functions of that many steps, as a rule too large for one function is built.
 */
export async function openWasm(options = {}) {
  const { simd, vectorBytes, pageBytes, source } = await probe();
  const ctx = { simd, vectorBytes, options };
  // One compiled module per rule, held only while the rule object is alive (`byRule`, a WeakMap), and the warm
  // program: the last one run, whose instance and memory are kept for its next run, found by κ for another object of
  // the same rule. Running another program releases them, so memory is held for one program at a time. (No WeakRef:
  // its target is kept alive until the job that made or read it ends, so a loop of runs that never yields would keep
  // every program.)
  const byRule = new WeakMap();
  let warm = null;
  const compiled = (rule) => {
    if (byRule.has(rule)) return byRule.get(rule);
    const key = ruleKappa(rule);
    let entry = warm?.key === key ? warm : null;
    if (!entry) {
      const { bytes, counts, ...c } = compileRule(rule, ctx);
      entry = { ...c, key, module: new WebAssembly.Module(bytes), instance: null, memory: null, pick: null, report: { bytes, counts } };
    }
    byRule.set(rule, entry);
    return entry;
  };
  // The entry's instance on a memory of its own, made for this run unless it is the warm program's.
  const instantiate = (entry) => {
    if (warm !== entry) {
      if (warm) {
        warm.instance = null;
        warm.memory = null;
      }
      warm = entry;
    }
    if (entry.instance) return;
    const memory = new WebAssembly.Memory({ initial: 0 });
    const host = {
      memory,
      take: (remaining, phase) => {
        const count = entry.pick(remaining, entry.phases[phase]);
        if (!(Number.isInteger(count) && count >= 1 && count <= remaining)) throw new RangeError(`take(${remaining}) answered ${count}`);
        return count;
      },
    };
    entry.memory = memory;
    entry.instance = new WebAssembly.Instance(entry.module, { host });
  };
  // Lanes of one v128 for a type's container, times the vectors a step of the module holds.
  const lanesFor = (type) => (simd ? Math.max(1, Math.floor(vectorBytes / containerBytes(type))) : 1);
  let registersPerStep = 1;
  const take = (n, type) => Math.min(n, lanesFor(type) * registersPerStep);

  function run(rule, operands, { take: chosen } = {}) {
    const c = compiled(rule);
    // The module's bytes and counts are for inspect only; a run does not keep them.
    c.report = null;
    instantiate(c);
    registersPerStep = c.registersPerStep;
    const types = c.columns;
    // Lengths: inputs from their bytes, statements from the column they run over.
    const lengths = new Map();
    for (const { column, type } of rule.inputs) {
      const bytes = operands.get(column);
      if (!bytes) throw new Error(`no operand for ${column}`);
      const size = elementBytes(type);
      if (bytes.length % size !== 0) throw new RangeError(`${bytes.length} bytes are not whole ${typeKey(type)} elements`);
      const spare = elementBits(type) % BITS_PER_BYTE;
      if (spare) for (let i = size - 1; i < bytes.length; i += size) if (bytes[i] >> spare) throw new RangeError(`operand ${column} is not canonical: element ${(i - size + 1) / size} has high bits set`);
      lengths.set(column, bytes.length / size);
    }
    for (const statement of rule.body) {
      const [kind] = Object.keys(statement);
      const s = statement[kind];
      lengths.set(s.column, kind === "reduce" ? 1 : lengths.get(s.length.of));
    }
    const regions = new Map();
    const words = new Map();
    for (const [key] of c.slots) {
      const map = c.maps.find((x) => x.key === key);
      if (map) {
        // The map reduced modulo the column's length (rule.mjs: indices are taken modulo it).
        const n = BigInt(lengths.get(map.column));
        const mod = (v) => (n === 0n ? 0n : ((BigInt(v) % n) + n) % n);
        const [scale, offset] = map.map.affine ? [map.map.affine.scale, map.map.affine.offset] : [1n, map.map.rotate.by];
        words.set(key, [Number(mod(scale)), Number(mod(offset))]);
        continue;
      }
      if (key === SPILL) {
        regions.set(key, { type: null, count: c.spillBytes, stride: 1 });
        continue;
      }
      const sc = c.scratch.find((x) => x.key === key);
      const type = sc ? sc.type : types.get(key);
      regions.set(key, { type, count: sc ? lengths.get(sc.of) : lengths.get(key), stride: containerBytes(type) });
    }
    // Layout: the slot table, then each column aligned to the vector size, then one element's slack for reads of
    // empty columns.
    const align = (x) => Math.ceil(x / vectorBytes) * vectorBytes;
    let cursor = align(c.slots.size * SLOT_BYTES);
    let slack = 0;
    for (const r of regions.values()) {
      r.offset = cursor;
      cursor = align(cursor + r.count * r.stride);
      slack = Math.max(slack, r.stride);
    }
    const total = cursor + slack;
    const pages = Math.ceil(total / pageBytes);
    const have = c.memory.buffer.byteLength / pageBytes;
    if (pages > have) c.memory.grow(pages - have);
    const view = new DataView(c.memory.buffer);
    const heap = new Uint8Array(c.memory.buffer);
    const LITTLE = true; // wasm memory is little-endian (spec: "Memory Instructions")
    for (const [key, r] of regions) words.set(key, [r.offset, r.count]);
    for (const [key, [first, second]] of words) {
      const at = c.slots.get(key) * SLOT_BYTES;
      view.setUint32(at, first, LITTLE);
      view.setUint32(at + INDEX_BYTES, second, LITTLE);
    }
    for (const { column, type } of rule.inputs) {
      const bytes = operands.get(column);
      const { offset, stride, count } = regions.get(column);
      const size = elementBytes(type);
      if (size === stride) heap.set(bytes, offset);
      else {
        // Container bytes above the element's are zero: the memory may be the warm program's, reused.
        heap.fill(0, offset, offset + count * stride);
        for (let i = 0; i < count; i++) heap.set(bytes.subarray(i * size, (i + 1) * size), offset + i * stride);
      }
    }
    c.pick = chosen ?? take;
    try {
      c.instance.exports.run();
    } finally {
      c.pick = null;
    }
    const outputs = new Map();
    for (const column of rule.outputs) {
      const { offset, count, type, stride } = regions.get(column);
      const size = elementBytes(type);
      const out = new Uint8Array(count * size);
      for (let i = 0; i < count; i++) out.set(heap.subarray(offset + i * stride, offset + i * stride + size), i * size);
      outputs.set(column, out);
    }
    return outputs;
  }

  /** The emitted module of a rule: its κ, its bytes and how often each instruction appears, vector ones marked; whether
   * its statements were grouped into functions, and the bytes of its spill area. */
  function inspect(rule) {
    const c = compiled(rule);
    // The bytes and counts kept from compiling, or compiled again (a run lets them go).
    let report = c.report;
    const read = () => (report ??= compileRule(rule, ctx));
    return {
      kappa: c.key,
      registersPerStep: c.registersPerStep,
      grouped: c.grouped,
      spillBytes: c.spillBytes,
      get bytes() {
        return read().bytes;
      },
      get counts() {
        return read().counts;
      },
      get vectorOps() {
        return new Map([...read().counts].filter(([op]) => isVectorOp(op)));
      },
    };
  }

  return { name: "wasm-simd128", vectorBytes, source, take, run, inspect, pageBytes, gather: true };
}
