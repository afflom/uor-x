// Terms, and the rule language's word ops on whole numbers, as block-program expressions.
//
// A term is an IR expression (rule.mjs) with its type, and its value when the host already knows it; the helpers fold
// what is known, so a program never carries a select whose condition is known before it runs. Every column the
// executor makes is an unsigned integer as wide as the widest value it can hold.
//
// The word ops (`unaryWord`, `binaryWord`, `fmaWord`) are Ops::unaryWord, Ops::wordBinary and Ops::wordFma
// (lanes/src/Ops.lex.tex) exactly. A register holds a natural number, not a type, so an op can read a word wider than
// its type; the model then computes on the whole number (core/src/Bits.lex.tex and Float.lex.tex: a saturating
// subtraction, a comparison of the whole numbers, an operand given back as it is), where a backend's op on the type
// would see only the type's bits. When every operand fits the type the backend's op is the model's; when one may not,
// the op is written here from the model's own definitions with unsigned operations wide enough to hold every word.
import { BITS_PER_BYTE, elementBits, OP1, OP2, TRUTHS } from "./rule.mjs";

export const unsigned = (bits) => ({ integer: { bits, signed: false } });
export const BOOLEAN_TYPE = Object.freeze({ boolean: {} });
export const bitLength = (v) => {
  let bits = 0;
  for (let x = BigInt(v); x > 0n; x >>= 1n) bits += 1;
  return bits;
};
/** The bits a column needs to hold every value up to `v` (at least one). */
export const widthFor = (v) => Math.max(1, bitLength(v));
export const widthOf = (term) => elementBits(term.type);
const pow2 = (bits) => 1n << BigInt(bits);
const ones = (bits) => pow2(bits) - 1n;

export const num = (v) => {
  const value = BigInt(v);
  const type = unsigned(widthFor(value));
  return { type, expr: { constant: { type, value } }, value };
};
export const ZERO = num(0);
export const ONE = num(1);
export const isConstant = (t) => t.value !== undefined;
export const isZero = (t) => isConstant(t) && t.value === 0n;
const sameTerm = (a, b) => (isConstant(a) && isConstant(b) ? a.value === b.value : Boolean(a.column) && a.column === b.column && Boolean(a.direct) && Boolean(b.direct));
const widest = (...terms) => Math.max(...terms.map(widthOf));
const truth = (holds) => (holds ? ONE : ZERO);

// Comparisons of unsigned words, as wide as the wider operand. Each gives a flag: 0 or 1.
const compare = (op, decide) => (a, b) => {
  if (isConstant(a) && isConstant(b)) return truth(decide(a.value, b.value));
  const type = unsigned(widest(a, b));
  return { type: unsigned(1), expr: { binary: { op, type, left: a.expr, right: b.expr } } };
};
export const eq = compare("eq", (x, y) => x === y);
export const ne = compare("ne", (x, y) => x !== y);
export const lt = compare("lt", (x, y) => x < y);
export const le = compare("le", (x, y) => x <= y);

// Flags.
export const and = (...flags) =>
  flags.reduce((a, b) => {
    if (isConstant(a)) return a.value === 0n ? ZERO : b;
    if (isConstant(b)) return b.value === 0n ? ZERO : a;
    return { type: unsigned(1), expr: { binary: { op: "and", type: unsigned(1), left: a.expr, right: b.expr } } };
  }, ONE);
export const or = (...flags) =>
  flags.reduce((a, b) => {
    if (isConstant(a)) return a.value === 0n ? b : ONE;
    if (isConstant(b)) return b.value === 0n ? a : ONE;
    return { type: unsigned(1), expr: { binary: { op: "or", type: unsigned(1), left: a.expr, right: b.expr } } };
  }, ZERO);
export const not = (flag) => eq(flag, ZERO);

/** `a` where `condition` is not zero, else `b`. */
export const select = (condition, a, b) => {
  if (isConstant(condition)) return condition.value !== 0n ? a : b;
  if (sameTerm(a, b)) return a;
  const type = unsigned(widest(a, b));
  return { type, expr: { ternary: { op: "select", type, a: condition.expr, b: a.expr, c: b.expr } } };
};
/** The first value whose condition holds, else `otherwise`: [[condition, value], ...]. */
export const choose = (cases, otherwise) => cases.reduceRight((rest, [condition, value]) => select(condition, value, rest), otherwise);

// Unsigned arithmetic. `add` and `times` are wide enough never to wrap; the others name the width they wrap at.
const arithmetic = (op, bits, a, b, fold) => {
  if (isConstant(a) && isConstant(b)) return num(fold(a.value, b.value) & ones(bits));
  const type = unsigned(bits);
  return { type, expr: { binary: { op, type, left: a.expr, right: b.expr } } };
};
export const add = (a, b) => {
  if (isZero(b)) return a;
  if (isZero(a)) return b;
  return arithmetic("add", widest(a, b) + 1, a, b, (x, y) => x + y);
};
export const times = (a, b) => arithmetic("mul", widthOf(a) + widthOf(b), a, b, (x, y) => x * y);
/** a - b, which the caller knows is not negative. */
export const minus = (a, b) => (isZero(b) ? a : arithmetic("sub", widest(a, b), a, b, (x, y) => x - y));
/** The model's saturating subtraction (`prim subtract`): a - b, or 0 when b > a. */
export const saturating = (a, b) => select(le(b, a), minus(a, b), ZERO);
/** The quotient and remainder of `prim quotient` and `prim remainder`: by 0 they give 0. */
export const quotient = (a, b) => (isConstant(b) && b.value !== 0n ? arithmetic("div", widest(a, b), a, b, (x, y) => x / y) : select(eq(b, ZERO), ZERO, arithmetic("div", widest(a, b), a, b, (x, y) => (y ? x / y : 0n))));
export const remainder = (a, b) => (isConstant(b) && b.value !== 0n ? arithmetic("rem", widest(a, b), a, b, (x, y) => x % y) : select(eq(b, ZERO), ZERO, arithmetic("rem", widest(a, b), a, b, (x, y) => (y ? x % y : x))));
export const shiftRight = (a, by) => {
  if (by === 0) return a;
  if (isConstant(a)) return num(a.value >> BigInt(by));
  return arithmetic("shr", widthOf(a), a, num(by), (x, y) => x >> y);
};
/** a >> k for a term k known to be below a's width. */
const shiftRightBy = (a, k) => (isZero(k) ? a : arithmetic("shr", Math.max(widthOf(a), widthOf(k)), a, k, (x, y) => x >> y));
/** wrap(a * 2^k) at `bits`, k known to be below `bits`. */
const shiftLeftAt = (bits, a, k) => arithmetic("shl", bits, wrap(a, bits), k, (x, y) => x << y);
export const bitOr = (a, b) => arithmetic("or", widest(a, b), a, b, (x, y) => x | y);
/** The low `bits` bits (Bits::wrapBits). */
export function wrap(x, bits) {
  if (widthOf(x) <= bits) return x;
  if (bits === 0) return ZERO;
  if (isConstant(x)) return num(x.value & ones(bits));
  return { type: unsigned(bits), expr: { unary: { op: "convert", type: x.type, arg: x.expr, target: unsigned(bits) } } };
}

/** The element index of a program over `length` elements. */
export const laneIndex = (length) => {
  const type = unsigned(widthFor(Math.max(length - 1, 0)));
  return { type, expr: { lane: { type } } };
};

// ---------------------------------------------------------------------------------------------------------------------
// The backend's own ops, on operands that fit their type.

/** An Op2 on `ty` as the IR runs it. */
export function op2(op, ty, a, b) {
  if (!OP2.includes(op)) throw new Error(`no Op2 ${op}`);
  const result = TRUTHS.includes(op) ? BOOLEAN_TYPE : ty;
  return { type: unsigned(elementBits(result)), expr: { binary: { op, type: ty, left: a.expr, right: b.expr } } };
}
/** An Op1 on `ty`; `target` for convert and bitcast. */
export function op1(op, ty, a, target) {
  if (!OP1.includes(op)) throw new Error(`no Op1 ${op}`);
  const result = target ?? ty;
  return { type: unsigned(elementBits(result)), expr: { unary: target ? { op, type: ty, arg: a.expr, target } : { op, type: ty, arg: a.expr } } };
}
function fmaOp(ty, a, b, c) {
  return { type: unsigned(elementBits(ty)), expr: { ternary: { op: "fma", type: ty, a: a.expr, b: b.expr, c: c.expr } } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Integers (and booleans, and a float's bits read as an unsigned integer), on whole numbers.

const integerOf = (ty) => (ty.integer ? ty.integer : ty.boolean ? { bits: elementBits(ty), signed: false } : { bits: elementBits(ty), signed: false });
const fitsIn = (bits, ...terms) => terms.every((t) => widthOf(t) <= bits);

/** Bits::signedOf for a signed type: { negative, magnitude } of a word read as `bits` bits, whatever its size. */
export function signedView(bits, x) {
  const negative = le(num(pow2(bits - 1)), x);
  // A word at or past 2^bits is negative with magnitude 0 (the saturating 2^bits - x).
  const magnitude = select(negative, saturating(num(pow2(bits)), x), x);
  return { negative, magnitude: wrap(magnitude, bits) };
}
/** Bits::reprOf: the `bits`-bit pattern of a signed number. */
function representation(bits, negative, magnitude) {
  const low = wrap(magnitude, bits);
  return select(negative, op1("neg", unsigned(bits), low), low);
}
/** Bits::reprLess on whole numbers. */
function representedLess(bits, signed, a, b) {
  if (!signed) return lt(a, b);
  const sign = num(pow2(bits - 1));
  const aNegative = le(sign, a);
  const bPositive = lt(b, sign);
  return or(and(not(aNegative), bPositive, lt(a, b)), and(aNegative, or(bPositive, lt(a, b))));
}
/** Bits::fitsIn for a signed result. */
const fitsSigned = (bits, { negative, magnitude }) => select(negative, le(magnitude, num(pow2(bits - 1))), lt(magnitude, num(pow2(bits - 1))));
/** Bits::signedAdd. */
function signedSum(a, b) {
  const same = eq(a.negative, b.negative);
  const bSmaller = le(b.magnitude, a.magnitude);
  return {
    negative: select(same, a.negative, select(bSmaller, a.negative, b.negative)),
    magnitude: select(same, add(a.magnitude, b.magnitude), select(bSmaller, minus(a.magnitude, b.magnitude), minus(b.magnitude, a.magnitude))),
  };
}
/** The shift or rotate amount, Ops::amountOf: the whole word modulo the bits. */
// The amount is below `bits`, so it fits the type the backend's shift reads it as.
const amountOf = (bits, b) => (widthOf(b) <= bitLength(bits) - 1 || (isConstant(b) && b.value < BigInt(bits)) ? b : wrap(remainder(b, num(bits)), bits));

function integerUnary(op, ty, x) {
  const { bits, signed } = integerOf(ty);
  if (op === "swapBytes") {
    // Ops::reverseBytes over bytesFor(bits) bytes: the low bytes of the word, reversed, as many bits as they hold.
    const width = Math.ceil(bits / BITS_PER_BYTE) * BITS_PER_BYTE;
    return op1("swapBytes", unsigned(width), wrap(x, width));
  }
  if (fitsIn(bits, x)) return op1(op, ty, x);
  const inRange = lt(x, num(pow2(bits)));
  const on = (t) => op1(op, t, wrap(x, bits));
  switch (op) {
    case "not":
      // allOnes - x, saturating.
      return select(le(x, num(ones(bits))), on(ty), ZERO);
    case "neg":
    case "leadingZeros":
      return select(inRange, on(ty), ZERO);
    case "abs":
      return signed ? select(inRange, on(ty), ZERO) : x;
    case "popcount":
    case "trailingZeros":
    case "reverseBits":
    case "succ":
    case "pred":
      return on(ty);
    case "sqrt":
    case "ceil":
    case "floor":
    case "trunc":
    case "nearest":
      return x;
  }
  throw new Error(`no integer Op1 ${op}`);
}

function integerBinary(op, ty, a, b) {
  const { bits, signed } = integerOf(ty);
  const reduced = amountOf(bits, b);
  if (fitsIn(bits, a, b)) return op2(op, ty, a, b);
  const low = (t) => wrap(t, bits);
  const allOnes = num(ones(bits));
  switch (op) {
    case "add":
    case "sub":
    case "mul":
    case "and":
    case "or":
    case "xor":
    case "pow":
      return op2(op, ty, low(a), low(b));
    case "shl":
      return op2(op, ty, low(a), reduced);
    case "shr":
      if (fitsIn(bits, a)) return op2(op, ty, a, reduced);
      return signed ? select(lt(a, num(pow2(bits))), op2(op, ty, low(a), reduced), ZERO) : shiftRightBy(a, reduced);
    case "rotl":
    case "rotr": {
      if (fitsIn(bits, a)) return op2(op, ty, a, reduced);
      // Ops::rotateLeft by k: wrap(a * 2^k) + a / 2^(bits - k), the whole word in the second part.
      const k = op === "rotl" ? reduced : minus(num(bits), reduced);
      const top = op === "rotl" ? shiftLeftAt(bits, a, reduced) : select(eq(reduced, ZERO), ZERO, shiftLeftAt(bits, a, k));
      return add(top, shiftRightBy(a, minus(num(bits), k)));
    }
    case "div": {
      if (!signed) return select(eq(b, ZERO), allOnes, quotient(a, b));
      const [x, y] = [signedView(bits, a), signedView(bits, b)];
      return select(eq(b, ZERO), allOnes, representation(bits, ne(x.negative, y.negative), quotient(x.magnitude, y.magnitude)));
    }
    case "rem": {
      if (!signed) return select(eq(b, ZERO), a, remainder(a, b));
      const [x, y] = [signedView(bits, a), signedView(bits, b)];
      return select(eq(b, ZERO), a, representation(bits, x.negative, remainder(x.magnitude, y.magnitude)));
    }
    case "min":
      return select(representedLess(bits, signed, b, a), b, a);
    case "max":
      return select(representedLess(bits, signed, a, b), b, a);
    case "copySign":
      return a;
    case "eq":
      return eq(a, b);
    case "ne":
      return ne(a, b);
    case "lt":
      return representedLess(bits, signed, a, b);
    case "gt":
      return representedLess(bits, signed, b, a);
    case "le":
      return signed ? not(representedLess(bits, true, b, a)) : le(a, b);
    case "ge":
      return signed ? not(representedLess(bits, true, a, b)) : le(b, a);
    case "cmp":
      return select(eq(a, b), ZERO, select(representedLess(bits, signed, a, b), allOnes, ONE));
    case "addOverflows":
      return signed ? not(fitsSigned(bits, signedSum(signedView(bits, a), signedView(bits, b)))) : le(num(pow2(bits)), add(a, b));
    case "subOverflows": {
      if (!signed) return lt(a, b);
      const y = signedView(bits, b);
      return not(fitsSigned(bits, signedSum(signedView(bits, a), { negative: not(y.negative), magnitude: y.magnitude })));
    }
    case "mulOverflows": {
      if (!signed) return le(num(pow2(bits)), times(a, b));
      const [x, y] = [signedView(bits, a), signedView(bits, b)];
      return not(fitsSigned(bits, { negative: ne(x.negative, y.negative), magnitude: times(x.magnitude, y.magnitude) }));
    }
  }
  throw new Error(`no integer Op2 ${op}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Floats. Core.Float reads a word x of a format with e exponent and m fraction bits through floatNegative (2^(e+m) <=
// x) and floatMag (x mod 2^(e+m)), so a word past the format reads as the negative number with x's low bits: its
// `normal` form below. Every op then is the backend's op on normal forms, except where Float gives an operand back as
// it is; there the whole word is chosen.

const formatOf = (ty) => ({ e: ty.float.exponent, m: ty.float.fraction, bits: elementBits(ty) });
function normal(ty, x) {
  const { e, m, bits } = formatOf(ty);
  if (widthOf(x) <= bits) return x;
  // Both choices are below 2^bits, so the form is `bits` wide.
  return wrap(select(lt(x, num(pow2(bits))), x, bitOr(num(pow2(e + m)), wrap(x, e + m))), bits);
}
// Facts of a normal form.
function floatFacts(ty, x) {
  const { e, m } = formatOf(ty);
  const magnitude = wrap(x, e + m);
  const field = shiftRight(magnitude, m);
  const infinity = num(ones(e) << BigInt(m));
  return {
    negative: le(num(pow2(e + m)), x),
    zero: eq(magnitude, ZERO),
    nan: lt(infinity, magnitude),
    infinite: eq(magnitude, infinity),
    // Float::floatExp: the biased exponent, 1 for a subnormal.
    exponent: select(eq(field, ZERO), ONE, field),
  };
}
/** Float::floatNeg on the whole word: flip the sign by subtracting or adding 2^(e+m). */
function floatNegate(ty, x) {
  const { e, m } = formatOf(ty);
  const sign = num(pow2(e + m));
  return select(le(sign, x), minus(x, sign), add(x, sign));
}

function floatUnary(op, ty, x) {
  const { e, m, bits } = formatOf(ty);
  if (["not", "popcount", "leadingZeros", "trailingZeros", "swapBytes", "reverseBits", "succ", "pred"].includes(op)) return integerUnary(op, unsigned(bits), x);
  if (fitsIn(bits, x)) return op1(op, ty, x);
  const n = normal(ty, x);
  const f = floatFacts(ty, n);
  switch (op) {
    case "neg":
      return floatNegate(ty, x);
    case "abs":
      return wrap(x, e + m);
    case "sqrt":
      // Float::floatSqrt gives a zero back as it is.
      return select(and(not(f.nan), f.zero), x, op1(op, ty, n));
    case "ceil":
    case "floor":
    case "trunc":
    case "nearest": {
      // Float::floatIntegral gives an infinity, or a number already integral (exponent at least bias + m), as it is.
      const bias = ones(e - 1);
      return select(or(f.infinite, and(not(f.nan), le(num(bias + BigInt(m)), f.exponent))), x, op1(op, ty, n));
    }
  }
  throw new Error(`no float Op1 ${op}`);
}

/** Float::floatAdd's choice of an operand given back: { a, b } flags (neither when it computes). */
function addGivesBack(fa, fb) {
  const ordered = and(not(fa.nan), not(fb.nan));
  const finite = and(not(fa.infinite), not(fb.infinite));
  return {
    a: and(ordered, or(and(fa.infinite, not(and(fb.infinite, ne(fa.negative, fb.negative)))), and(finite, not(fa.zero), fb.zero))),
    b: and(ordered, or(and(not(fa.infinite), fb.infinite), and(finite, fa.zero, not(fb.zero)))),
  };
}
function floatBinary(op, ty, a, b) {
  const { m, bits } = formatOf(ty);
  if (["and", "or", "xor", "shl", "shr", "rotl", "rotr", "pow"].includes(op)) return integerBinary(op, unsigned(bits), a, b);
  if (["addOverflows", "subOverflows", "mulOverflows"].includes(op)) return ZERO;
  if (fitsIn(bits, a, b)) return op2(op, ty, a, b);
  const [na, nb] = [normal(ty, a), normal(ty, b)];
  const [fa, fb] = [floatFacts(ty, na), floatFacts(ty, nb)];
  switch (op) {
    case "add": {
      const back = addGivesBack(fa, fb);
      return select(back.a, a, select(back.b, b, op2(op, ty, na, nb)));
    }
    case "sub": {
      // Float::floatSub adds the negation of the whole word b (a NaN b gives the canonical NaN either way).
      const negated = floatNegate(ty, b);
      const nn = normal(ty, negated);
      const back = addGivesBack(fa, floatFacts(ty, nn));
      return select(back.a, a, select(back.b, negated, op2("add", ty, na, nn)));
    }
    case "mul":
    case "div":
    case "copySign":
    case "eq":
    case "ne":
    case "lt":
    case "le":
    case "gt":
    case "ge":
      return op2(op, ty, na, nb);
    case "rem": {
      // Float::floatRem gives a back when b is infinite, a is zero, or b's exponent passes a's by the precision.
      const precision = num(m + 1);
      const far = and(lt(fa.exponent, fb.exponent), le(precision, saturating(fb.exponent, fa.exponent)));
      const back = and(not(fa.nan), not(fb.nan), not(fa.infinite), not(fb.zero), or(fb.infinite, fa.zero, far));
      return select(back, a, op2(op, ty, na, nb));
    }
    case "min":
    case "max": {
      // Float::floatMinimum and floatMaximum give one operand back; the backend's choice names which.
      const chosen = op2(op, ty, na, nb);
      return select(or(fa.nan, fb.nan), chosen, select(eq(chosen, na), a, b));
    }
    case "cmp": {
      // Ops::ordering: the whole words equal give 0; normal forms equal with distinct words are below when negative.
      const allOnes = num(ones(bits));
      return select(eq(a, b), ZERO, select(eq(na, nb), select(fa.negative, allOnes, ONE), op2(op, ty, na, nb)));
    }
  }
  throw new Error(`no float Op2 ${op}`);
}

function floatFma(ty, a, b, c) {
  const { bits } = formatOf(ty);
  if (fitsIn(bits, a, b, c)) return fmaOp(ty, a, b, c);
  const [na, nb, nc] = [a, b, c].map((x) => normal(ty, x));
  const [fa, fb, fc] = [na, nb, nc].map((x) => floatFacts(ty, x));
  // Float::floatFma gives c back when the product is finite and c is infinite, or the product is zero and c is not.
  const productZero = or(fa.zero, fb.zero);
  const productInfinite = or(fa.infinite, fb.infinite);
  const back = and(not(fa.nan), not(fb.nan), not(fc.nan), not(productInfinite), or(fc.infinite, and(productZero, not(fc.zero))));
  return select(back, c, fmaOp(ty, na, nb, nc));
}

// ---------------------------------------------------------------------------------------------------------------------
// The ops (null where the model has no word: Option.none, the fault notAWord).

/** Ops::unaryWord for an op other than convert and bitcast, on a word of any size. */
export function unaryWord(op, ty, x) {
  if (!ty) return null;
  return ty.float ? floatUnary(op, ty, x) : integerUnary(op, ty, x);
}
/** Ops::wordBinary on words of any size. */
export function binaryWord(op, ty, a, b) {
  if (!ty) return null;
  return ty.float ? floatBinary(op, ty, a, b) : integerBinary(op, ty, a, b);
}
/** Ops::wordFma on words of any size. */
export function fmaWord(ty, a, b, c) {
  if (!ty) return null;
  if (ty.float) return floatFma(ty, a, b, c);
  const bits = elementBits(ty);
  return fitsIn(bits, a, b, c) ? fmaOp(ty, a, b, c) : fmaOp(ty, wrap(a, bits), wrap(b, bits), wrap(c, bits));
}
/** Ops::convertWord from `ty` to `target` (IR types; null for an address, which has no word). */
export function convertWord(ty, target, x) {
  if (!ty || !target) return null;
  if (ty.boolean) {
    // A boolean converts as the whole number it is.
    if (target.float) return op1("convert", unsigned(widthOf(x)), x, target);
    return x;
  }
  if (ty.integer) {
    const { bits, signed } = ty.integer;
    if (target.boolean) return ne(x, ZERO);
    if (fitsIn(bits, x)) return op1("convert", ty, x, target);
    if (target.integer) {
      const view = signed ? signedView(bits, x) : { negative: ZERO, magnitude: x };
      return representation(target.integer.bits, view.negative, view.magnitude);
    }
    // Float::floatOfInt makes a word past 2^(bits-1) negative, of magnitude 2^bits - x (0 past 2^bits); floatOfNat
    // rounds the whole number.
    if (!signed) return op1("convert", unsigned(widthOf(x)), x, target);
    const negativeZero = num(pow2(elementBits(target) - 1));
    return select(lt(x, num(pow2(bits))), op1("convert", ty, wrap(x, bits), target), negativeZero);
  }
  // From a float: every Float conversion reads the word through its sign and magnitude.
  return op1("convert", ty, normal(ty, x), target);
}
/** Ops::unaryWord's bitcast: the bits of the word that fit the target; the source type is not read. */
export const bitcastWord = (target, x) => (target ? wrap(x, elementBits(target)) : null);
/** Bits::signedOf: a word as a signed number of a `bits`-bit type; an unsigned type reads the whole word. */
export const signedOf = (bits, signed, x) => (signed ? signedView(bits, x) : { negative: ZERO, magnitude: x });
