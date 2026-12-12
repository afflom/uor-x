// The WebGPU backend's test: every op of the rule language on integers of odd and even bit counts, booleans and
// float formats, run at several takes and the device's own, held word for word to a CPU oracle by the agreement
// guard, identical across takes, and checked against hand-computed corner values.
//
//   node app/host/lanes/webgpu-test.mjs
//
// The oracle below transcribes the authority, lanes/src/Ops.lex.tex with core/src/Bits.lex.tex and
// core/src/Float.lex.tex, definition by definition into BigInt arithmetic on natural numbers (subtraction stops at 0,
// as Nat's does). It shares no code with wgsl.mjs. For binary32 and binary64 its float functions are themselves checked
// against the platform's IEEE arithmetic (Math.fround and doubles) before anything runs.
import assert from "node:assert/strict";
import { guard, openWebGpu } from "./webgpu.mjs";
import { BITS_PER_BYTE, checkRule, columnBytes, columnValues, elementBits, elementBytes, expressionNodes, leftSplit, OP1, OP2, TRUTHS } from "./rule.mjs";

const TAKES = [1, 2, 3, 7, 64, 1000, null];

// ---- Types. ----
const int = (bits, signed) => ({ integer: { bits, signed } });
const float = (exponent, fraction) => ({ float: { exponent, fraction } });
const BOOL = { boolean: {} };
const U1 = int(1, false), I7 = int(7, true), U7 = int(7, false), U12 = int(12, false), I12 = int(12, true), U32 = int(32, false), I32 = int(32, true);
const U65 = int(65, false), I64 = int(64, true), I130 = int(130, true);
const F32 = float(8, 23), F64 = float(11, 52), F13 = float(5, 7), F6 = float(3, 2);
// Exponents past i32 arithmetic, so on u32 limbs: one past a word, one past a double's integers.
const F40 = float(40, 8), F70 = float(70, 12);
const key = (t) => (t.integer ? `${t.integer.signed ? "i" : "u"}${t.integer.bits}` : t.float ? `f${t.float.exponent}.${t.float.fraction}` : "boolean");

// ---- The oracle: the model's definitions over BigInt naturals. ----
const N = BigInt;
const sub0 = (a, b) => (a > b ? a - b : 0n);
const quot = (a, b) => (b === 0n ? 0n : a / b);
const remn = (a, b) => (b === 0n ? 0n : a % b);
const pow2 = (k) => 1n << N(k);
const truth = (holds) => (holds ? 1n : 0n);
const bitLength = (x) => (x === 0n ? 0n : N(x.toString(2).length));

// Bits.
const signBit = (bits) => pow2(bits - 1n);
const wrapBits = (bits, x) => x % pow2(bits);
const signedOf = (bits, signed, repr) => (signed && signBit(bits) <= repr ? { negative: true, magnitude: sub0(pow2(bits), repr) } : { negative: false, magnitude: repr });
const reprOf = (bits, v) => (v.negative && wrapBits(bits, v.magnitude) !== 0n ? sub0(pow2(bits), wrapBits(bits, v.magnitude)) : wrapBits(bits, v.magnitude));
const value = (v) => (v.negative ? -v.magnitude : v.magnitude);
const signed = (x) => ({ negative: x < 0n, magnitude: x < 0n ? -x : x });
const fitsIn = (bits, s, v) => (s ? (v.negative ? v.magnitude <= signBit(bits) : v.magnitude + 1n <= signBit(bits)) : (!v.negative || v.magnitude === 0n) && v.magnitude + 1n <= pow2(bits));
const bitsOp = (f) => (width, a, b) => {
  let out = 0n;
  for (let k = 0n; k < width; k++) out |= N(f((a >> k) & 1n, (b >> k) & 1n)) << k;
  return out;
};
const bitsAnd = bitsOp((x, y) => x & y), bitsOr = bitsOp((x, y) => x | y), bitsXor = bitsOp((x, y) => x ^ y);
const shiftRight = (bits, s, repr, amount) => {
  const v = signedOf(bits, s, repr);
  return v.negative ? reprOf(bits, { negative: true, magnitude: quot(v.magnitude + sub0(pow2(amount), 1n), pow2(amount)) }) : quot(repr, pow2(amount));
};
const reprLess = (bits, s, a, b) => (s ? (!(signBit(bits) <= a) && b < signBit(bits) && a < b) || (signBit(bits) <= a && (b < signBit(bits) || a < b)) : a < b);
const reprAtMost = (bits, s, a, b) => (s ? !reprLess(bits, true, b, a) : a <= b);

// Ops (integers).
const allOnes = (bits) => sub0(pow2(bits), 1n);
const amountOf = (bits, amount) => remn(amount, bits);
const countOnes = (bits, x) => { let c = 0n; for (let k = 0n; k < bits; k++) c += (x >> k) & 1n; return c; };
const countLeading = (bits, x) => (bits === 0n ? 0n : pow2(bits - 1n) <= x ? 0n : countLeading(bits - 1n, x) + 1n);
const countTrailing = (bits, x) => { let c = 0n; for (; c < bits && ((x >> c) & 1n) === 0n; c++); return c; };
const reverseLow = (bits, x) => { let built = 0n; for (let k = 0n; k < bits; k++, x /= 2n) built = built * 2n + (x % 2n); return built; };
const BYTE = 8n;
const bytesFor = (bits) => quot(bits + BYTE - 1n, BYTE);
const reverseBytes = (count, x) => { let built = 0n; for (let k = 0n; k < count; k++, x /= pow2(BYTE)) built = built * pow2(BYTE) + (x % pow2(BYTE)); return built; };
const intOf = (bits, s, x) => signedOf(bits, s, x);
function intUnary(op, bits, s, x) {
  switch (op) {
    case "not": return sub0(allOnes(bits), x);
    case "neg": return wrapBits(bits, sub0(pow2(bits), x));
    case "succ": return wrapBits(bits, x + 1n);
    case "pred": return wrapBits(bits, x + allOnes(bits));
    case "abs": return s && signBit(bits) <= x ? wrapBits(bits, sub0(pow2(bits), x)) : x;
    case "popcount": return countOnes(bits, x);
    case "leadingZeros": return countLeading(bits, x);
    case "trailingZeros": return countTrailing(bits, x);
    // The one difference from the model: cut back to the type's bits.
    case "swapBytes": return reverseBytes(bytesFor(bits), x);
    case "reverseBits": return reverseLow(bits, x);
    default: return x;
  }
}
const rotateLeft = (bits, x, k) => wrapBits(bits, x * pow2(k)) + quot(x, pow2(sub0(bits, k)));
const powerBits = (count, bits, base, exponent, acc) => {
  for (let k = 0n; k < count; k++, base = wrapBits(bits, base * base), exponent = quot(exponent, 2n)) if (remn(exponent, 2n) !== 0n) acc = wrapBits(bits, acc * base);
  return acc;
};
const ordering = (bits, less, same) => (same ? 0n : less ? allOnes(bits) : 1n);
function intBinary(op, bits, s, a, b) {
  switch (op) {
    case "add": return wrapBits(bits, a + b);
    case "sub": return wrapBits(bits, a + sub0(pow2(bits), wrapBits(bits, b)));
    case "mul": return wrapBits(bits, a * b);
    case "div": return b === 0n ? allOnes(bits) : s ? reprOf(bits, { negative: intOf(bits, true, a).negative !== intOf(bits, true, b).negative, magnitude: quot(intOf(bits, true, a).magnitude, intOf(bits, true, b).magnitude) }) : quot(a, b);
    case "rem": return b === 0n ? a : s ? reprOf(bits, { negative: intOf(bits, true, a).negative, magnitude: remn(intOf(bits, true, a).magnitude, intOf(bits, true, b).magnitude) }) : remn(a, b);
    case "min": return reprLess(bits, s, b, a) ? b : a;
    case "max": return reprLess(bits, s, a, b) ? b : a;
    case "and": return bitsAnd(bits, a, b);
    case "or": return bitsOr(bits, a, b);
    case "xor": return bitsXor(bits, a, b);
    case "shl": return wrapBits(bits, a * pow2(amountOf(bits, b)));
    case "shr": return shiftRight(bits, s, a, amountOf(bits, b));
    case "rotl": return rotateLeft(bits, a, amountOf(bits, b));
    case "rotr": return rotateLeft(bits, a, sub0(bits, amountOf(bits, b)));
    case "copySign": return a;
    case "pow": return powerBits(bits, bits, a, b, wrapBits(bits, 1n));
    case "eq": return truth(a === b);
    case "ne": return truth(a !== b);
    case "lt": return truth(reprLess(bits, s, a, b));
    case "le": return truth(reprAtMost(bits, s, a, b));
    case "gt": return truth(reprLess(bits, s, b, a));
    case "ge": return truth(reprAtMost(bits, s, b, a));
    case "cmp": return ordering(bits, reprLess(bits, s, a, b), a === b);
    case "addOverflows": return truth(s ? !fitsIn(bits, true, signed(value(intOf(bits, true, a)) + value(intOf(bits, true, b)))) : pow2(bits) <= a + b);
    case "subOverflows": return truth(s ? !fitsIn(bits, true, signed(value(intOf(bits, true, a)) - value(intOf(bits, true, b)))) : a < b);
    case "mulOverflows": return truth(s ? !fitsIn(bits, true, signed(value(intOf(bits, true, a)) * value(intOf(bits, true, b)))) : pow2(bits) <= a * b);
  }
  throw new Error(`oracle: no integer op ${op}`);
}

// Float (core/src/Float.lex.tex), e exponent bits and m fraction bits.
const fSign = (e, m) => pow2(e + m), fUnit = (m) => pow2(m), fEmax = (e) => sub0(pow2(e), 1n), fBias = (e) => sub0(pow2(sub0(e, 1n)), 1n);
const fBm = (e, m) => fBias(e) + m, fPrecision = (m) => m + 1n, GR = 2n, fSpare = fPrecision(0n) + GR, fRoundingWidth = (m) => m + fSpare, fQuotientShift = (m) => m + m + fSpare;
const fInf = (e, m) => fEmax(e) * fUnit(m), fQuietBit = (m) => pow2(sub0(m, 1n)), fNan = (e, m) => fInf(e, m) + fQuietBit(m);
const fMag = (e, m, x) => remn(x, fSign(e, m)), fNegative = (e, m, x) => fSign(e, m) <= x, fField = (e, m, x) => quot(fMag(e, m, x), fUnit(m)), fFraction = (m, x) => remn(x, fUnit(m));
const fSig = (e, m, x) => (fField(e, m, x) === 0n ? fFraction(m, x) : fFraction(m, x) + fUnit(m)), fExp = (e, m, x) => (fField(e, m, x) === 0n ? 1n : fField(e, m, x));
const fIsNan = (e, m, x) => fInf(e, m) < fMag(e, m, x), fIsInf = (e, m, x) => fMag(e, m, x) === fInf(e, m);
const fQuiet = (e, m, x) => (remn(quot(x, fQuietBit(m)), 2n) === 1n ? x : x + fQuietBit(m));
const fNeg = (e, m, x) => (fNegative(e, m, x) ? sub0(x, fSign(e, m)) : x + fSign(e, m)), fSigned = (e, m, s, x) => (s ? fSign(e, m) : 0n) + x;
const fCopySign = (e, m, a, b) => fSigned(e, m, fNegative(e, m, b), fMag(e, m, a));
function fRound(e, m, s, n0, tp, tn0, st) {
  const p = fPrecision(m), l0 = bitLength(n0), w = sub0(p, l0), n = n0 * pow2(w), tn = tn0 + w, l = l0 + w;
  const k1 = sub0(l, p), k2 = sub0(1n + tn, tp), k = k2 <= k1 ? k1 : k2;
  if (l + GR <= k) return fSigned(e, m, s, 0n);
  const pk = pow2(k), q = quot(n, pk), r = remn(n, pk), h = quot(pk, 2n);
  const up = 1n <= k && (h < r || (r === h && (st || remn(q, 2n) === 1n)));
  const q2 = q + (up ? 1n : 0n), carry = q2 === pow2(p), q3 = carry ? fUnit(m) : q2, el = tp + k + (carry ? 1n : 0n);
  if (q3 < fUnit(m)) return fSigned(e, m, s, q3);
  const ef = sub0(el, tn);
  return fEmax(e) <= ef ? fSigned(e, m, s, fInf(e, m)) : fSigned(e, m, s, ef * fUnit(m) + sub0(q3, fUnit(m)));
}
function fSumCore(e, m, guardBits, shift, tn, s1, g1, e1, s2, g2, e2) {
  const d = sub0(e1, e2), same = s1 === s2;
  if (d <= guardBits) {
    const x = g1 * pow2(d);
    if (same) return fRound(e, m, s1, x + g2, e2, tn, false);
    if (x === g2) return 0n;
    return g2 < x ? fRound(e, m, s1, x - g2, e2, tn, false) : fRound(e, m, s2, g2 - x, e2, tn, false);
  }
  const w = g1 * pow2(shift);
  return same ? fRound(e, m, s1, w, e1, tn + shift, true) : fRound(e, m, s1, sub0(w, 1n), e1, tn + shift, true);
}
function fAdd(e, m, a, b) {
  if (fIsNan(e, m, a)) return fQuiet(e, m, a);
  if (fIsNan(e, m, b)) return fQuiet(e, m, b);
  const sa = fNegative(e, m, a), sb = fNegative(e, m, b), ma = fMag(e, m, a), mb = fMag(e, m, b);
  if (fIsInf(e, m, a)) return fIsInf(e, m, b) && sa !== sb ? fNan(e, m) : a;
  if (fIsInf(e, m, b)) return b;
  if (ma === 0n && mb === 0n) return fSigned(e, m, sa && sb, 0n);
  if (ma === 0n) return b;
  if (mb === 0n) return a;
  const ga = fSig(e, m, a), gb = fSig(e, m, b), ea = fExp(e, m, a), eb = fExp(e, m, b);
  return eb <= ea ? fSumCore(e, m, fRoundingWidth(m), GR, 0n, sa, ga, ea, sb, gb, eb) : fSumCore(e, m, fRoundingWidth(m), GR, 0n, sb, gb, eb, sa, ga, ea);
}
const fSub = (e, m, a, b) => (fIsNan(e, m, b) ? fAdd(e, m, a, b) : fAdd(e, m, a, fNeg(e, m, b)));
function fMul(e, m, a, b) {
  if (fIsNan(e, m, a)) return fQuiet(e, m, a);
  if (fIsNan(e, m, b)) return fQuiet(e, m, b);
  const s = fNegative(e, m, a) !== fNegative(e, m, b), zero = fMag(e, m, a) === 0n || fMag(e, m, b) === 0n;
  if (fIsInf(e, m, a) || fIsInf(e, m, b)) return zero ? fNan(e, m) : fSigned(e, m, s, fInf(e, m));
  if (zero) return fSigned(e, m, s, 0n);
  return fRound(e, m, s, fSig(e, m, a) * fSig(e, m, b), fExp(e, m, a) + fExp(e, m, b), fBm(e, m), false);
}
function fDiv(e, m, a, b) {
  if (fIsNan(e, m, a)) return fQuiet(e, m, a);
  if (fIsNan(e, m, b)) return fQuiet(e, m, b);
  const s = fNegative(e, m, a) !== fNegative(e, m, b);
  if (fIsInf(e, m, a)) return fIsInf(e, m, b) ? fNan(e, m) : fSigned(e, m, s, fInf(e, m));
  if (fIsInf(e, m, b)) return fSigned(e, m, s, 0n);
  if (fMag(e, m, b) === 0n) return fMag(e, m, a) === 0n ? fNan(e, m) : fSigned(e, m, s, fInf(e, m));
  if (fMag(e, m, a) === 0n) return fSigned(e, m, s, 0n);
  const shift = fQuotientShift(m), gb = fSig(e, m, b), num = fSig(e, m, a) * pow2(shift);
  return fRound(e, m, s, quot(num, gb), fExp(e, m, a) + fBm(e, m), fExp(e, m, b) + shift, 0n < remn(num, gb));
}
const fPowMod = (k, md) => (k === 0n ? remn(1n, md) : ((h) => (remn(k, 2n) === 1n ? remn(remn(h * h, md) * 2n, md) : remn(h * h, md)))(fPowMod(quot(k, 2n), md)));
function fRem(e, m, a, b) {
  if (fIsNan(e, m, a)) return fQuiet(e, m, a);
  if (fIsNan(e, m, b)) return fQuiet(e, m, b);
  if (fIsInf(e, m, a) || fMag(e, m, b) === 0n) return fNan(e, m);
  if (fIsInf(e, m, b) || fMag(e, m, a) === 0n) return a;
  const sa = fNegative(e, m, a), ga = fSig(e, m, a), gb = fSig(e, m, b), ea = fExp(e, m, a), eb = fExp(e, m, b);
  if (eb <= ea) return fRound(e, m, sa, remn(ga * fPowMod(ea - eb, gb), gb), eb, 0n, false);
  const d = eb - ea;
  return fPrecision(m) <= d ? a : fRound(e, m, sa, remn(ga, gb * pow2(d)), ea, 0n, false);
}
const fKey = (e, m, x) => (fNegative(e, m, x) ? sub0(fSign(e, m), fMag(e, m, x)) : fSign(e, m) + x);
const fOrdered = (e, m, a, b) => !fIsNan(e, m, a) && !fIsNan(e, m, b);
const fEq = (e, m, a, b) => fOrdered(e, m, a, b) && fKey(e, m, a) === fKey(e, m, b);
const fLt = (e, m, a, b) => fOrdered(e, m, a, b) && fKey(e, m, a) < fKey(e, m, b);
const fLe = (e, m, a, b) => fOrdered(e, m, a, b) && fKey(e, m, a) <= fKey(e, m, b);
const fBelow = (e, m, a, b) => fKey(e, m, a) < fKey(e, m, b) || (fKey(e, m, a) === fKey(e, m, b) && fNegative(e, m, a));
const fMinimum = (e, m, a, b) => (fIsNan(e, m, a) ? fQuiet(e, m, a) : fIsNan(e, m, b) ? fQuiet(e, m, b) : fBelow(e, m, a, b) ? a : b);
const fMaximum = (e, m, a, b) => (fIsNan(e, m, a) ? fQuiet(e, m, a) : fIsNan(e, m, b) ? fQuiet(e, m, b) : fBelow(e, m, b, a) ? a : b);
function fFma(e, m, a, b, c) {
  if (fIsNan(e, m, a)) return fQuiet(e, m, a);
  if (fIsNan(e, m, b)) return fQuiet(e, m, b);
  if (fIsNan(e, m, c)) return fQuiet(e, m, c);
  const sp = fNegative(e, m, a) !== fNegative(e, m, b), sc = fNegative(e, m, c);
  const pzero = fMag(e, m, a) === 0n || fMag(e, m, b) === 0n, pinf = fIsInf(e, m, a) || fIsInf(e, m, b);
  if (pinf && pzero) return fNan(e, m);
  if (pinf) return fIsInf(e, m, c) && sp !== sc ? fNan(e, m) : fSigned(e, m, sp, fInf(e, m));
  if (fIsInf(e, m, c)) return c;
  if (pzero) return fMag(e, m, c) === 0n ? fSigned(e, m, sp && sc, 0n) : c;
  const gp = fSig(e, m, a) * fSig(e, m, b), ep = fExp(e, m, a) + fExp(e, m, b), bm = fBm(e, m);
  if (fMag(e, m, c) === 0n) return fRound(e, m, sp, gp, ep, bm, false);
  const gc = fSig(e, m, c), ec = fExp(e, m, c) + bm, guardBits = fPrecision(m) + fPrecision(m) + fRoundingWidth(m);
  return ec <= ep ? fSumCore(e, m, guardBits, fRoundingWidth(m), bm, sp, gp, ep, sc, gc, ec) : fSumCore(e, m, guardBits, fRoundingWidth(m), bm, sc, gc, ec, sp, gp, ep);
}
const isqrt = (x) => { let r = 0n; for (let i = bitLength(x); i > 0n; i--) { const c = r + pow2(i - 1n); if (c * c <= x) r = c; } return r; };
function fSqrt(e, m, x) {
  if (fIsNan(e, m, x)) return fQuiet(e, m, x);
  if (fMag(e, m, x) === 0n) return x;
  if (fNegative(e, m, x)) return fNan(e, m);
  if (fIsInf(e, m, x)) return x;
  const g = fRoundingWidth(m), z = fExp(e, m, x) + fBm(e, m), odd = remn(z, 2n), w = fSig(e, m, x) * pow2(2n * g + odd), q = isqrt(w);
  return fRound(e, m, false, q, quot(sub0(z, odd), 2n), g, q * q !== w);
}
function fIntegral(e, m, mode, x) {
  if (fIsInf(e, m, x)) return x;
  if (fIsNan(e, m, x)) return fQuiet(e, m, x);
  const s = fNegative(e, m, x), ex = fExp(e, m, x), bm = fBm(e, m);
  if (bm <= ex) return x;
  const d = bm - ex, cap = fPrecision(m) + 1n, pk = pow2(d <= cap ? d : cap), g = fSig(e, m, x), q = quot(g, pk), r = remn(g, pk), h = quot(pk, 2n);
  const up = { trunc: false, floor: s && 0n < r, ceil: !s && 0n < r, nearest: h < r || (0n < r && r === h && remn(q, 2n) === 1n) }[mode];
  return fRound(e, m, s, q + (up ? 1n : 0n), bm, 0n, false);
}
const fOfNat = (e, m, x) => fRound(e, m, false, x, fBm(e, m), 0n, false);
function fToNat(e, m, width, x) {
  if (fIsNan(e, m, x) || fNegative(e, m, x)) return 0n;
  const top = sub0(pow2(width), 1n);
  if (fIsInf(e, m, x)) return top;
  const ex = fExp(e, m, x), g = fSig(e, m, x), bm = fBm(e, m);
  if (bm <= ex) {
    const d = ex - bm;
    if (width <= d) return top;
    const y = g * pow2(d);
    return y <= top ? y : top;
  }
  const d = bm - ex;
  if (fPrecision(m) <= d) return 0n;
  const y = quot(g, pow2(d));
  return y <= top ? y : top;
}
function fToInt(e, m, width, x) {
  const h = sub0(width, 1n);
  if (fIsNan(e, m, x)) return 0n;
  if (fNegative(e, m, x)) {
    const a = fToNat(e, m, width, fMag(e, m, x)), c = pow2(h) <= a ? pow2(h) : a;
    return c === 0n ? 0n : sub0(pow2(width), c);
  }
  return fToNat(e, m, h, x);
}
const fOfInt = (e, m, width, x) => (pow2(sub0(width, 1n)) <= x ? fSigned(e, m, true, fOfNat(e, m, sub0(pow2(width), x))) : fOfNat(e, m, x));
function fConvert(e, m, se, sm, x) {
  const s = fNegative(se, sm, x);
  if (fIsNan(se, sm, x)) return fSigned(e, m, s, fNan(e, m));
  if (fIsInf(se, sm, x)) return fSigned(e, m, s, fInf(e, m));
  if (fMag(se, sm, x) === 0n) return fSigned(e, m, s, 0n);
  return fRound(e, m, s, fSig(se, sm, x), fExp(se, sm, x) + fBm(e, m), fBm(se, sm), false);
}

// Ops (floats and the dispatch on types).
const fWidth = (e, m) => e + m + 1n;
const canonical = (e, m, x) => (fIsNan(e, m, x) ? fNan(e, m) : x);
const em = (t) => [N(t.float.exponent), N(t.float.fraction)];
function floatUnary(op, e, m, x) {
  switch (op) {
    case "neg": return fNeg(e, m, x);
    case "abs": return fMag(e, m, x);
    case "sqrt": return canonical(e, m, fSqrt(e, m, x));
    case "ceil": case "floor": case "trunc": case "nearest": return canonical(e, m, fIntegral(e, m, op, x));
    default: return intUnary(op, fWidth(e, m), false, x);
  }
}
function floatBinary(op, e, m, a, b) {
  switch (op) {
    case "add": return canonical(e, m, fAdd(e, m, a, b));
    case "sub": return canonical(e, m, fSub(e, m, a, b));
    case "mul": return canonical(e, m, fMul(e, m, a, b));
    case "div": return canonical(e, m, fDiv(e, m, a, b));
    case "rem": return canonical(e, m, fRem(e, m, a, b));
    case "min": return canonical(e, m, fMinimum(e, m, a, b));
    case "max": return canonical(e, m, fMaximum(e, m, a, b));
    case "copySign": return fCopySign(e, m, a, b);
    case "eq": return truth(fEq(e, m, a, b));
    case "ne": return truth(!fEq(e, m, a, b));
    case "lt": return truth(fLt(e, m, a, b));
    case "le": return truth(fLe(e, m, a, b));
    case "gt": return truth(fLt(e, m, b, a));
    case "ge": return truth(fLe(e, m, b, a));
    case "cmp": return ordering(fWidth(e, m), fBelow(e, m, a, b), a === b);
    case "addOverflows": case "subOverflows": case "mulOverflows": return 0n;
    default: return intBinary(op, fWidth(e, m), false, a, b);
  }
}
const bitsOf = (t) => N(elementBits(t));
const wordUnary = (op, t, x) => (t.integer ? intUnary(op, N(t.integer.bits), t.integer.signed, x) : t.float ? floatUnary(op, ...em(t), x) : intUnary(op, 1n, false, x));
const wordBinary = (op, t, a, b) => (t.integer ? intBinary(op, N(t.integer.bits), t.integer.signed, a, b) : t.float ? floatBinary(op, ...em(t), a, b) : intBinary(op, 1n, false, a, b));
const wordFma = (t, a, b, c) => (t.float ? canonical(...em(t), fFma(...em(t), a, b, c)) : wrapBits(bitsOf(t), a * b + c));
function convertWord(source, target, x) {
  if (source.integer) {
    const bits = N(source.integer.bits);
    if (target.integer) return reprOf(N(target.integer.bits), intOf(bits, source.integer.signed, x));
    if (target.float) return source.integer.signed ? fOfInt(...em(target), bits, x) : fOfNat(...em(target), x);
    return truth(x !== 0n);
  }
  if (source.boolean) return target.float ? fOfNat(...em(target), x) : x;
  const [e, m] = em(source);
  if (target.integer) return target.integer.signed ? fToInt(e, m, N(target.integer.bits), x) : fToNat(e, m, N(target.integer.bits), x);
  if (target.float) return canonical(...em(target), fConvert(...em(target), e, m, x));
  return truth(fMag(e, m, x) !== 0n);
}
const unaryWord = (op, t, target, x) => (op === "convert" ? convertWord(t, target, x) : op === "bitcast" ? wrapBits(bitsOf(target), x) : wordUnary(op, t, x));

// Expressions and statements, as rule.mjs describes them. An expression is its node list (rule.mjs expressionNodes,
// operands first), evaluated in order, so it may nest to any depth.
function evaluate(nodes, columns, i) {
  const values = [];
  for (const { kind, e, operands } of nodes) values.push(evaluateNode(kind, e, columns, i, operands.map((k) => values[k])));
  return values.at(-1);
}
// One node, given its operands' values.
function evaluateNode(kind, e, columns, i, operands) {
  const [x, y, z] = operands;
  switch (kind) {
    case "constant": return wrapBits(bitsOf(e.type), N(e.value));
    // The index wrapped to an integer type, a boolean's low bit, rounded to a float format (as wasm.mjs reads lane).
    case "lane": return e.type.float ? fOfNat(...em(e.type), N(i)) : wrapBits(bitsOf(e.type), N(i));
    // The index modulo the column's length; an empty column reads zero.
    case "read": { const c = columns.get(e.column); return c.length ? c[i % c.length] : 0n; }
    case "readAt": {
      const c = columns.get(e.column);
      if (c.length === 0) return 0n;
      const n = N(c.length);
      if (e.map.gather) {
        const ix = columns.get(e.map.gather.column);
        return c[Number((ix.length ? ix[i % ix.length] : 0n) % n)];
      }
      const { scale, offset } = e.map.affine ?? { scale: 1n, offset: e.map.rotate.by };
      return c[Number((((N(scale) * N(i) + N(offset)) % n) + n) % n)];
    }
    case "unary": return unaryWord(e.op, e.type, e.target, x);
    case "binary": return wordBinary(e.op, e.type, x, y);
    case "ternary": return e.op === "fma" ? wordFma(e.type, x, y, z) : x !== 0n ? y : z;
    // The selector, then the candidates.
    case "table": return x < N(operands.length - 1) ? operands[Number(x) + 1] : 0n;
  }
  throw new Error(`oracle: no expression ${kind}`);
}
const oracle = {
  name: "model-transcription",
  run(rule, operands) {
    const types = checkRule(rule);
    const columns = new Map(rule.inputs.map(({ column, type }) => [column, columnValues(type, operands.get(column))]));
    for (const statement of rule.body) {
      const [kind] = Object.keys(statement);
      const s = statement[kind];
      const n = columns.get(s.length.of).length;
      const nodes = expressionNodes(s.expression);
      const values = Array.from({ length: n }, (_, i) => evaluate(nodes, columns, i));
      if (kind === "assign") {
        columns.set(s.column, values);
        continue;
      }
      // The tree of rule.mjs, recursively: the left subtree holds the largest power of two below n.
      const memo = new Map();
      const tree = (from, count) => {
        if (count === 1) return values[from];
        const k = `${from}/${count}`;
        if (!memo.has(k)) memo.set(k, wordBinary(s.op, s.type, tree(from, leftSplit(count)), tree(from + leftSplit(count), count - leftSplit(count))));
        return memo.get(k);
      };
      columns.set(s.column, kind === "reduce" ? [n === 0 ? 0n : tree(0, n)] : values.map((_, i) => tree(0, i + 1)));
    }
    return new Map(rule.outputs.map((c) => [c, elementBytesOf(types.get(c), columns.get(c))]));
  },
};

// ---- The transcription against the platform's IEEE arithmetic, binary32 and binary64. ----
const view = new DataView(new ArrayBuffer(8));
const f64 = { t: F64, toNum: (v) => (view.setBigUint64(0, v), view.getFloat64(0)), toBits: (x) => (view.setFloat64(0, x), view.getBigUint64(0)), round: (x) => x };
const f32 = { t: F32, toNum: (v) => (view.setUint32(0, Number(v)), view.getFloat32(0)), toBits: (x) => (view.setFloat32(0, x), N(view.getUint32(0))), round: Math.fround };
const NATIVE = { add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => a / b, rem: (a, b) => a % b };
const NATIVE_UNARY = { sqrt: Math.sqrt, trunc: Math.trunc, floor: Math.floor, ceil: Math.ceil };
function checkTranscription(native, as, bs) {
  const nan = floatBinary("add", ...em(native.t), floatNanOf(native.t), 0n);
  let checked = 0;
  const expect = (want, got, what) => {
    if (Number.isNaN(want)) assert.equal(got, nan, `${what}: NaN`);
    else assert.equal(got, native.toBits(want), what);
    checked++;
  };
  as.forEach((a, k) => {
    const b = bs[k];
    for (const [op, f] of Object.entries(NATIVE)) expect(native.round(f(native.toNum(a), native.toNum(b))), floatBinary(op, ...em(native.t), a, b), `${op}(${a.toString(16)}, ${b.toString(16)})`);
    for (const [op, f] of Object.entries(NATIVE_UNARY)) expect(native.round(f(native.toNum(a))), floatUnary(op, ...em(native.t), a), `${op}(${a.toString(16)})`);
  });
  return checked;
}
const floatNanOf = (t) => fNan(...em(t));

// ---- Inputs. ----
let seed = 0x9e3779b97f4a7c15n;
const random = (bits) => {
  let v = 0n;
  for (let k = 0; k < bits; k += 64) {
    seed ^= (seed << 13n) & allOnes(64n);
    seed ^= seed >> 7n;
    seed ^= (seed << 17n) & allOnes(64n);
    v = (v << 64n) | seed;
  }
  return v & allOnes(N(bits));
};
function intValues(t, n, salt) {
  const B = t.integer.bits;
  const corners = [0n, 1n, allOnes(N(B)), pow2(B - 1), allOnes(N(B - 1)), 2n, N(B), N(B + 1)].map((v) => v & allOnes(N(B)));
  return Array.from({ length: n }, (_, i) => (i < corners.length ? corners[(i + salt) % corners.length] : i % 5 === 0 ? random(Math.min(8, B)) : random(B)));
}
function floatValues(t, n, salt) {
  const [e, m] = em(t);
  const one = fBias(e) << m, sign = fSign(e, m), half = (fBias(e) - 1n) << m;
  const corners = [0n, sign, fInf(e, m), sign | fInf(e, m), fNan(e, m), fNan(e, m) | sign | 1n, 1n, allOnes(m), fUnit(m), one, one | sign, one + 1n, fInf(e, m) - 1n, one + fQuietBit(m), 3n, sign | 1n, half, half | sign, (fBias(e) + 1n) << m | fQuietBit(m)];
  return Array.from({ length: n }, (_, i) => {
    if (i < corners.length) return corners[(i + salt) % corners.length];
    // Mostly finite values within a few binades of one, so sums cancel and products stay in range; some anything.
    if (i % 4 === 3) return random(Number(e + m + 1n));
    const binade = (fBias(e) + random(3) - 3n) << m;
    return (random(1) ? sign : 0n) | binade | random(Number(m));
  });
}
const valuesOf = (t, n, salt = 0) => (t.integer ? intValues(t, n, salt) : t.float ? floatValues(t, n, salt) : Array.from({ length: n }, () => random(1)));

// ---- Rules. ----
const read = (column) => ({ read: { column } });
const bin = (op, type, left, right) => ({ binary: { op, type, left, right } });
const un = (op, type, arg, target) => ({ unary: target ? { op, type, arg, target } : { op, type, arg } });
const ter = (op, type, a, b, c) => ({ ternary: { op, type, a, b, c } });
const assign = (column, type, expression, of = "a") => ({ assign: { column, type, length: { of }, expression } });
const reduce = (column, op, type, expression, of = "a") => ({ reduce: { column, op, type, length: { of }, expression } });
const scan = (column, op, type, expression, of = "a") => ({ scan: { column, op, type, length: { of }, expression } });
function ruleOf(inputs, body) {
  const rule = { inputs: inputs.map(([column, type]) => ({ column, type })), outputs: body.map((s) => Object.values(s)[0].column), body };
  checkRule(rule);
  return rule;
}
// A column's values as its elements' bytes, every byte kept: a swapBytes word passes its type's bits when the width is
// not whole bytes (columnBytes would cut it back).
function elementBytesOf(type, values) {
  const size = elementBytes(type);
  const out = new Uint8Array(values.length * size);
  const byte = BigInt(BITS_PER_BYTE);
  const byteMask = (1n << byte) - 1n;
  values.forEach((value, i) => {
    let v = BigInt(value);
    for (let b = 0; b < size; b++, v >>= byte) out[i * size + b] = Number(v & byteMask);
  });
  return out;
}
const operandsOf = (rule, values) => new Map(rule.inputs.map(({ column, type }) => [column, columnBytes(type, values[column])]));
// Every op of the language read on type t: each Op1 but the conversions, each Op2, fma and select.
const everyOp = (t) => [
  ...OP1.filter((op) => op !== "convert" && op !== "bitcast").map((op) => assign(`u_${op}`, t, un(op, t, read("a")))),
  ...OP2.map((op) => assign(`b_${op}`, TRUTHS.includes(op) ? BOOL : t, bin(op, t, read("a"), read("b")))),
  assign("fma", t, ter("fma", t, read("a"), read("b"), read("c"))),
  assign("select", t, ter("select", t, read("b"), read("a"), read("c"))),
];

const cases = [];
const add = (label, rule, values, { takes = TAKES, expect = null, storage } = {}) => cases.push({ label, rule, operands: operandsOf(rule, values), takes, expect, storage });

for (const t of [BOOL, U1, I7, U12, I12, I32, I64, U65, I130, F32, F64, F13, F40, F70]) {
  const n = 70;
  add(`every op on ${key(t)}`, ruleOf([["a", t], ["b", t], ["c", t]], everyOp(t)), { a: valuesOf(t, n, 0), b: valuesOf(t, n, 3), c: valuesOf(t, n, 6) });
}
// A 6-bit float format: every pair of values, every op.
{
  const t = F6;
  const all = Array.from({ length: 1 << elementBits(t) }, (_, k) => N(k));
  const a = all.flatMap((x) => all.map(() => x));
  const b = all.flatMap(() => all);
  add("every op on f3.2, exhaustively", ruleOf([["a", t], ["b", t], ["c", t]], everyOp(t)), { a, b, c: b.map((x, k) => all[(k * 7) % all.length]) }, { takes: [64, 1000, null] });
}
// Conversions between wide-exponent floats, the i32-exponent ones, and integers: both directions, saturating.
{
  const n = 120;
  const pairs = [[F40, F32], [F40, F64], [F40, F70], [F70, F13], [F40, I64], [F70, U65], [I130, F40], [I64, F70]];
  const types = {};
  const body = [];
  pairs.forEach(([from, to], k) => {
    types[`s${k}`] = from;
    body.push(assign(`c${k}`, to, un("convert", from, read(`s${k}`), to), "s0"));
    types[`t${k}`] = to;
    body.push(assign(`d${k}`, from, un("convert", to, read(`t${k}`), from), "s0"));
  });
  const values = Object.fromEntries(Object.entries(types).map(([column, t], k) => [column, valuesOf(t, n, k)]));
  add("wide-exponent conversions", ruleOf(Object.entries(types), body), values);
}
// Words narrower than the type an op reads, conversions, bitcasts, lanes, constants, tables, index maps.
{
  const n = 300;
  const cv = (from, to, col, op = "convert") => un(op, from, read(col), to);
  const body = [
    assign("narrowAdd", U65, bin("add", U65, read("u7"), read("i12"))),
    assign("narrowMul", I12, bin("mul", I12, read("u7"), read("bo"))),
    assign("narrowLt", BOOL, bin("lt", I12, read("u7"), read("i12"))),
    assign("narrowF", F64, bin("add", F64, read("f32"), read("f13"))),
    assign("wideColumn", U65, read("i7")),
    assign("boolOps", BOOL, bin("xor", BOOL, bin("and", BOOL, read("bo"), read("bo2")), un("not", BOOL, read("bo2")))),
    ...[
      [I7, U65, "i7"], [U65, I12, "u65"], [I12, I130, "i12"], [U65, U7, "u65"], [I130, F64, "i130"], [U65, F32, "u65"], [U7, F32, "u7"], [I12, F13, "i12"],
      [F64, I130, "f64"], [F32, U7, "f32"], [F32, I12, "f32"], [F13, I7, "f13"], [F64, U1, "f64"], [F64, I32, "f64"], [F32, U65, "f32"],
      [F32, F64, "f32"], [F64, F32, "f64"], [F64, F13, "f64"], [F13, F32, "f13"], [F32, F13, "f32"],
      [BOOL, I12, "bo"], [BOOL, F13, "bo"], [BOOL, BOOL, "bo"], [I12, BOOL, "i12"], [U65, BOOL, "u65"], [F32, BOOL, "f32"], [F13, BOOL, "f13"],
    ].map(([from, to, col]) => assign(`${key(from)}_${key(to)}_${col}`, to, cv(from, to, col))),
    assign("bits32", U32, cv(F32, U32, "f32", "bitcast")),
    assign("u1bool", BOOL, cv(U1, BOOL, "u1", "bitcast")),
    assign("boolu1", U1, cv(BOOL, U1, "bo", "bitcast")),
    assign("lane_u7", U7, { lane: { type: U7 } }),
    assign("lane_f13", F13, { lane: { type: F13 } }),
    assign("lane_i130", I130, { lane: { type: I130 } }),
    assign("lane_bool", BOOL, { lane: { type: BOOL } }),
    assign("const65", U65, bin("add", U65, read("u65"), { constant: { type: U65, value: (1n << 64n) | 5n } })),
    assign("table", U65, { table: { selector: read("i7"), candidates: [read("u65"), bin("add", U65, read("u65"), read("u65")), read("u7"), { constant: { type: U7, value: 7n } }] } }),
    assign("tableWide", I130, { table: { selector: read("u65"), candidates: [read("i130"), read("u7")] } }),
    assign("selectF", F64, ter("select", F64, read("f13"), read("f64"), read("f32"))),
    assign("affine", I12, { readAt: { column: "i12", map: { affine: { scale: 3n, offset: -5n } } } }),
    assign("rotate", F13, { readAt: { column: "f13", map: { rotate: { by: -2n } } } }),
    assign("affine0", U7, { readAt: { column: "short", map: { affine: { scale: -7n, offset: 1000003n } } } }),
    assign("gather", F13, { readAt: { column: "f13", map: { gather: { column: "u65" } } } }),
    assign("gatherShort", U7, { readAt: { column: "short", map: { gather: { column: "i7" } } } }),
    assign("gatherEmpty", U7, { readAt: { column: "empty", map: { gather: { column: "i7" } } } }),
    assign("gatherBy1", I12, { readAt: { column: "i12", map: { gather: { column: "single" } } } }),
    assign("broadcast", U7, read("short")),
    assign("one", F13, read("single")),
    assign("none", U7, read("empty")),
  ];
  const types = { bo: BOOL, bo2: BOOL, i7: I7, u7: U7, i12: I12, u65: U65, i130: I130, f32: F32, f64: F64, f13: F13, u1: U1, short: U7, single: F13, empty: U7 };
  const values = Object.fromEntries(Object.entries(types).map(([c, t], k) => [c, valuesOf(t, c === "short" ? 37 : c === "single" ? 1 : c === "empty" ? 0 : n, k)]));
  values.u65 = values.u65.map((v, k) => (k % 3 === 0 ? v % 5n : v));
  add("narrow words, conversions, lanes, tables, index maps", ruleOf(Object.entries(types), body.map((s) => ({ assign: { ...s.assign, length: { of: "bo" } } }))), values);
}
// Reductions and scans: every Op2 as a combiner on integers, booleans and floats, over 300 elements (more than one
// workgroup), one, and none.
for (const [t, ops] of [
  [I12, OP2],
  [U65, ["add", "mul", "min", "max", "xor", "cmp", "mulOverflows"]],
  [BOOL, ["and", "or", "xor", "add", "lt"]],
  [F32, ["add", "mul", "min", "max", "sub", "rem"]],
  [F64, ["add", "mul", "min", "max"]],
  [F13, ["add", "mul", "max", "copySign", "cmp"]],
]) {
  const body = ops.flatMap((op) => [reduce(`r_${op}`, op, t, read("a")), scan(`s_${op}`, op, t, read("a"))]);
  for (const n of [300, 1, 0]) add(`reduce and scan ${key(t)} n=${n}`, ruleOf([["a", t]], body), { a: valuesOf(t, n, 1) });
}
// An expression feeding a scan, and a reduction feeding a later statement.
{
  const body = [scan("s", "add", F64, bin("mul", F64, read("a"), read("b"))), reduce("r", "add", F64, read("s")), assign("t", F64, bin("div", F64, read("a"), { readAt: { column: "r", map: { rotate: { by: 0n } } } }))];
  add("scan of products, its sum, a division by it", ruleOf([["a", F64], ["b", F64]], body), { a: valuesOf(F64, 129, 2), b: valuesOf(F64, 129, 7) });
}
// The shared corpus's rules (lanes/corpus.mjs) at one length, held to the oracle.
{
  const { CORPUS } = await import("./corpus.mjs");
  const { operandsFor } = await import("./identity.mjs");
  for (const c of CORPUS) cases.push({ label: `corpus: ${c.name}, n=17`, rule: c.rule, operands: operandsFor(c.rule, 17, c.special), takes: [1, 3, 16, null], expect: null });
}

// An expression nested 200,000 deep: a column plus one, added once a level. Its values are computed here in plain
// BigInt arithmetic, and the run is held to the oracle as well; the takes split it into strips.
{
  const DEPTH = 200000;
  let expression = read("a");
  for (let k = 0; k < DEPTH; k++) expression = bin("add", U32, expression, { constant: { type: U32, value: 1n } });
  const a = [0n, 1n, allOnes(32n), allOnes(32n) - N(DEPTH), ...valuesOf(U32, 3, 5)];
  add(`${DEPTH} nested adds`, ruleOf([["a", U32]], [assign("b", U32, expression)]), { a }, { takes: [3, null], expect: { b: a.map((x) => wrapBits(32n, x + N(DEPTH))) } });
}

// A table past WGSL's cap on a switch's case selectors (1023, its default among them): candidates enough for three
// switches, constants with a read and a sum among them, selected on and around each switch's edges and past the end.
{
  const COUNT = 2500;
  const SUM_AT = 2044;
  const READ_AT = 1022;
  const constantAt = (k) => N(k) * 7n + 3n;
  const candidates = Array.from({ length: COUNT }, (_, k) => ({ constant: { type: U32, value: constantAt(k) } }));
  candidates[READ_AT] = read("a");
  candidates[SUM_AT] = bin("add", U32, read("a"), read("s"));
  const s = [0n, 1n, 1021n, N(READ_AT), 1023n, 2043n, N(SUM_AT), 2045n, N(COUNT - 1), N(COUNT), allOnes(32n)];
  const a = valuesOf(U32, s.length, 6);
  const want = s.map((k, i) => (k === N(READ_AT) ? a[i] : k === N(SUM_AT) ? wrapBits(32n, a[i] + k) : k < N(COUNT) ? constantAt(Number(k)) : 0n));
  add(`a table of ${COUNT} candidates`, ruleOf([["a", U32], ["s", U32]], [assign("t", U32, { table: { selector: read("s"), candidates } })]), { a, s }, { takes: [1, 3, null], expect: { t: want } });
}

// Arithmetic on integers wider than WGSL's array constructor takes (2047 elements), held in scratch storage: a sum
// with a constant of that width, a difference, a product, an exclusive or and an order, computed here in BigInt.
{
  const WIDE = int(2048 * 32 + 1, false);
  const bits = N(elementBits(WIDE));
  const constant = allOnes(bits) / 3n;
  const a = [...valuesOf(WIDE, 3, 8), allOnes(bits), 0n];
  const b = [...valuesOf(WIDE, 3, 9), 1n, allOnes(bits)];
  const k = { constant: { type: WIDE, value: constant } };
  const body = [
    assign("sum", WIDE, bin("add", WIDE, read("a"), k)),
    assign("diff", WIDE, bin("sub", WIDE, read("a"), read("b"))),
    assign("prod", WIDE, bin("mul", WIDE, read("a"), read("b"))),
    assign("xor", WIDE, bin("xor", WIDE, read("a"), read("b"))),
    assign("lt", BOOL, bin("lt", WIDE, read("a"), read("b"))),
  ];
  const expect = {
    sum: a.map((x) => wrapBits(bits, x + constant)),
    diff: a.map((x, j) => wrapBits(bits, x + pow2(bits) - b[j])),
    prod: a.map((x, j) => wrapBits(bits, x * b[j])),
    xor: a.map((x, j) => x ^ b[j]),
    lt: a.map((x, j) => truth(x < b[j])),
  };
  add(`arithmetic on ${key(WIDE)}, past the array constructor's elements`, ruleOf([["a", WIDE], ["b", WIDE]], body), { a, b }, { takes: [2, null], expect });
}

// Hand-checked corner values.
{
  const f32b = (x) => (view.setFloat32(0, x), N(view.getUint32(0)));
  const body = [
    assign("min", F32, bin("min", F32, read("x"), read("y")), "x"),
    assign("max", F32, bin("max", F32, read("x"), read("y")), "x"),
    assign("add", F32, bin("add", F32, read("x"), read("y")), "x"),
    assign("mul", F32, bin("mul", F32, read("x"), read("y")), "x"),
    assign("div", F32, bin("div", F32, read("x"), read("y")), "x"),
    assign("rem", F32, bin("rem", F32, read("x"), read("y")), "x"),
    assign("cmp", F32, bin("cmp", F32, read("x"), read("y")), "x"),
    assign("copySign", F32, bin("copySign", F32, read("y"), read("x")), "x"),
    assign("sqrt", F32, un("sqrt", F32, read("x")), "x"),
    assign("neg", F32, un("neg", F32, read("x")), "x"),
    assign("nearest", F32, un("nearest", F32, read("x")), "x"),
    assign("floor", F32, un("floor", F32, read("x")), "x"),
    assign("ceil", F32, un("ceil", F32, read("x")), "x"),
    assign("toI32", I32, un("convert", F32, read("x"), I32), "x"),
    assign("toU7", U7, un("convert", F32, read("x"), U7), "x"),
    assign("toBool", BOOL, un("convert", F32, read("x"), BOOL), "x"),
    assign("idiv", I7, bin("div", I7, read("p"), read("q")), "p"),
    assign("irem", I7, bin("rem", I7, read("p"), read("q")), "p"),
    assign("icmp", I7, bin("cmp", I7, read("p"), read("q")), "p"),
    assign("addOv", BOOL, bin("addOverflows", I7, read("p"), read("q")), "p"),
    assign("mulOv", BOOL, bin("mulOverflows", I7, read("p"), read("q")), "p"),
    assign("ipow", I7, bin("pow", I7, read("p"), read("q")), "p"),
    assign("absU", I7, un("abs", U7, read("p")), "p"),
    assign("absI", I7, un("abs", I7, read("p")), "p"),
    assign("swap", U12, un("swapBytes", U12, read("g")), "g"),
    assign("rev", U12, un("reverseBits", U12, read("g")), "g"),
    assign("dsum", F64, bin("add", F64, read("d"), read("e")), "d"),
    assign("dsqrt", F64, un("sqrt", F64, read("d")), "d"),
    assign("dfma", F64, ter("fma", F64, read("d"), read("e"), read("c")), "d"),
  ];
  const NEG0 = 0x80000000n, NANB = 0x7fc00000n, ONE = 0x3f800000n, INFB = 0x7f800000n, MINSUB = 1n, MAXSUB = 0x007fffffn, MINNORM = 0x00800000n, HALFB = 0x3f000000n, ALL = 0xffffffffn;
  // Rows: x, y and what each output must be.
  const rows = [
    // -0 and +0: min -0, max +0, sum +0, product -0, cmp(-0, +0) is -1, both are false as booleans.
    { x: NEG0, y: 0n, min: NEG0, max: 0n, add: 0n, mul: NEG0, cmp: ALL, toBool: 0n, ceil: NEG0, nearest: NEG0 },
    { x: 0n, y: NEG0, min: NEG0, max: 0n, add: 0n, mul: NEG0, cmp: 1n, toBool: 0n },
    { x: NEG0, y: NEG0, add: NEG0, cmp: 0n },
    // NaN wins in min and max, and comes out canonical, even from a negative NaN with a payload; neg and copySign keep it.
    { x: 0xffc00001n, y: ONE, min: NANB, max: NANB, add: NANB, mul: NANB, rem: NANB, neg: 0x7fc00001n, copySign: ONE | NEG0, cmp: ALL, toBool: 1n, nearest: NANB },
    { x: NANB, y: ONE, cmp: 1n, toI32: 0n, toU7: 0n },
    { x: INFB, y: INFB | NEG0, add: NANB, mul: INFB | NEG0, div: NANB, rem: NANB, toI32: 0x7fffffffn, toU7: 127n, floor: INFB },
    { x: 0n, y: 0n, div: NANB, rem: NANB, sqrt: 0n, toI32: 0n },
    { x: ONE | NEG0, y: 0n, div: INFB | NEG0, sqrt: NANB, neg: ONE, toU7: 0n, toI32: ALL },
    // Subnormals: the least one halved ties to even (0), three halves of it round up to 2, the largest plus the least is the least normal.
    { x: MINSUB, y: HALFB, mul: 0n, sqrt: f32b(Math.sqrt(2 ** -149)), floor: 0n, ceil: ONE },
    { x: 3n, y: HALFB, mul: 2n },
    { x: MAXSUB, y: MINSUB, add: MINNORM, div: f32b(2 ** 23 - 1), rem: 0n },
    { x: ONE, y: f32b(3), div: 0x3eaaaaabn, add: f32b(4), rem: ONE, cmp: ALL },
    // rem truncates and keeps the dividend's sign; nearest ties to even.
    { x: f32b(5.5), y: f32b(2), rem: f32b(1.5), nearest: f32b(6), floor: f32b(5), ceil: f32b(6) },
    { x: f32b(-5.5), y: f32b(2), rem: f32b(-1.5), nearest: f32b(-6), floor: f32b(-6), ceil: f32b(-5) },
    { x: f32b(2.5), y: ONE, nearest: f32b(2), rem: f32b(0.5) },
    { x: f32b(-0.5), y: ONE, nearest: NEG0, floor: ONE | NEG0, ceil: NEG0, toI32: 0n },
    // Saturating conversions: 3e9 and -3e9 to i32, 300.7 to u7, -2.9 to i32.
    { x: f32b(3e9), y: ONE, toI32: 0x7fffffffn, toU7: 127n },
    { x: f32b(-3e9), y: ONE, toI32: 0x80000000n, toU7: 0n },
    { x: f32b(300.7), y: ONE, toU7: 127n, toI32: 300n },
    { x: f32b(-2.9), y: ONE, toI32: 0xfffffffen, toU7: 0n },
  ];
  // i7: x div 0 is all ones, x rem 0 is x, MIN div -1 is MIN, MIN rem -1 is 0, truncation toward zero; cmp is -1/0/1;
  // the overflow flags; abs reads two's complement only when signed.
  const w7 = (v) => v & allOnes(7n);
  const ints = [
    { p: 5n, q: 0n, ipow: 1n, idiv: 0x7fn, irem: 5n, icmp: 1n, addOv: 0n, mulOv: 0n, absU: 5n, absI: 5n },
    { p: 0x40n, q: 0x7fn, idiv: 0x40n, irem: 0n, icmp: 0x7fn, addOv: 1n, mulOv: 1n, absU: 0x40n, absI: 0x40n },
    { p: w7(-7n), q: 2n, idiv: w7(-3n), irem: w7(-1n), icmp: 0x7fn, absU: w7(-7n), absI: 7n },
    { p: 7n, q: w7(-2n), idiv: w7(-3n), irem: 1n, icmp: 1n, mulOv: 0n },
    { p: 63n, q: 1n, addOv: 1n, icmp: 1n, ipow: 63n },
    { p: 8n, q: 8n, mulOv: 1n, icmp: 0n, addOv: 0n, ipow: 0n },
    { p: 3n, q: 5n, ipow: w7(243n) },
  ];
  const twelve = [{ g: 0xabcn, swap: 0xbc0an, rev: 0x3d5n }, { g: 1n, swap: 0x100n, rev: 0x800n }];
  const d = (x) => f64.toBits(x);
  const doubles = [
    { d: d(0.1), e: d(0.2), c: 0n, dsum: 0x3fd3333333333334n },
    { d: d(2), e: d(-2), c: 0n, dsum: 0n, dsqrt: 0x3ff6a09e667f3bcdn },
    { d: 1n, e: 1n, c: 0n, dsum: 2n, dsqrt: 0x1e60000000000000n },
    // fma(0.1, 10, -1) is 2^-54 under one rounding (0 under two).
    { d: d(0.1), e: d(10), c: d(-1), dfma: 0x3c90000000000000n },
  ];
  const col = (rs, k) => rs.map((r) => r[k]);
  const values = { x: col(rows, "x"), y: col(rows, "y"), p: col(ints, "p"), q: col(ints, "q"), g: col(twelve, "g"), d: col(doubles, "d"), e: col(doubles, "e"), c: col(doubles, "c") };
  const expect = {};
  for (const [rs, outs] of [
    [rows, ["min", "max", "add", "mul", "div", "rem", "cmp", "copySign", "sqrt", "neg", "nearest", "floor", "ceil", "toI32", "toU7", "toBool"]],
    [ints, ["ipow", "idiv", "irem", "icmp", "addOv", "mulOv", "absU", "absI"]],
    [twelve, ["swap", "rev"]],
    [doubles, ["dsum", "dsqrt", "dfma"]],
  ])
    for (const o of outs) expect[o] = rs.map((r) => r[o]);
  add("hand-checked corners", ruleOf([["x", F32], ["y", F32], ["p", I7], ["q", I7], ["g", U12], ["d", F64], ["e", F64], ["c", F64]], body), values, { expect });
}

// The op sweep again with every value held in scratch storage (wgsl.mjs Module), as only values past the WGSL
// spec's limits otherwise are: the same printer's other way, held to the same oracle.
for (const c of cases.filter((c) => c.label.startsWith("every op on ") || c.label.startsWith("reduce and scan") || ["wide-exponent conversions", "narrow words, conversions, lanes, tables, index maps", "hand-checked corners"].includes(c.label)))
  cases.push({ ...c, label: `${c.label}, in scratch`, takes: [3, null], storage: "all" });

// ---- Run. ----
const started = Date.now();
{
  const checked = checkTranscription(f32, valuesOf(F32, 400, 0), valuesOf(F32, 400, 9)) + checkTranscription(f64, valuesOf(F64, 400, 0), valuesOf(F64, 400, 9));
  console.log(`oracle: ${checked} binary32 and binary64 results of the transcribed model agree with the platform's IEEE arithmetic`);
}
const gpu = await openWebGpu({ guard: oracle });
if (!gpu) {
  console.log("webgpu: no adapter on this host; nothing ran");
  process.exit(1);
}
console.log(`webgpu: ${gpu.vectorBytes} bytes a dispatch; ${gpu.source}`);
let failures = 0;
try {
  for (const c of cases) {
    const t0 = Date.now();
    let first = null;
    let runs = 0;
    try {
      for (const take of c.takes) {
        const out = await gpu.run(c.rule, c.operands, { ...(take ? { take: (n) => Math.min(n, take) } : {}), storage: c.storage });
        for (const v of out.verdicts) assert.equal(v.verdict, "agree", `${v.column} at take ${take ?? "default"}: ${v.verdict}`);
        if (first === null) first = out;
        else for (const column of c.rule.outputs) assert.deepEqual(out.get(column), first.get(column), `${column} differs between takes`);
        runs++;
      }
      if (c.expect) {
        const types = checkRule(c.rule);
        for (const [column, want] of Object.entries(c.expect)) {
          const got = columnValues(types.get(column), first.get(column));
          want.forEach((w, k) => w !== undefined && assert.equal(got[k], w & allOnes(N(elementBytes(types.get(column)) * BITS_PER_BYTE)), `${column}[${k}] is 0x${got[k].toString(16)}, not 0x${w.toString(16)}`));
        }
      }
      console.log(`ok   ${c.label}: ${c.rule.outputs.length} columns, takes ${c.takes.map((t) => t ?? "device").join(" ")} agree with the oracle and each other (${Date.now() - t0} ms)`);
    } catch (error) {
      failures++;
      console.log(`FAIL ${c.label} (after ${runs} takes): ${error.message}`);
    }
  }
  // The guard: a CPU that answers wrongly makes the run throw; one that cannot run gives not-run.
  {
    const rule = ruleOf([["a", U7]], [assign("b", U7, un("neg", U7, read("a")))]);
    const operands = operandsOf(rule, { a: [1n, 2n, 3n] });
    const liar = { name: "liar", run: () => new Map([["b", new Uint8Array([0x7f, 0x7e, 0x7c])]]) };
    const absent = { name: "absent", run: () => { throw new Error("no such rule here"); } };
    try {
      await guard(gpu, liar).run(rule, operands);
      failures++;
      console.log("FAIL guard: a differing CPU did not stop the run");
    } catch (error) {
      if (error.message.includes("differ")) console.log(`ok   guard refuses a differing run: ${error.message}`);
      else (failures++, console.log(`FAIL guard: ${error.message}`));
    }
    const out = await guard(gpu, absent).run(rule, operands);
    if (out.verdicts.every((v) => v.verdict === "not-run") && columnValues(U7, out.get("b")).join() === "127,126,125") console.log("ok   guard gives not-run when the CPU cannot run");
    else (failures++, console.log(`FAIL guard not-run: ${JSON.stringify(out.verdicts)}`));
  }
  // Refusals: a statement the backend does not lower.
  for (const [label, rule, want] of [
    ["loop refused", { inputs: [{ column: "a", type: U7 }], outputs: ["a"], body: [{ loop: {} }] }, "loop statement is refused"],
  ]) {
    try {
      await gpu.run(rule, new Map([["a", new Uint8Array(elementBits(rule.inputs[0].type) / 8 > 1 ? Math.ceil(elementBits(rule.inputs[0].type) / 8) : 1)]]));
      failures++;
      console.log(`FAIL ${label}: it ran`);
    } catch (error) {
      if (error.message.includes(want)) console.log(`ok   ${label}: ${error.message}`);
      else (failures++, console.log(`FAIL ${label}: ${error.message}`));
    }
  }
} finally {
  await gpu.close();
}
console.log(`${failures === 0 ? "all passed" : `${failures} failed`} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exit(failures === 0 ? 0 : 1);
