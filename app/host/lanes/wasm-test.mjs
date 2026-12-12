// Tests for the wasm simd128 backend (lanes/wasm.mjs). Run: node lanes/wasm-test.mjs (from app/host).
//
// 1. Every rule runs at takes 1, 2, 3, 4, 7, 16, 64, 1000 and the backend's default; every take must give the same
//    bytes.
// 2. The bytes are checked against an oracle written here for the test only: a BigInt transcription of the model's
//    definitions, lanes/src/Ops.lex.tex (intUnary, intBinary, floatUnary, floatBinary, convertWord, wordFma) over
//    core/src/Float.lex.tex (floatRound, floatSumCore, floatAdd ... floatConvert) and core/src/Bits.lex.tex, one
//    definition per function below with the model's names, `prim subtract` as truncated subtraction. Reductions use
//    rule.mjs's left-balanced tree (leftSplit) and scans its prefixRuns. (The model's own runner, lanes/reference.mjs,
//    needs a LexLean snapshot, so it is not this test's oracle.)
// 3. Every Op1, Op2 and Op3 on integers of 1, 7, 8, 12, 16, 32, 64, 65 and 130 bits (signed and unsigned), on the
//    boolean, and on floats binary16, bfloat16, binary32, binary64, binary128, binary256 and the odd formats e4 f3,
//    e5 f2, e2 f1, e11 f40, and exponent fields past a limb (e62 f10, e64 f3, e100 f20); reductions and scans by
//    every Op2 that is not a truth, including zero elements; operands narrower than the op's type; index maps with
//    scales and offsets beyond i64; conversions between every pair.
// 4. Hand-checked corner values.
// 5. binary32 and binary64 lowered by soft-float, and the narrow formats without the binary64 shortcut, agree with
//    the oracle too.
// 6. A summary of the v128 instructions in the emitted modules.
import { openWasm } from "./wasm.mjs";
import { LIMITS } from "./wasm-encode.mjs";
import { operandsFor } from "./identity.mjs";
import { BITS_PER_BYTE, BOOLEAN, columnBytes, columnValues, CONVERSIONS, elementBits, elementBytes, leftSplit, OP1, OP2, OP3, prefixRuns, checkRule, TRUTHS, typeKey } from "./rule.mjs";
import { blake3 } from "prism-code";

const int = (bits, signed = false) => ({ integer: { bits, signed } });
const float = (exponent, fraction) => ({ float: { exponent, fraction } });
const F32 = float(8, 23);
const F64 = float(11, 52);
const F16 = float(5, 10);
const BF16 = float(8, 7);
const F128 = float(15, 112);
const F256 = float(19, 236);
const read = (column) => ({ read: { column } });
const k = (type, value) => ({ constant: { type, value: BigInt(value) } });
const bin = (op, type, left, right) => ({ binary: { op, type, left, right } });
const un = (op, type, arg, target) => ({ unary: target ? { op, type, arg, target } : { op, type, arg } });
const tern = (op, type, a, b, c) => ({ ternary: { op, type, a, b, c } });
const assign = (column, type, of, expression) => ({ assign: { column, type, length: { of }, expression } });
const reduce = (column, op, type, of, expression) => ({ reduce: { column, op, type, length: { of }, expression } });
const scan = (column, op, type, of, expression) => ({ scan: { column, op, type, length: { of }, expression } });
const ruleOf = (inputs, body) => ({ inputs, outputs: body.map((s) => Object.values(s)[0].column), body });

let failures = 0;
const fail = (what) => {
  failures += 1;
  if (failures <= 60) console.log(`FAIL ${what}`);
};
const hex = (v) => (v === undefined ? "nothing" : `0x${v.toString(16)}`);

// ---------------------------------------------------------------------------------------------------------------------
// The oracle: core/src/Bits.lex.tex and core/src/Float.lex.tex, transcribed. Every number is a BigInt (a Nat).

const N = (x) => BigInt(x);
const pow2 = (k) => 1n << N(k);
const monus = (a, b) => (a > b ? a - b : 0n); // prim subtract on Nat
const wrapBits = (bits, v) => v % pow2(bits);
const allOnes = (bits) => pow2(bits) - 1n;
const signBit = (bits) => pow2(N(bits) - 1n);
const bitLen = (x) => N(x === 0n ? 0 : x.toString(2).length); // floatBits x x
const signedOf = (bits, signed, repr) => {
  const negative = signed && signBit(bits) <= repr;
  return { negative, magnitude: negative ? pow2(bits) - repr : repr };
};
const reprOf = (bits, { negative, magnitude }) => {
  const m = wrapBits(bits, magnitude);
  return negative && m !== 0n ? pow2(bits) - m : m;
};
const fitsIn = (bits, signed, { negative, magnitude }) =>
  signed ? (negative ? magnitude <= signBit(bits) : magnitude + 1n <= signBit(bits)) : (!negative || magnitude === 0n) && magnitude + 1n <= pow2(bits);
const signedAdd = (a, b) =>
  a.negative === b.negative
    ? { negative: a.negative, magnitude: a.magnitude + b.magnitude }
    : b.magnitude <= a.magnitude
      ? { negative: a.negative, magnitude: a.magnitude - b.magnitude }
      : { negative: b.negative, magnitude: b.magnitude - a.magnitude };
const signedNegate = (a) => ({ negative: !a.negative, magnitude: a.magnitude });
const signedMultiply = (a, b) => ({ negative: a.negative !== b.negative, magnitude: a.magnitude * b.magnitude });
const signedQuotient = (a, b) => ({ negative: a.negative !== b.negative, magnitude: a.magnitude / b.magnitude });
const signedRemainder = (a, b) => ({ negative: a.negative, magnitude: a.magnitude % b.magnitude });
const reprLess = (bits, signed, a, b) => (signed ? (!(signBit(bits) <= a) && b < signBit(bits) && a < b) || (signBit(bits) <= a && (b < signBit(bits) || a < b)) : a < b);
const reprAtMost = (bits, signed, a, b) => (signed ? !reprLess(bits, true, b, a) : a <= b);
const shiftRight = (bits, signed, repr, amount) => {
  const v = signedOf(bits, signed, repr);
  return v.negative ? reprOf(bits, { negative: true, magnitude: (v.magnitude + pow2(amount) - 1n) / pow2(amount) }) : repr / pow2(amount);
};

// lanes/src/Ops.lex.tex
const truth = (holds) => (holds ? 1n : 0n);
const amountOf = (bits, amount) => amount % N(bits);
const countOnes = (x) => N([...x.toString(2)].filter((c) => c === "1").length);
const countLeading = (bits, x) => {
  let n = 0n;
  for (let rest = N(bits) - 1n; rest >= 0n && !(pow2(rest) <= x); rest--) n += 1n;
  return n;
};
const countTrailing = (bits, x) => {
  let n = 0n;
  for (let i = 0n; i < N(bits) && x % 2n === 0n; i++, x /= 2n) n += 1n;
  return n;
};
const reverseLow = (bits, x) => {
  let built = 0n;
  for (let i = 0n; i < N(bits); i++, x /= 2n) built = built * 2n + (x % 2n);
  return built;
};
const BYTE_RADIX = pow2(BITS_PER_BYTE);
const bytesFor = (bits) => (N(bits) + N(BITS_PER_BYTE) - 1n) / N(BITS_PER_BYTE);
const reverseBytes = (count, x) => {
  let built = 0n;
  for (let i = 0n; i < count; i++, x /= BYTE_RADIX) built = built * BYTE_RADIX + (x % BYTE_RADIX);
  return built;
};
const intOf = signedOf;
function intUnary(op, bits, signed, x) {
  switch (op) {
    case "not":
      return allOnes(bits) - x;
    case "neg":
      return wrapBits(bits, pow2(bits) - x);
    case "succ":
      return wrapBits(bits, x + 1n);
    case "pred":
      return wrapBits(bits, x + allOnes(bits));
    case "abs":
      return signed && signBit(bits) <= x ? wrapBits(bits, pow2(bits) - x) : x;
    case "popcount":
      return countOnes(x);
    case "leadingZeros":
      return countLeading(bits, x);
    case "trailingZeros":
      return countTrailing(bits, x);
    case "swapBytes":
      // Ops.lex.tex gives reverseBytes (bytesFor bits) x, which has bits above `bits` when bits is not whole bytes;
      // the word keeps them (they fit the element's bytes), as the model's register does.
      return reverseBytes(bytesFor(bits), x);
    case "reverseBits":
      return reverseLow(bits, x);
    default:
      return x; // sqrt, ceil, floor, trunc, nearest, convert, bitcast
  }
}
const rotateLeft = (bits, x, k) => wrapBits(bits, x * pow2(k)) + x / pow2(monus(N(bits), k));
function powerBits(count, bits, base, exponent, acc) {
  for (let c = 0n; c < N(count); c++) {
    const nextAcc = exponent % 2n === 0n ? acc : wrapBits(bits, acc * base);
    base = wrapBits(bits, base * base);
    exponent /= 2n;
    acc = nextAcc;
  }
  return acc;
}
const ordering = (bits, less, same) => (same ? 0n : less ? allOnes(bits) : 1n);
function intBinary(op, bits, signed, a, b) {
  switch (op) {
    case "add":
      return wrapBits(bits, a + b);
    case "sub":
      return wrapBits(bits, a + (pow2(bits) - wrapBits(bits, b)));
    case "mul":
      return wrapBits(bits, a * b);
    case "div":
      return b === 0n ? allOnes(bits) : signed ? reprOf(bits, signedQuotient(intOf(bits, true, a), intOf(bits, true, b))) : a / b;
    case "rem":
      return b === 0n ? a : signed ? reprOf(bits, signedRemainder(intOf(bits, true, a), intOf(bits, true, b))) : a % b;
    case "pow":
      return powerBits(bits, bits, a, b, wrapBits(bits, 1n));
    case "min":
      return reprLess(bits, signed, b, a) ? b : a;
    case "max":
      return reprLess(bits, signed, a, b) ? b : a;
    case "and":
      return a & b;
    case "or":
      return a | b;
    case "xor":
      return a ^ b;
    case "shl":
      return wrapBits(bits, a * pow2(amountOf(bits, b)));
    case "shr":
      return shiftRight(bits, signed, a, amountOf(bits, b));
    case "rotl":
      return rotateLeft(bits, a, amountOf(bits, b));
    case "rotr":
      return rotateLeft(bits, a, monus(N(bits), amountOf(bits, b)));
    case "copySign":
      return a;
    case "eq":
      return truth(a === b);
    case "ne":
      return truth(a !== b);
    case "lt":
      return truth(reprLess(bits, signed, a, b));
    case "le":
      return truth(reprAtMost(bits, signed, a, b));
    case "gt":
      return truth(reprLess(bits, signed, b, a));
    case "ge":
      return truth(reprAtMost(bits, signed, b, a));
    case "cmp":
      return ordering(bits, reprLess(bits, signed, a, b), a === b);
    case "addOverflows":
      return truth(signed ? !fitsIn(bits, true, signedAdd(intOf(bits, true, a), intOf(bits, true, b))) : pow2(bits) <= a + b);
    case "subOverflows":
      return truth(signed ? !fitsIn(bits, true, signedAdd(intOf(bits, true, a), signedNegate(intOf(bits, true, b)))) : a < b);
    case "mulOverflows":
      return truth(signed ? !fitsIn(bits, true, signedMultiply(intOf(bits, true, a), intOf(bits, true, b))) : pow2(bits) <= a * b);
  }
  throw new Error(`oracle: no integer ${op}`);
}

// core/src/Float.lex.tex; e and m are BigInts.
const F = {
  sign: (e, m) => pow2(e + m),
  unit: (m) => pow2(m),
  emax: (e) => pow2(e) - 1n,
  bias: (e) => monus(pow2(monus(e, 1n)), 1n),
  bm: (e, m) => F.bias(e) + m,
  precision: (m) => m + 1n,
  guardRound: 2n,
  roundingWidth: (m) => m + 1n + 2n,
  quotientShift: (m) => m + m + 1n + 2n,
  inf: (e, m) => F.emax(e) * F.unit(m),
  quietBit: (m) => pow2(monus(m, 1n)),
  nan: (e, m) => F.inf(e, m) + F.quietBit(m),
  mag: (e, m, x) => x % F.sign(e, m),
  negative: (e, m, x) => F.sign(e, m) <= x,
  field: (e, m, x) => F.mag(e, m, x) / F.unit(m),
  fraction: (m, x) => x % F.unit(m),
  sig: (e, m, x) => (F.field(e, m, x) === 0n ? F.fraction(m, x) : F.fraction(m, x) + F.unit(m)),
  exp: (e, m, x) => (F.field(e, m, x) === 0n ? 1n : F.field(e, m, x)),
  isNan: (e, m, x) => F.inf(e, m) < F.mag(e, m, x),
  isInfinite: (e, m, x) => F.mag(e, m, x) === F.inf(e, m),
  quiet: (e, m, x) => ((x / F.quietBit(m)) % 2n === 1n ? x : x + F.quietBit(m)),
  neg: (e, m, x) => (F.negative(e, m, x) ? x - F.sign(e, m) : x + F.sign(e, m)),
  signed: (e, m, s, x) => (s ? F.sign(e, m) : 0n) + x,
  abs: (e, m, x) => F.mag(e, m, x),
  copySign: (e, m, a, b) => F.signed(e, m, F.negative(e, m, b), F.mag(e, m, a)),
};
function floatRound(e, m, s, n0, tp, tn0, st) {
  const p = F.precision(m);
  const l0 = bitLen(n0);
  const w = monus(p, l0);
  const n = n0 * pow2(w);
  const tn = tn0 + w;
  const l = l0 + w;
  const k1 = monus(l, p);
  const k2 = monus(1n + tn, tp);
  const k = k2 <= k1 ? k1 : k2;
  if (l + F.guardRound <= k) return F.signed(e, m, s, 0n);
  const pk = pow2(k);
  const q = n / pk;
  const r = n % pk;
  const h = pk / 2n;
  const up = 1n <= k && (h < r || (r === h && (st || q % 2n === 1n)));
  const q2 = q + (up ? 1n : 0n);
  const carry = q2 === pow2(p);
  const q3 = carry ? F.unit(m) : q2;
  const el = tp + k + (carry ? 1n : 0n);
  if (q3 < F.unit(m)) return F.signed(e, m, s, q3);
  const ef = monus(el, tn);
  if (F.emax(e) <= ef) return F.signed(e, m, s, F.inf(e, m));
  return F.signed(e, m, s, ef * F.unit(m) + (q3 - F.unit(m)));
}
function floatSumCore(e, m, guard, shift, tn, s1, g1, e1, s2, g2, e2) {
  const d = monus(e1, e2);
  const same = s1 === s2;
  if (d <= guard) {
    const x = g1 * pow2(d);
    if (same) return floatRound(e, m, s1, x + g2, e2, tn, false);
    if (x === g2) return 0n;
    return g2 < x ? floatRound(e, m, s1, x - g2, e2, tn, false) : floatRound(e, m, s2, g2 - x, e2, tn, false);
  }
  const w = g1 * pow2(shift);
  return same ? floatRound(e, m, s1, w, e1, tn + shift, true) : floatRound(e, m, s1, monus(w, 1n), e1, tn + shift, true);
}
function floatAdd(e, m, a, b) {
  if (F.isNan(e, m, a)) return F.quiet(e, m, a);
  if (F.isNan(e, m, b)) return F.quiet(e, m, b);
  const sa = F.negative(e, m, a);
  const sb = F.negative(e, m, b);
  const ma = F.mag(e, m, a);
  const mb = F.mag(e, m, b);
  if (F.isInfinite(e, m, a)) return F.isInfinite(e, m, b) && sa !== sb ? F.nan(e, m) : a;
  if (F.isInfinite(e, m, b)) return b;
  if (ma === 0n && mb === 0n) return F.signed(e, m, sa && sb, 0n);
  if (ma === 0n) return b;
  if (mb === 0n) return a;
  const [ga, gb, ea, eb] = [F.sig(e, m, a), F.sig(e, m, b), F.exp(e, m, a), F.exp(e, m, b)];
  return eb <= ea ? floatSumCore(e, m, F.roundingWidth(m), F.guardRound, 0n, sa, ga, ea, sb, gb, eb) : floatSumCore(e, m, F.roundingWidth(m), F.guardRound, 0n, sb, gb, eb, sa, ga, ea);
}
const floatSub = (e, m, a, b) => (F.isNan(e, m, b) ? floatAdd(e, m, a, b) : floatAdd(e, m, a, F.neg(e, m, b)));
function floatMul(e, m, a, b) {
  if (F.isNan(e, m, a)) return F.quiet(e, m, a);
  if (F.isNan(e, m, b)) return F.quiet(e, m, b);
  const s = F.negative(e, m, a) !== F.negative(e, m, b);
  const zero = F.mag(e, m, a) === 0n || F.mag(e, m, b) === 0n;
  if (F.isInfinite(e, m, a) || F.isInfinite(e, m, b)) return zero ? F.nan(e, m) : F.signed(e, m, s, F.inf(e, m));
  if (zero) return F.signed(e, m, s, 0n);
  return floatRound(e, m, s, F.sig(e, m, a) * F.sig(e, m, b), F.exp(e, m, a) + F.exp(e, m, b), F.bm(e, m), false);
}
function floatDiv(e, m, a, b) {
  if (F.isNan(e, m, a)) return F.quiet(e, m, a);
  if (F.isNan(e, m, b)) return F.quiet(e, m, b);
  const s = F.negative(e, m, a) !== F.negative(e, m, b);
  if (F.isInfinite(e, m, a)) return F.isInfinite(e, m, b) ? F.nan(e, m) : F.signed(e, m, s, F.inf(e, m));
  if (F.isInfinite(e, m, b)) return F.signed(e, m, s, 0n);
  if (F.mag(e, m, b) === 0n) return F.mag(e, m, a) === 0n ? F.nan(e, m) : F.signed(e, m, s, F.inf(e, m));
  if (F.mag(e, m, a) === 0n) return F.signed(e, m, s, 0n);
  const shift = F.quotientShift(m);
  const gb = F.sig(e, m, b);
  const num = F.sig(e, m, a) * pow2(shift);
  return floatRound(e, m, s, num / gb, F.exp(e, m, a) + F.bm(e, m), F.exp(e, m, b) + shift, 0n < num % gb);
}
// floatPowMod d d md: 2^d mod md.
function powMod(k, md) {
  let result = 1n % md;
  let base = 2n % md;
  for (; k > 0n; k /= 2n, base = (base * base) % md) if (k % 2n === 1n) result = (result * base) % md;
  return result;
}
function floatRem(e, m, a, b) {
  if (F.isNan(e, m, a)) return F.quiet(e, m, a);
  if (F.isNan(e, m, b)) return F.quiet(e, m, b);
  if (F.isInfinite(e, m, a) || F.mag(e, m, b) === 0n) return F.nan(e, m);
  if (F.isInfinite(e, m, b) || F.mag(e, m, a) === 0n) return a;
  const sa = F.negative(e, m, a);
  const [ga, gb, ea, eb] = [F.sig(e, m, a), F.sig(e, m, b), F.exp(e, m, a), F.exp(e, m, b)];
  if (eb <= ea) return floatRound(e, m, sa, (ga * powMod(ea - eb, gb)) % gb, eb, 0n, false);
  const d = eb - ea;
  if (F.precision(m) <= d) return a;
  return floatRound(e, m, sa, ga % (gb * pow2(d)), ea, 0n, false);
}
const floatKey = (e, m, x) => (F.negative(e, m, x) ? F.sign(e, m) - F.mag(e, m, x) : F.sign(e, m) + x);
const floatOrdered = (e, m, a, b) => !F.isNan(e, m, a) && !F.isNan(e, m, b);
const floatEq = (e, m, a, b) => floatOrdered(e, m, a, b) && floatKey(e, m, a) === floatKey(e, m, b);
const floatLt = (e, m, a, b) => floatOrdered(e, m, a, b) && floatKey(e, m, a) < floatKey(e, m, b);
const floatLe = (e, m, a, b) => floatOrdered(e, m, a, b) && floatKey(e, m, a) <= floatKey(e, m, b);
const floatBelow = (e, m, a, b) => floatKey(e, m, a) < floatKey(e, m, b) || (floatKey(e, m, a) === floatKey(e, m, b) && F.negative(e, m, a));
const floatMinimum = (e, m, a, b) => (F.isNan(e, m, a) ? F.quiet(e, m, a) : F.isNan(e, m, b) ? F.quiet(e, m, b) : floatBelow(e, m, a, b) ? a : b);
const floatMaximum = (e, m, a, b) => (F.isNan(e, m, a) ? F.quiet(e, m, a) : F.isNan(e, m, b) ? F.quiet(e, m, b) : floatBelow(e, m, b, a) ? a : b);
function floatFma(e, m, a, b, c) {
  if (F.isNan(e, m, a)) return F.quiet(e, m, a);
  if (F.isNan(e, m, b)) return F.quiet(e, m, b);
  if (F.isNan(e, m, c)) return F.quiet(e, m, c);
  const sp = F.negative(e, m, a) !== F.negative(e, m, b);
  const sc = F.negative(e, m, c);
  const pzero = F.mag(e, m, a) === 0n || F.mag(e, m, b) === 0n;
  const pinf = F.isInfinite(e, m, a) || F.isInfinite(e, m, b);
  if (pinf && pzero) return F.nan(e, m);
  if (pinf) return F.isInfinite(e, m, c) && sp !== sc ? F.nan(e, m) : F.signed(e, m, sp, F.inf(e, m));
  if (F.isInfinite(e, m, c)) return c;
  if (pzero) return F.mag(e, m, c) === 0n ? F.signed(e, m, sp && sc, 0n) : c;
  const gp = F.sig(e, m, a) * F.sig(e, m, b);
  const ep = F.exp(e, m, a) + F.exp(e, m, b);
  const bm = F.bm(e, m);
  if (F.mag(e, m, c) === 0n) return floatRound(e, m, sp, gp, ep, bm, false);
  const gc = F.sig(e, m, c);
  const ec = F.exp(e, m, c) + bm;
  const guard = F.precision(m) + F.precision(m) + F.roundingWidth(m);
  return ec <= ep ? floatSumCore(e, m, guard, F.roundingWidth(m), bm, sp, gp, ep, sc, gc, ec) : floatSumCore(e, m, guard, F.roundingWidth(m), bm, sc, gc, ec, sp, gp, ep);
}
function isqrt(w) {
  if (w < 2n) return w;
  let x = pow2((bitLen(w) + 1n) / 2n);
  for (;;) {
    const y = (x + w / x) / 2n;
    if (y >= x) return x;
    x = y;
  }
}
const ROOT_DEGREE = 2n;
function floatSqrt(e, m, x) {
  if (F.isNan(e, m, x)) return F.quiet(e, m, x);
  if (F.mag(e, m, x) === 0n) return x;
  if (F.negative(e, m, x)) return F.nan(e, m);
  if (F.isInfinite(e, m, x)) return x;
  const guard = F.roundingWidth(m);
  const z = F.exp(e, m, x) + F.bm(e, m);
  const odd = z % ROOT_DEGREE;
  const w = F.sig(e, m, x) * pow2(ROOT_DEGREE * guard + odd);
  const q = isqrt(w);
  return floatRound(e, m, false, q, (z - odd) / ROOT_DEGREE, guard, q * q !== w);
}
function floatIntegral(e, m, mode, x) {
  if (F.isInfinite(e, m, x)) return x;
  if (F.isNan(e, m, x)) return F.quiet(e, m, x);
  const s = F.negative(e, m, x);
  const ex = F.exp(e, m, x);
  const bm = F.bm(e, m);
  if (bm <= ex) return x;
  const d = bm - ex;
  const cap = F.precision(m) + 1n;
  const pk = pow2(d <= cap ? d : cap);
  const g = F.sig(e, m, x);
  const q = g / pk;
  const r = g % pk;
  const h = pk / 2n;
  const up = { trunc: false, floor: s && 0n < r, ceil: !s && 0n < r, nearest: h < r || (0n < r && r === h && q % 2n === 1n) }[mode];
  return floatRound(e, m, s, q + (up ? 1n : 0n), bm, 0n, false);
}
const floatOfNat = (e, m, x) => floatRound(e, m, false, x, F.bm(e, m), 0n, false);
function floatToNat(e, m, width, x) {
  if (F.isNan(e, m, x) || F.negative(e, m, x)) return 0n;
  const top = pow2(width) - 1n;
  if (F.isInfinite(e, m, x)) return top;
  const ex = F.exp(e, m, x);
  const g = F.sig(e, m, x);
  const bm = F.bm(e, m);
  if (bm <= ex) {
    const d = ex - bm;
    if (N(width) <= d) return top;
    const y = g * pow2(d);
    return y <= top ? y : top;
  }
  const d = bm - ex;
  if (F.precision(m) <= d) return 0n;
  const y = g / pow2(d);
  return y <= top ? y : top;
}
function floatToInt(e, m, width, x) {
  const h = monus(N(width), 1n);
  if (F.isNan(e, m, x)) return 0n;
  if (F.negative(e, m, x)) {
    const a = floatToNat(e, m, width, F.abs(e, m, x));
    const c = pow2(h) <= a ? pow2(h) : a;
    return c === 0n ? 0n : pow2(width) - c;
  }
  return floatToNat(e, m, h, x);
}
function floatOfInt(e, m, width, x) {
  const h = monus(N(width), 1n);
  return pow2(h) <= x ? F.signed(e, m, true, floatOfNat(e, m, pow2(width) - x)) : floatOfNat(e, m, x);
}
function floatConvert(e, m, se, sm, x) {
  const s = F.negative(se, sm, x);
  if (F.isNan(se, sm, x)) return F.signed(e, m, s, F.nan(e, m));
  if (F.isInfinite(se, sm, x)) return F.signed(e, m, s, F.inf(e, m));
  if (F.mag(se, sm, x) === 0n) return F.signed(e, m, s, 0n);
  return floatRound(e, m, s, F.sig(se, sm, x), F.exp(se, sm, x) + F.bm(e, m), F.bm(se, sm), false);
}

// lanes/src/Ops.lex.tex again: the word ops on a type.
const em = (t) => [N(t.float.exponent), N(t.float.fraction)];
const floatWidth = (e, m) => e + m + 1n;
const canonical = (e, m, x) => (F.isNan(e, m, x) ? F.nan(e, m) : x);
function floatUnary(op, e, m, x) {
  const c = (v) => canonical(e, m, v);
  switch (op) {
    case "neg":
      return F.neg(e, m, x);
    case "abs":
      return F.abs(e, m, x);
    case "sqrt":
      return c(floatSqrt(e, m, x));
    case "ceil":
    case "floor":
    case "trunc":
    case "nearest":
      return c(floatIntegral(e, m, op, x));
    default:
      return intUnary(op, floatWidth(e, m), false, x);
  }
}
function floatBinary(op, e, m, a, b) {
  const c = (v) => canonical(e, m, v);
  switch (op) {
    case "add":
      return c(floatAdd(e, m, a, b));
    case "sub":
      return c(floatSub(e, m, a, b));
    case "mul":
      return c(floatMul(e, m, a, b));
    case "div":
      return c(floatDiv(e, m, a, b));
    case "rem":
      return c(floatRem(e, m, a, b));
    case "min":
      return c(floatMinimum(e, m, a, b));
    case "max":
      return c(floatMaximum(e, m, a, b));
    case "copySign":
      return F.copySign(e, m, a, b);
    case "eq":
      return truth(floatEq(e, m, a, b));
    case "ne":
      return truth(!floatEq(e, m, a, b));
    case "lt":
      return truth(floatLt(e, m, a, b));
    case "le":
      return truth(floatLe(e, m, a, b));
    case "gt":
      return truth(floatLt(e, m, b, a));
    case "ge":
      return truth(floatLe(e, m, b, a));
    case "cmp":
      return ordering(floatWidth(e, m), floatBelow(e, m, a, b), a === b);
    case "addOverflows":
    case "subOverflows":
    case "mulOverflows":
      return 0n;
    default:
      return intBinary(op, floatWidth(e, m), false, a, b);
  }
}
const bitsOf = (t) => N(elementBits(t));
function convertWord(source, target, x) {
  if (source.integer) {
    const { bits, signed } = source.integer;
    if (target.integer) return reprOf(target.integer.bits, intOf(bits, signed, x));
    if (target.float) return signed ? floatOfInt(...em(target), bits, x) : floatOfNat(...em(target), x);
    return truth(x !== 0n);
  }
  if (source.boolean) return target.float ? floatOfNat(...em(target), x) : x;
  const [e, m] = em(source);
  if (target.integer) return target.integer.signed ? floatToInt(e, m, target.integer.bits, x) : floatToNat(e, m, target.integer.bits, x);
  if (target.float) return canonical(...em(target), floatConvert(...em(target), e, m, x));
  return truth(F.mag(e, m, x) !== 0n);
}
function wordUnary(op, t, x, target) {
  if (op === "convert") return convertWord(t, target, x);
  if (op === "bitcast") return wrapBits(bitsOf(target), x);
  if (t.integer) return intUnary(op, t.integer.bits, t.integer.signed, x);
  if (t.float) return floatUnary(op, ...em(t), x);
  return intUnary(op, bitsOf(t), false, x);
}
function wordBinary(op, t, a, b) {
  if (t.integer) return intBinary(op, t.integer.bits, t.integer.signed, a, b);
  if (t.float) return floatBinary(op, ...em(t), a, b);
  return intBinary(op, bitsOf(t), false, a, b);
}
function wordTernary(op, t, a, b, c) {
  if (op === "select") return a !== 0n ? b : c;
  if (t.float) return canonical(...em(t), floatFma(...em(t), a, b, c));
  return wrapBits(bitsOf(t), a * b + c);
}

// A rule, run by the oracle: Map column -> canonical bytes.
// A column's bytes as the words it holds: elementBytes little-endian each, not cut back to the type's bits (a word
// may hold more, as swapBytes's does on a width that is not whole bytes).
function wordBytes(type, values) {
  const size = elementBytes(type);
  const out = new Uint8Array(values.length * size);
  values.forEach((value, i) => {
    let v = value;
    for (let b = 0; b < size; b++, v >>= N(BITS_PER_BYTE)) out[i * size + b] = Number(v & (BYTE_RADIX - 1n));
  });
  return out;
}

function oracle(rule, operands) {
  const types = checkRule(rule);
  const cols = new Map();
  for (const { column, type } of rule.inputs) cols.set(column, columnValues(type, operands.get(column)));
  const modulo = (v, n) => ((v % n) + n) % n;
  const ev = (e, i) => {
    const [kind] = Object.keys(e);
    const x = e[kind];
    switch (kind) {
      case "constant":
        return BigInt(x.value) & allOnes(elementBits(x.type));
      case "lane":
        return x.type.float ? floatOfNat(...em(x.type), N(i)) : wrapBits(bitsOf(x.type), N(i));
      case "read": {
        const vals = cols.get(x.column);
        return vals.length ? vals[i % vals.length] : 0n;
      }
      case "readAt": {
        const vals = cols.get(x.column);
        if (!vals.length) return 0n;
        const n = N(vals.length);
        let j;
        if (x.map.gather) {
          const indices = cols.get(x.map.gather.column);
          j = indices.length ? indices[i % indices.length] : 0n;
        } else j = x.map.affine ? x.map.affine.scale * N(i) + x.map.affine.offset : N(i) + x.map.rotate.by;
        return vals[Number(modulo(j, n))];
      }
      case "unary":
        return wordUnary(x.op, x.type, ev(x.arg, i), x.target);
      case "binary":
        return wordBinary(x.op, x.type, ev(x.left, i), ev(x.right, i));
      case "ternary":
        return wordTernary(x.op, x.type, ev(x.a, i), ev(x.b, i), ev(x.c, i));
      case "table": {
        const sel = ev(x.selector, i);
        return sel < N(x.candidates.length) ? ev(x.candidates[Number(sel)], i) : 0n;
      }
    }
    throw new Error(`oracle: no expression ${kind}`);
  };
  const tree = (op, t, vals, from, n) => (n === 1 ? vals[from] : wordBinary(op, t, tree(op, t, vals, from, leftSplit(n)), tree(op, t, vals, from + leftSplit(n), n - leftSplit(n))));
  for (const st of rule.body) {
    const [kind] = Object.keys(st);
    const s = st[kind];
    const n = cols.get(s.length.of).length;
    // A column holds the words its statement computes, as they are (swapBytes's may have bits above the type's).
    const vals = Array.from({ length: n }, (_, i) => ev(s.expression, i));
    if (kind === "assign") cols.set(s.column, vals);
    else if (kind === "reduce") cols.set(s.column, [n ? tree(s.op, s.type, vals, 0, n) : 0n]);
    else
      cols.set(
        s.column,
        vals.map((_, i) => prefixRuns(i + 1).map(([start, size]) => tree(s.op, s.type, vals, start, size)).reduceRight((acc, run) => wordBinary(s.op, s.type, run, acc))),
      );
  }
  return new Map(rule.outputs.map((c) => [c, wordBytes(types.get(c), cols.get(c))]));
}

// ---------------------------------------------------------------------------------------------------------------------
// Operands: identity.mjs's (BLAKE3's output keyed by the column), with corner values laid in first. A float column
// also has every other element drawn near one (an exponent within the precision of the bias), so additions,
// subtractions and remainders meet operands that overlap and cancel, not only ones far apart.

function intCorners(t) {
  const b = elementBits(t);
  const top = signBit(b);
  return [0n, 1n, allOnes(b), top, top - 1n, 2n, 3n, top + 1n].map((v) => v & allOnes(b));
}
function floatCorners(t) {
  const [e, m] = em(t);
  const inf = F.inf(e, m);
  const sign = F.sign(e, m);
  const one = F.bias(e) * F.unit(m);
  return [inf | 1n, 0n, sign, 1n, inf, sign | inf, one, inf - 1n, F.nan(e, m), sign | 1n, F.unit(m) - 1n, one | 1n, one + F.unit(m), sign | (one + F.unit(m)) | 1n, F.unit(m), one >> 1n];
}
const cornersOf = (t) => (t.float ? floatCorners(t) : t.boolean ? [0n, 1n, 1n, 0n] : intCorners(t));

function operands(rule, n, special = {}) {
  const ops = operandsFor(rule, n, special);
  for (const { column, type } of rule.inputs) {
    if (!type.float) continue;
    const [e, m] = em(type);
    const vals = columnValues(type, ops.get(column));
    const near = blake3(new TextEncoder().encode(`near:${column}:${n}`), n * BITS_PER_BYTE);
    const spread = 2n * (m + 2n) + 1n;
    const skip = (special[column] ?? []).length;
    for (let i = skip + 1; i < n; i += 2) {
      let r = 0n;
      for (let j = 0; j < BITS_PER_BYTE; j++) r = (r << N(BITS_PER_BYTE)) | N(near[i * BITS_PER_BYTE + j]);
      const field = F.bias(e) + (r % spread) - (spread / 2n);
      if (field <= 0n || field >= F.emax(e)) continue;
      vals[i] = (vals[i] & (F.sign(e, m) | (F.unit(m) - 1n))) | (field * F.unit(m));
    }
    ops.set(column, columnBytes(type, vals));
  }
  return ops;
}

const TAKES = [1, 2, 3, 4, 7, 16, 64, 1000, null];
const LENGTHS = [1, 2, 3, 17, 64, 100];
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

function check(backend, name, rule, lengths, special = {}, given = null) {
  const types = checkRule(rule);
  for (const n of lengths) {
    const ops = given ? given(n) : operands(rule, n, special);
    let baseline = null;
    for (const take of TAKES) {
      const out = backend.run(rule, ops, take ? { take: (remaining) => Math.min(take, remaining) } : {});
      if (!baseline) baseline = out;
      for (const column of rule.outputs) if (!same(out.get(column), baseline.get(column))) fail(`${name} n=${n} ${column}: take ${take ?? "default"} differs from take 1`);
    }
    const want = oracle(rule, ops);
    for (const column of rule.outputs) {
      const got = baseline.get(column);
      if (same(got, want.get(column))) continue;
      const g = columnValues(types.get(column), got);
      const w = columnValues(types.get(column), want.get(column));
      const i = Math.max(0, g.findIndex((v, j) => v !== w[j]));
      const operandText = rule.inputs.map(({ column: c, type }) => `${c}=${hex(columnValues(type, ops.get(c))[i])}`).join(" ");
      fail(`${name} n=${n} ${column}[${i}]: got ${hex(g[i])}, oracle ${hex(w[i])} (${operandText})`);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Rules.

const VALUE_OPS2 = OP2.filter((op) => !TRUTHS.includes(op));
// Every op on one type: each Op2 and Op1 on columns a and b, both Op3s, shifts and pow by constants (the vector path
// of a constant amount), the lane index, and a reduction and a scan by every Op2 that is not a truth.
function opsRule(t) {
  const [a, b, c] = ["a", "b", "c"].map(read);
  const bits = elementBits(t);
  const body = [];
  for (const op of OP2) body.push(assign(`b.${op}`, TRUTHS.includes(op) ? BOOLEAN : t, "a", bin(op, t, a, b)));
  for (const op of OP1) if (!CONVERSIONS.includes(op)) body.push(assign(`u.${op}`, t, "a", un(op, t, a)));
  for (const op of OP3) body.push(assign(`t.${op}`, t, "a", tern(op, t, op === "select" ? read("b.lt") : a, b, c)));
  for (const op of ["shl", "shr", "rotl", "rotr"]) for (const amount of new Set([0, 1, bits - 1, bits + 3])) body.push(assign(`k.${op}.${amount}`, t, "a", bin(op, t, a, k(t, BigInt(amount) & allOnes(bits)))));
  body.push(assign("k.pow", t, "a", bin("pow", t, a, k(t, 5n & allOnes(bits)))));
  body.push(assign("lane", t, "a", { lane: { type: t } }));
  for (const op of VALUE_OPS2) body.push(reduce(`r.${op}`, op, t, "a", a), scan(`s.${op}`, op, t, "a", b));
  return ruleOf(["a", "b", "c"].map((column) => ({ column, type: t })), body);
}

// Operands narrower than the op's type (zero-extended), a table of mixed widths, a column wider than its expression.
function wideningRule() {
  const u8 = int(8);
  const u16 = int(16);
  const [n8, w, flag, h] = ["n8", "w", "flag", "h"].map(read);
  const body = [
    assign("add32", int(32), "n8", bin("add", int(32), n8, w)),
    assign("mul64s", int(64, true), "n8", bin("mul", int(64, true), n8, w)),
    assign("neg130", int(130, true), "n8", un("neg", int(130, true), n8)),
    assign("div65", int(65), "n8", bin("div", int(65), w, n8)),
    assign("lt16s", BOOLEAN, "n8", bin("lt", int(16, true), n8, w)),
    assign("sub7", int(7, true), "n8", bin("sub", int(7, true), flag, flag)),
    assign("xorF32", F32, "n8", bin("xor", F32, n8, w)),
    assign("addF64", F64, "n8", bin("add", F64, w, h)),
    assign("mulF16", F16, "n8", bin("mul", F16, n8, h)),
    assign("fmaF32", F32, "n8", tern("fma", F32, h, w, n8)),
    assign("pick", int(32), "n8", tern("select", int(32), flag, n8, w)),
    assign("table", int(32), "n8", { table: { selector: bin("and", u8, n8, k(u8, 3n)), candidates: [n8, w, flag, k(int(32), 0xdeadbeefn)] } }),
    assign("wide", int(64), "n8", n8),
    assign("boolAdd", BOOLEAN, "n8", bin("add", BOOLEAN, flag, flag)),
    assign("u16of", u16, "n8", un("popcount", u16, flag)),
    reduce("sum", "add", int(32), "n8", n8),
    scan("running", "max", int(16, true), "n8", w),
  ];
  return ruleOf(
    [
      { column: "n8", type: u8 },
      { column: "w", type: u16 },
      { column: "flag", type: BOOLEAN },
      { column: "h", type: F16 },
    ],
    body,
  );
}

// Index maps (scales and offsets beyond i64, negative ones), reads of a shorter column (they wrap), tables.
function mapsRule() {
  const u32 = int(32);
  const big = 2n ** 70n + 3n;
  const maps = [
    { affine: { scale: big, offset: -(2n ** 65n) - 1n } },
    { affine: { scale: -7n, offset: 11n } },
    { affine: { scale: 0n, offset: 2n ** 64n + 5n } },
    { affine: { scale: 5n, offset: 2n } },
    { rotate: { by: -(2n ** 80n) - 1n } },
    { rotate: { by: 3n } },
  ];
  const body = maps.flatMap((map, i) => [assign(`m${i}`, u32, "a", { readAt: { column: "a", map } }), assign(`s${i}`, int(8), "a", { readAt: { column: "s", map } })]);
  // gather: by a u32 column, a 130-bit one (indices far beyond the length), an empty one (index 0), into an empty
  // column (zero), and by a computed column.
  body.push(
    assign("g.a", u32, "a", { readAt: { column: "a", map: { gather: { column: "a" } } } }),
    assign("g.s", int(8), "a", { readAt: { column: "s", map: { gather: { column: "wide" } } } }),
    assign("g.wide", int(130, true), "a", { readAt: { column: "wide", map: { gather: { column: "a" } } } }),
    assign("g.none", u32, "a", { readAt: { column: "a", map: { gather: { column: "none" } } } }),
    assign("g.into", int(16), "a", { readAt: { column: "none", map: { gather: { column: "a" } } } }),
    assign("g.m1", int(8), "a", { readAt: { column: "s", map: { gather: { column: "m1" } } } }),
    assign("g.sum", u32, "a", bin("add", u32, { readAt: { column: "a", map: { gather: { column: "s" } } } }, k(u32, 1n))),
  );
  body.push(
    assign("short", int(8), "a", read("s")),
    assign("tab", u32, "a", { table: { selector: bin("and", u32, read("a"), k(u32, 7n)), candidates: [read("a"), { lane: { type: u32 } }, k(u32, 77n), bin("add", u32, read("a"), k(u32, 1n)), read("m0")] } }),
    reduce("sum", "add", u32, "a", read("m1")),
    assign("bcast", u32, "a", bin("add", u32, read("a"), read("sum"))),
  );
  return ruleOf(
    [
      { column: "a", type: u32 },
      { column: "s", type: int(8) },
      { column: "wide", type: int(130, true) },
      { column: "none", type: int(16) },
    ],
    body,
  );
}

// Every conversion between the types here, and bitcasts between those of the same width.
const CONVERSION_TYPES = [BOOLEAN, int(7, true), int(8), int(16), int(32, true), int(32), int(64, true), int(65), int(130, true), F16, BF16, F32, F64, float(4, 3), float(5, 2), float(11, 40), F128];
const name = (t) => typeKey(t).replaceAll(" ", "");
function conversionRule() {
  const inputs = CONVERSION_TYPES.map((type) => ({ column: `x${name(type)}`, type }));
  const body = [];
  for (const { column, type } of inputs) {
    for (const target of CONVERSION_TYPES) {
      body.push(assign(`${column}>${name(target)}`, target, column, un("convert", type, read(column), target)));
      if (elementBits(target) === elementBits(type) && typeKey(target) !== typeKey(type)) body.push(assign(`${column}~${name(target)}`, target, column, un("bitcast", type, read(column), target)));
    }
  }
  return ruleOf(inputs, body);
}

// Statements over zero elements: an empty assign and scan, and every reduction of nothing, which is 0.
function emptyRule(t) {
  const body = [assign("same", t, "a", read("a")), scan("prefix", "add", t, "a", read("a"))];
  for (const op of VALUE_OPS2) body.push(reduce(`r.${op}`, op, t, "a", read("a")));
  return ruleOf([{ column: "a", type: t }], body);
}

// ---------------------------------------------------------------------------------------------------------------------
// Corner values checked by hand: each a one-element rule (run on a column of copies) and the bits it must give.

function corners(backend) {
  const cases = [];
  const one = (name, inT, outT, expression, inputs, expected) => cases.push({ name, inT, outT, expression, inputs, expected });
  const [A, B, C] = ["a", "b", "c"].map(read);
  const i32 = int(32, true);
  const i130 = int(130, true);
  // canonical NaN: arithmetic gives it; neg, abs and copySign are bit operations and keep a NaN's payload
  one("f32 0/0", F32, F32, bin("div", F32, A, B), [0n, 0n], 0x7fc00000n);
  one("f64 inf-inf", F64, F64, bin("sub", F64, A, B), [0x7ff0000000000000n, 0x7ff0000000000000n], 0x7ff8000000000000n);
  one("f16 0/0", F16, F16, bin("div", F16, A, B), [0n, 0n], 0x7e00n);
  one("bf16 0/0", BF16, BF16, bin("div", BF16, A, B), [0n, 0n], 0x7fc0n);
  one("f128 0/0", F128, F128, bin("div", F128, A, B), [0n, 0n], 0x7fff8n << 108n);
  one("f32 -NaN payload + 1", F32, F32, bin("add", F32, A, B), [0xffa00001n, 0x3f800000n], 0x7fc00000n);
  one("f32 neg NaN keeps the payload", F32, F32, un("neg", F32, A), [0x7fc00001n], 0xffc00001n);
  one("f64 abs -NaN keeps the payload", F64, F64, un("abs", F64, A), [0xfff8000000000001n], 0x7ff8000000000001n);
  one("f32 sqrt -1", F32, F32, un("sqrt", F32, A), [0xbf800000n], 0x7fc00000n);
  one("f32 sqrt -0 = -0", F32, F32, un("sqrt", F32, A), [0x80000000n], 0x80000000n);
  // x + -x is +0; -0 + -0 is -0
  one("f32 1 + -1 = +0", F32, F32, bin("add", F32, A, B), [0x3f800000n, 0xbf800000n], 0n);
  one("e4f3 1 + -1 = +0", float(4, 3), float(4, 3), bin("add", float(4, 3), A, B), [0x38n, 0xb8n], 0n);
  one("f64 -0 + -0 = -0", F64, F64, bin("add", F64, A, B), [1n << 63n, 1n << 63n], 1n << 63n);
  // min/max: -0 < +0, a NaN wins
  one("f32 min(+0,-0)", F32, F32, bin("min", F32, A, B), [0n, 0x80000000n], 0x80000000n);
  one("f32 max(-0,+0)", F32, F32, bin("max", F32, A, B), [0x80000000n, 0n], 0n);
  one("f16 min(+0,-0)", F16, F16, bin("min", F16, A, B), [0n, 0x8000n], 0x8000n);
  one("f64 max(1,NaN)", F64, F64, bin("max", F64, A, B), [0x3ff0000000000000n, 0xfff0000000000001n], 0x7ff8000000000000n);
  // cmp: -1 (all ones), 0, 1; -0 is below +0
  one("f32 cmp(1,2) = -1", F32, F32, bin("cmp", F32, A, B), [0x3f800000n, 0x40000000n], 0xffffffffn);
  one("f32 cmp(-0,+0) = -1", F32, F32, bin("cmp", F32, A, B), [0x80000000n, 0n], 0xffffffffn);
  one("i32 cmp(-1,1) = -1", i32, i32, bin("cmp", i32, A, B), [0xffffffffn, 1n], 0xffffffffn);
  one("u8 cmp(255,1) = 1", int(8), int(8), bin("cmp", int(8), A, B), [255n, 1n], 1n);
  // subnormals
  one("f32 least subnormal / 2 (tie to even: 0)", F32, F32, bin("mul", F32, A, B), [1n, 0x3f000000n], 0n);
  one("f32 least subnormal * 1.5 (tie to even: 2)", F32, F32, bin("mul", F32, A, B), [1n, 0x3fc00000n], 2n);
  one("f16 largest subnormal + least", F16, F16, bin("add", F16, A, B), [0x03ffn, 1n], 0x0400n);
  one("f16 65504 + 16 (tie to even: inf)", F16, F16, bin("add", F16, A, B), [0x7bffn, 0x4c00n], 0x7c00n);
  one("f16 65504 + 15.99 (stays)", F16, F16, bin("add", F16, A, B), [0x7bffn, 0x4bffn], 0x7bffn);
  // fma: one rounding
  one("f64 fma(1+2^-52, 1-2^-52, -1) = -2^-104", F64, F64, tern("fma", F64, A, B, C), [0x3ff0000000000001n, 0x3feffffffffffffen, 0xbff0000000000000n], 0xb970000000000000n);
  one("f32 fma(inf, 0, 1) = NaN", F32, F32, tern("fma", F32, A, B, C), [0x7f800000n, 0n, 0x3f800000n], 0x7fc00000n);
  // rounding to integers
  one("f32 nearest 2.5 = 2", F32, F32, un("nearest", F32, A), [0x40200000n], 0x40000000n);
  one("f32 nearest -3.5 = -4", F32, F32, un("nearest", F32, A), [0xc0600000n], 0xc0800000n);
  one("f64 ceil -0.5 = -0", F64, F64, un("ceil", F64, A), [0xbfe0000000000000n], 1n << 63n);
  one("f16 floor -0.5 = -1", F16, F16, un("floor", F16, A), [0xb800n], 0xbc00n);
  // float rem: fmod, the sign of the dividend
  one("f32 rem(5.5, 2) = 1.5", F32, F32, bin("rem", F32, A, B), [0x40b00000n, 0x40000000n], 0x3fc00000n);
  one("f64 rem(-7, 2) = -1", F64, F64, bin("rem", F64, A, B), [0xc01c000000000000n, 0x4000000000000000n], 0xbff0000000000000n);
  // saturating float -> int, NaN to 0
  one("f32 3e9 -> i32", F32, i32, un("convert", F32, A, i32), [0x4f32d05en], 0x7fffffffn);
  one("f32 -inf -> i32", F32, i32, un("convert", F32, A, i32), [0xff800000n], 0x80000000n);
  one("f32 NaN -> i32", F32, i32, un("convert", F32, A, i32), [0x7fc00000n], 0n);
  one("f32 -1.5 -> u8", F32, int(8), un("convert", F32, A, int(8)), [0xbfc00000n], 0n);
  one("f32 -7.9 -> i7 (truncates)", F32, int(7, true), un("convert", F32, A, int(7, true)), [0xc0fccccdn], 0x79n);
  one("f64 1e300 -> i130", F64, i130, un("convert", F64, A, i130), [0x7e37e43c8800759cn], (1n << 129n) - 1n);
  one("f64 -inf -> i130", F64, i130, un("convert", F64, A, i130), [0xfff0000000000000n], 1n << 129n);
  one("f64 inf -> u65", F64, int(65), un("convert", F64, A, int(65)), [0x7ff0000000000000n], (1n << 65n) - 1n);
  // int -> float, ties to even
  one("u65 2^64+1 -> f32", int(65), F32, un("convert", int(65), A, F32), [(1n << 64n) + 1n], 0x5f800000n);
  one("i64 2^53+1 -> f64 (tie to even)", int(64, true), F64, un("convert", int(64, true), A, F64), [(1n << 53n) + 1n], 0x4340000000000000n);
  one("u32 2049 -> f16 (tie to even)", int(32), F16, un("convert", int(32), A, F16), [2049n], 0x6800n);
  one("u32 65520 -> f16 (inf)", int(32), F16, un("convert", int(32), A, F16), [65520n], 0x7c00n);
  one("f64 2^-25 -> f16 (tie to even: 0)", F64, F16, un("convert", F64, A, F16), [0x3e60000000000000n], 0n);
  one("f64 sNaN -> f32", F64, F32, un("convert", F64, A, F32), [0x7ff0000000000001n], 0x7fc00000n);
  one("f64 -1 -> f128", F64, F128, un("convert", F64, A, F128), [0xbff0000000000000n], 0xbfffn << 112n);
  one("bitcast keeps a NaN payload", int(32), F32, un("bitcast", int(32), A, F32), [0xffc00001n], 0xffc00001n);
  one("f32 -0 -> boolean is 0", F32, BOOLEAN, un("convert", F32, A, BOOLEAN), [0x80000000n], 0n);
  one("u8 2 -> boolean is 1", int(8), BOOLEAN, un("convert", int(8), A, BOOLEAN), [2n], 1n);
  // division by zero and MIN div -1 (RISC-V's total division)
  one("i32 7 / 0", i32, i32, bin("div", i32, A, B), [7n, 0n], 0xffffffffn);
  one("i32 7 rem 0", i32, i32, bin("rem", i32, A, B), [7n, 0n], 7n);
  one("u8 5 / 0", int(8), int(8), bin("div", int(8), A, B), [5n, 0n], 255n);
  one("i32 MIN / -1", i32, i32, bin("div", i32, A, B), [0x80000000n, 0xffffffffn], 0x80000000n);
  one("i64 MIN rem -1", int(64, true), int(64, true), bin("rem", int(64, true), A, B), [1n << 63n, (1n << 64n) - 1n], 0n);
  one("i130 MIN / -1", i130, i130, bin("div", i130, A, B), [1n << 129n, (1n << 130n) - 1n], 1n << 129n);
  one("i130 -7 / 2", i130, i130, bin("div", i130, A, B), [(1n << 130n) - 7n, 2n], (1n << 130n) - 3n);
  one("i130 -7 rem 2", i130, i130, bin("rem", i130, A, B), [(1n << 130n) - 7n, 2n], (1n << 130n) - 1n);
  // shifts modulo the bits
  one("u12 shl 13 = shl 1", int(12), int(12), bin("shl", int(12), A, B), [0x801n, 13n], 0x002n);
  one("i7 shr 1 of -64", int(7, true), int(7, true), bin("shr", int(7, true), A, B), [0x40n, 1n], 0x60n);
  one("u65 rotl 1 of the top bit", int(65), int(65), bin("rotl", int(65), A, B), [1n << 64n, 1n], 1n);
  // succ, pred, pow, overflows, swapBytes, reverseBits
  one("u8 succ 255 = 0", int(8), int(8), un("succ", int(8), A), [255n], 0n);
  one("i130 pred 0 = -1", i130, i130, un("pred", i130, A), [0n], (1n << 130n) - 1n);
  one("f32 succ of inf's bits is a NaN's", F32, F32, un("succ", F32, A), [0x7f800000n], 0x7f800001n);
  one("u8 3 pow 5 = 243", int(8), int(8), bin("pow", int(8), A, B), [3n, 5n], 243n);
  one("u8 3 pow 6 = 729 mod 256", int(8), int(8), bin("pow", int(8), A, B), [3n, 6n], 729n % 256n);
  one("u65 3 pow 2^64 (mod 2^65)", int(65), int(65), bin("pow", int(65), A, B), [3n, 1n << 64n], powerBits(65, 65, 3n, 1n << 64n, 1n));
  one("i32 0 pow 0 = 1", i32, i32, bin("pow", i32, A, B), [0n, 0n], 1n);
  one("i8 127 + 1 overflows", int(8, true), BOOLEAN, bin("addOverflows", int(8, true), A, B), [127n, 1n], 1n);
  one("u8 1 - 2 overflows", int(8), BOOLEAN, bin("subOverflows", int(8), A, B), [1n, 2n], 1n);
  one("i130 MIN * -1 overflows", i130, BOOLEAN, bin("mulOverflows", i130, A, B), [1n << 129n, (1n << 130n) - 1n], 1n);
  one("u16 swapBytes", int(16), int(16), un("swapBytes", int(16), A), [0x1234n], 0x3412n);
  one("u12 reverseBits", int(12), int(12), un("reverseBits", int(12), A), [0x001n], 0x800n);
  one("u65 leadingZeros 1 = 64", int(65), int(65), un("leadingZeros", int(65), A), [1n], 64n);

  let checked = 0;
  for (const c of cases) {
    const columns = ["a", "b", "c"].slice(0, c.inputs.length);
    const rule = ruleOf(
      columns.map((column) => ({ column, type: c.inT })),
      [assign("r", c.outT, "a", c.expression)],
    );
    // Each corner in a column of several copies, so the vector path and the scalar tail both meet it.
    const copies = 37;
    const ops = new Map(columns.map((column, i) => [column, columnBytes(c.inT, Array(copies).fill(c.inputs[i]))]));
    const want = columnValues(c.outT, oracle(rule, ops).get("r"))[0];
    if (want !== c.expected) fail(`corner ${c.name}: the oracle gives ${hex(want)}, by hand ${hex(c.expected)}`);
    for (const take of TAKES) {
      const out = columnValues(c.outT, backend.run(rule, ops, take ? { take: (r) => Math.min(take, r) } : {}).get("r"));
      const bad = out.findIndex((v) => v !== c.expected);
      if (bad >= 0) {
        fail(`corner ${c.name} (take ${take ?? "default"}): got ${hex(out[bad])}, want ${hex(c.expected)}`);
        break;
      }
    }
    checked += 1;
  }
  return checked;
}

// ---------------------------------------------------------------------------------------------------------------------

const backend = await openWasm();
console.log(`${backend.name}: ${backend.vectorBytes} bytes per vector (${backend.source}); page ${backend.pageBytes} bytes`);
const started = performance.now();
const seconds = () => `${((performance.now() - started) / 1000).toFixed(1)}s`;

const INTS = [int(1), int(7, true), int(8), int(8, true), int(12), int(16, true), int(32), int(32, true), int(64), int(64, true), int(65), int(130, true), BOOLEAN];
const FLOATS = [F32, F64, F16, BF16, float(4, 3), float(5, 2), float(2, 1), float(11, 40), F128, F256];
const rules = [];
for (const t of [...INTS, ...FLOATS]) {
  const rule = opsRule(t);
  rules.push(rule);
  const special = Object.fromEntries(["a", "b", "c"].map((c, i) => [c, i % 2 ? [...cornersOf(t)].reverse() : cornersOf(t)]));
  check(backend, typeKey(t), rule, LENGTHS, special);
  console.log(`${typeKey(t)}: ${rule.body.length} statements, every take agrees, oracle agrees (${seconds()})`);
}
{
  const rule = wideningRule();
  rules.push(rule);
  check(backend, "widening", rule, LENGTHS, { n8: [0n, 255n, 3n], w: [0xffffn, 0n, 0x8000n], flag: [1n, 0n, 1n] });
  console.log(`narrow operands, mixed tables, wide columns: every take agrees, oracle agrees (${seconds()})`);
}
{
  const rule = mapsRule();
  rules.push(rule);
  check(backend, "maps", rule, [1, 2, 5, 23, 100], {}, (n) => {
    const ops = operands(rule, n);
    ops.set("s", columnBytes(int(8), Array.from({ length: Math.max(1, n >> 2) }, (_, i) => BigInt(i * 37 + 5) & 0xffn)));
    ops.set("none", new Uint8Array(0));
    return ops;
  });
  console.log(`index maps (scale 2^70+3, offset -2^65-1, rotate -2^80-1, gathers by u32, i130 and empty columns, ...), short columns, tables: oracle agrees (${seconds()})`);
}
{
  const rule = conversionRule();
  rules.push(rule);
  const special = Object.fromEntries(rule.inputs.map(({ column, type }) => [column, cornersOf(type)]));
  check(backend, "conversions", rule, [1, 3, 17, 40], special);
  console.log(`${rule.body.length} conversions and bitcasts between ${CONVERSION_TYPES.length} types: oracle agrees (${seconds()})`);
}
for (const t of [int(32), int(130, true), F32, F16, BOOLEAN]) {
  const rule = emptyRule(t);
  const out = backend.run(rule, new Map([["a", new Uint8Array(0)]]));
  const want = oracle(rule, new Map([["a", new Uint8Array(0)]]));
  for (const c of rule.outputs) if (!same(out.get(c), want.get(c))) fail(`zero elements ${typeKey(t)} ${c}: got ${[...out.get(c)]}, want ${[...want.get(c)]}`);
}
console.log("zero elements: empty assigns and scans, every reduction gives 0");
const corner = corners(backend);
console.log(`${corner} hand-checked corner cases (${seconds()})`);

// The other lowerings of the same formats agree with the oracle too: binary32 and binary64 by soft-float, and the
// narrow formats by soft-float without the binary64 shortcut.
for (const [options, types] of [
  [{ softBinary32: true }, [F32]],
  [{ softBinary64: true }, [F64]],
  [{ noShortcut: true }, [F16, BF16, float(4, 3)]],
]) {
  const other = await openWasm(options);
  for (const t of types) check(other, `${JSON.stringify(options)} ${typeKey(t)}`, opsRule(t), [1, 17, 64], Object.fromEntries(["a", "b", "c"].map((c, i) => [c, i % 2 ? [...cornersOf(t)].reverse() : cornersOf(t)])));
  console.log(`${Object.keys(options)[0]}: ${types.map(typeKey).join(", ")} agree with the oracle (${seconds()})`);
}

// What the backend refuses, with a clear error.
for (const statement of [{ loop: {} }, { import: { operation: "x", inputs: [], outputs: [] } }]) {
  try {
    backend.run({ inputs: [], outputs: [], body: [statement] }, new Map());
    fail(`${Object.keys(statement)[0]} was not refused`);
  } catch (error) {
    console.log(`refused: ${error.message}`);
  }
}
// No format is refused: exponent fields wider than a limb (their exponents computed in several) agree too.
{
  const wide = [float(62, 10), float(64, 3), float(100, 20)];
  for (const t of wide) {
    const rule = opsRule(t);
    rules.push(rule);
    check(backend, typeKey(t), rule, [1, 17, 64], Object.fromEntries(["a", "b", "c"].map((c, i) => [c, i % 2 ? [...cornersOf(t)].reverse() : cornersOf(t)])));
  }
  console.log(`exponent fields past a limb: ${wide.map(typeKey).join(", ")} agree with the oracle (${seconds()})`);
}

// An expression nested far deeper than any stack: a chain of DEPTH adds of 1 to a read column. Nothing recurses on it,
// and its code, larger than one function may be, is split across functions the engine takes. Every element is its
// read plus DEPTH, wrapped.
{
  const DEPTH = 200000;
  const u32 = int(32);
  let expression = read("a");
  for (let d = 0; d < DEPTH; d++) expression = bin("add", u32, expression, k(u32, 1));
  const rule = ruleOf([{ column: "a", type: u32 }], [assign("r", u32, "a", expression)]);
  const size = backend.inspect(rule).bytes.length;
  const values = [...cornersOf(u32), allOnes(32) - BigInt(DEPTH), allOnes(32) - BigInt(DEPTH) + 1n];
  const want = values.map((v) => wrapBits(32, v + BigInt(DEPTH)));
  for (const take of [null, 1]) {
    const got = columnValues(u32, backend.run(rule, new Map([["a", columnBytes(u32, values)]]), take ? { take: (r) => Math.min(take, r) } : {}).get("r"));
    const bad = want.findIndex((v, i) => got[i] !== v);
    if (bad >= 0) fail(`${DEPTH} nested adds (take ${take ?? "default"}): element ${bad} is ${hex(got[bad])}, want ${hex(want[bad])}`);
  }
  console.log(`${DEPTH} nested adds: compiled in ${size} bytes, every element right (${seconds()})`);
}

// Every rule above with each statement, and each step of its expressions, in a function of its own: the values live
// between steps pass from function to function, and the oracle still agrees.
{
  const split = await openWasm({ split: 1 });
  for (const rule of rules) check(split, `split ${rule.body.length} statements`, rule, [1, 17, 64]);
  console.log(`every statement and every expression step in a function of its own: oracle agrees (${seconds()})`);
}

// More live values than a function takes as parameters or gives as results: each of WIDE sums is read twice, once
// by a chain of adds and then by a chain of xors, so all are live between the two. Split step by step, they pass
// through the spill area in memory (split every WIDE steps, so a few functions meet them all).
{
  const WIDE = Math.max(LIMITS.params, LIMITS.results) + 1;
  const u32 = int(32);
  const sums = Array.from({ length: WIDE }, (_, i) => bin("add", u32, read("a"), k(u32, i)));
  const chain = (op) => sums.reduce((acc, x) => bin(op, u32, acc, x));
  const rule = ruleOf([{ column: "a", type: u32 }], [assign("r", u32, "a", bin("sub", u32, chain("add"), chain("xor")))]);
  const values = cornersOf(u32);
  const want = values.map((v) => {
    const xs = sums.map((_, i) => wrapBits(32, v + BigInt(i)));
    return wrapBits(32, xs.reduce((x, y) => x + y) - xs.reduce((x, y) => x ^ y) + pow2(32));
  });
  for (const [name, b] of [["whole", backend], ["split", await openWasm({ split: WIDE })]]) {
    const got = columnValues(u32, b.run(rule, new Map([["a", columnBytes(u32, values)]])).get("r"));
    const bad = want.findIndex((v, i) => got[i] !== v);
    if (bad >= 0) fail(`${WIDE} live values (${name}): element ${bad} is ${hex(got[bad])}, want ${hex(want[bad])}`);
    if (name === "split" && !b.inspect(rule).spillBytes) fail(`${WIDE} live values (split): nothing passed through the spill area`);
  }
  console.log(`${WIDE} live values between steps, whole and split through the spill area: every element right (${seconds()})`);
}

// More statements than one function holds: the size one statement adds to the module, measured, gives how many
// overflow LIMITS.bodyBytes; the statements are then grouped into functions the main one calls.
{
  const u32 = int(32);
  const CHAIN = 64;
  const statement = (i) => {
    let expression = read("a");
    for (let d = 0; d < CHAIN; d++) expression = bin("add", u32, expression, k(u32, i));
    return assign(`r${i}`, u32, "a", expression);
  };
  const ruleWith = (count) => ruleOf([{ column: "a", type: u32 }], Array.from({ length: count }, (_, i) => statement(i)));
  const per = backend.inspect(ruleWith(2)).bytes.length - backend.inspect(ruleWith(1)).bytes.length;
  const count = Math.ceil(LIMITS.bodyBytes / per) + 1;
  const rule = ruleWith(count);
  const values = cornersOf(u32);
  const out = backend.run(rule, new Map([["a", columnBytes(u32, values)]]));
  let wrong = 0;
  for (let i = 0; i < count; i++) {
    const got = columnValues(u32, out.get(`r${i}`));
    if (values.some((v, j) => got[j] !== wrapBits(32, v + BigInt(CHAIN * i)))) wrong += 1;
  }
  if (wrong) fail(`${count} statements: ${wrong} give wrong elements`);
  if (!backend.inspect(rule).grouped) fail(`${count} statements: not grouped into functions`);
  console.log(`${count} statements of ${per} bytes each, past one function's ${LIMITS.bodyBytes}: every element right (${seconds()})`);
}

// The v128 instructions in the emitted modules.
const summary = new Map();
for (const rule of rules) {
  const { vectorOps } = backend.inspect(rule);
  for (const [op, n] of vectorOps) summary.set(op, (summary.get(op) ?? 0) + n);
}
const total = [...summary.values()].reduce((a, b) => a + b, 0);
console.log(`v128 instructions emitted: ${summary.size} kinds, ${total} in all`);
console.log(`  ${[...summary].sort((a, b) => b[1] - a[1]).map(([op, n]) => `${op} ${n}`).join(", ")}`);
for (const op of ["v128.load", "v128.store", "f32x4.add", "f64x2.mul", "i32x4.add", "f32x4.sqrt", "f64x2.nearest", "i8x16.popcnt"]) if (!summary.has(op)) fail(`expected ${op} among the v128 instructions`);
console.log(`default take for u8: ${backend.take(1000, int(8))}, u32: ${backend.take(1000, int(32))}, f64: ${backend.take(1000, F64)}, i130: ${backend.take(1000, int(130, true))}`);

console.log(failures ? `${failures} failures` : `all passed (${seconds()})`);
process.exitCode = failures ? 1 : 0;
