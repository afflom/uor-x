// Differential test of prelude/lib/math.js against node's own Math (V8):
// every result must be bit-identical (Object.is: -0 and NaN included).
//   node prelude/tests/math.test.mjs [count] [seed]   (count: random inputs per kind, default 100000)
// Also checks that __math_pow agrees with node's `**`, and reports whether
// node's `**` on integral exponents is correctly rounded (computed exactly
// with BigInt); that part is informational and does not fail the run.
import vm from "node:vm";
import { loadRestricted, frontEndUnsupported } from "./restricted.mjs";

const N = Number(process.argv[2]) || 100000;
const g = loadRestricted(["math"]);
const M = vm.runInContext("Math", g); // the library's Math (in the restricted context)
const R = Math; // node's own Math, the reference

// ------------------------------------------------------------ helpers --
const SEED = Number(process.argv[3]) || 0x12345678;
let seed = 0x9e3779b97f4a7c15n ^ BigInt(SEED);
function rand64() {
  // xorshift64*
  seed ^= seed >> 12n; seed ^= (seed << 25n) & 0xffffffffffffffffn; seed ^= seed >> 27n;
  return (seed * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
}
let s32 = SEED | 0 || 1;
function rand32() {
  s32 ^= s32 << 13; s32 ^= s32 >>> 17; s32 ^= s32 << 5;
  return s32 >>> 0;
}
const f64 = new Float64Array(1), u32 = new Uint32Array(f64.buffer);
function fromBits(hi, lo) { u32[1] = hi; u32[0] = lo; return f64[0]; }
function bitsOf(x) { f64[0] = x; return u32[1].toString(16).padStart(8, "0") + u32[0].toString(16).padStart(8, "0"); }
const randBits = () => fromBits(rand32(), rand32());
const unif = (a, b) => a + (b - a) * (rand32() / 4294967296 + rand32() / 18446744073709551616);
const randInt = (a, b) => a + Math.floor((rand32() / 4294967296) * (b - a + 1));
// a double whose exponent is uniform in [elo, ehi], random mantissa and sign
function randExp(elo, ehi) {
  const e = randInt(elo, ehi);
  const hi = ((e + 1023) << 20) | (rand32() & 0xfffff) | (rand32() & 1 ? 0x80000000 : 0);
  return fromBits(hi >>> 0, rand32());
}
function nudge(x, k) {
  // x moved by k ulps (k small integer), through the bit pattern
  f64[0] = x;
  const b = new BigUint64Array(f64.buffer);
  b[0] = b[0] + BigInt(k);
  return f64[0];
}

const SPECIAL = [0, -0, NaN, Infinity, -Infinity, 1, -1, 2, -2, 0.5, -0.5, 1.5, -1.5, 3, 10, -10, 0.1, -0.1,
  Number.MIN_VALUE, -Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE, 2.2250738585072014e-308,
  2.225073858507201e-308, -2.2250738585072014e-308, Number.EPSILON, 1 + Number.EPSILON, 1 - Number.EPSILON / 2,
  Math.PI, -Math.PI, Math.PI / 2, -Math.PI / 2, Math.PI / 4, Math.PI / 3, 3 * Math.PI / 4, 2 * Math.PI,
  Math.E, Math.LN2, Math.LN10, 709.782712893384, 709.7827128933841, -745.1332191019411, -745.1332191019412,
  710.4758600739439, 710.475860073944, -708.3964185322641, 22, 21.999999999999996, 22.000000000000004,
  1e-300, 1e300, 1e-20, 1e20, 2 ** 28, 2 ** -28, 2 ** -27, 2 ** -29, 2 ** -54, 2 ** -55, 2 ** 19 * Math.PI / 2,
  2 ** 20 * Math.PI, 1e22, 1e100, 2 ** 1023, 2 ** 52, 2 ** 53, 2 ** 31, 2 ** 32, -(2 ** 31), 4294967295,
  4294967296, 0.49999999999999994, -0.49999999999999994, 0.5000000000000001, 2.5, -2.5, 3.5, -3.5,
  4503599627370495.5, -4503599627370495.5, 4503599627370497, 0.9999999999999999, 1.0000000000000002,
  0.7071067811865476, 1.4142135623730951, 0.975, 0.4375, 0.6875, 1.1875, 2.4375, 2 ** 66, 2 ** 64, 1e-310, 5e-324,
  3.4028234663852886e38, 3.4028235677973366e38, 3.4028235677973362e38, 1.1754943508222875e-38, 1.401298464324817e-45,
  7.006492321624085e-46, 7.006492321624087e-46, 0.3, 0.29, 0.2929, -0.2929, -0.29289321881345254, 0.41421356237309503];
for (const v of SPECIAL.slice()) if (Number.isFinite(v) && v !== 0) { SPECIAL.push(nudge(v, 1), nudge(v, -1)); }

const unaryNames = ["acos", "acosh", "asin", "asinh", "atan", "atanh", "cbrt", "cos", "cosh", "exp", "expm1",
  "log", "log1p", "log2", "log10", "sin", "sinh", "tan", "tanh", "round", "sign", "fround", "clz32"];

// inputs per function kind: a list of [label, generator] pairs, each run N times
const halfPi = Math.PI / 2;
const COMMON = [
  ["bits", randBits],
  ["exp[-60,60]", () => randExp(-60, 60)],
  ["[-10,10]", () => unif(-10, 10)],
  ["[-1e3,1e3]", () => unif(-1000, 1000)],
];
const domain = {
  trig: [
    ["near k*pi/2", () => { const k = randInt(-2000, 2000); return nudge(k * halfPi, randInt(-40, 40)); }],
    ["near k*pi/2 large k", () => { const k = randInt(-(2 ** 20), 2 ** 20); return nudge(k * halfPi, randInt(-3, 3)); }],
    ["large exp[19,1023]", () => randExp(19, 1023)],
    ["[-pi/4*1.1,..]", () => unif(-0.87, 0.87)],
    ["tiny exp[-1074,-20]", () => randExp(-1074, -20)],
  ],
  inv: [["[-1,1]", () => unif(-1, 1)], ["near +-1", () => nudge(rand32() & 1 ? 1 : -1, randInt(-100000, 100000))],
    ["near +-0.5", () => nudge(rand32() & 1 ? 0.5 : -0.5, randInt(-1000, 1000))], ["tiny", () => randExp(-1074, -20)]],
  log: [["near 1", () => nudge(1, randInt(-1e6, 1e6))], ["near 1 wide", () => 1 + unif(-0.3, 0.3)],
    ["[0,1e3]", () => unif(0, 1000)], ["exp[-1074,1023]", () => Math.abs(randExp(-1074, 1023))],
    ["subnormal", () => fromBits(rand32() & 0xfffff, rand32())], ["near powers of 2", () => nudge(2 ** randInt(-1074, 1023), randInt(-50, 50))],
    ["near powers of 10", () => nudge(10 ** randInt(-300, 300), randInt(-5, 5))]],
  log1p: [["[-1,1]", () => unif(-1, 1)], ["tiny", () => randExp(-80, -1)], ["near -1", () => nudge(-1, -randInt(1, 1e6))],
    ["[0,1e3]", () => unif(0, 1000)], ["exp[-60,1023]", () => randExp(-60, 1023)]],
  exp: [["[-745,710]", () => unif(-746, 710)], ["[-1,1]", () => unif(-1, 1)], ["tiny", () => randExp(-80, -1)],
    ["near k*ln2", () => nudge(randInt(-1080, 1030) * Math.LN2, randInt(-20, 20))], ["[-40,40]", () => unif(-40, 40)]],
  hyp: [["[-30,30]", () => unif(-30, 30)], ["[-715,715]", () => unif(-715, 715)], ["tiny", () => randExp(-80, 0)],
    ["near 22", () => nudge(22, randInt(-1e6, 1e6))]],
  acosh: [["[1,3]", () => unif(1, 3)], ["near 1", () => nudge(1, randInt(0, 1e7))], ["exp[0,1023]", () => Math.abs(randExp(0, 1023))]],
  atanh: [["[-1,1]", () => unif(-1, 1)], ["near +-1", () => nudge(rand32() & 1 ? 1 : -1, -randInt(0, 1e6))],
    ["tiny", () => randExp(-80, -1)]],
  round: [["halves", () => randInt(-1e6, 1e6) + 0.5], ["near halves", () => nudge(randInt(-1e6, 1e6) + 0.5, randInt(-3, 3))],
    ["exp[-3,60]", () => randExp(-3, 60)]],
  fround: [
    ["float neighbourhood", () => {
      // a random float, then a double near it, near a midpoint, or exactly on it
      const f = Math.fround(randExp(-160, 128));
      const r = rand32() % 4;
      if (r === 0) return f;
      if (!Number.isFinite(f) || f === 0) return f;
      const up = nudge(f, f > 0 ? 2 ** 29 : 2 ** 29); // one float ulp in double ulps (normal floats)
      const mid = (f + up) / 2;
      return r === 1 ? mid : nudge(mid, randInt(-5, 5));
    }],
    ["subnormal floats", () => {
      const f = (rand32() & 0x7fffff) * 1.401298464324817e-45 * (rand32() & 1 ? 1 : -1);
      const r = rand32() % 3;
      return r === 0 ? f : r === 1 ? f + 7.006492321624085e-46 : nudge(f + 7.006492321624085e-46, randInt(-5, 5));
    }],
    ["exp[-160,130]", () => randExp(-160, 130)],
  ],
  int: [["int32", () => rand32() | 0], ["uint32", () => rand32()], ["[-2^40,2^40]", () => unif(-(2 ** 40), 2 ** 40)],
    ["exp[0,90]", () => randExp(0, 90)]],
};
const kindOf = {
  sin: "trig", cos: "trig", tan: "trig", asin: "inv", acos: "inv", atan: "inv", log: "log", log2: "log", log10: "log",
  log1p: "log1p", exp: "exp", expm1: "exp", sinh: "hyp", cosh: "hyp", tanh: "hyp", asinh: "hyp", acosh: "acosh",
  atanh: "atanh", cbrt: "log", round: "round", sign: "round", fround: "fround", clz32: "int",
};

let totalMismatch = 0, totalChecks = 0;
const report = [];
function check(name, got, want, args) {
  totalChecks++;
  if (!Object.is(got, want)) {
    totalMismatch++;
    const r = report.find((x) => x.name === name) || (report.push({ name, n: 0, ex: [] }), report[report.length - 1]);
    r.n++;
    if (r.ex.length < 5) r.ex.push(args.map((a) => `${a} (${bitsOf(a)})`).join(", ") + ` -> got ${got} (${bitsOf(got)}) want ${want} (${bitsOf(want)})`);
  }
}

const perFn = {};
for (const name of unaryNames) {
  const mine = M[name], ref = R[name];
  let count = 0;
  for (const x of SPECIAL) { check(name, mine(x), ref(x), [x]); count++; }
  for (const [, gen] of COMMON.concat(domain[kindOf[name]])) {
    for (let i = 0; i < N; i++) {
      const x = gen();
      check(name, mine(x), ref(x), [x]);
      count++;
    }
  }
  perFn[name] = count;
}

// ------------------------------------------------------- binary functions --
function binaryGens(name) {
  const gens = [
    ["bits,bits", () => [randBits(), randBits()]],
    ["exp,exp", () => [randExp(-60, 60), randExp(-60, 60)]],
    ["[-10,10]^2", () => [unif(-10, 10), unif(-10, 10)]],
    ["[-1e3,1e3]^2", () => [unif(-1000, 1000), unif(-1000, 1000)]],
  ];
  if (name === "pow") {
    gens.push(
      ["[0,10],[-50,50]", () => [unif(0, 10), unif(-50, 50)]],
      ["near 1, huge y", () => [nudge(1, randInt(-1e6, 1e6)), randExp(20, 70)]],
      ["neg x, int y", () => [-unif(0, 100), randInt(-300, 300)]],
      ["x, small int y", () => [randExp(-30, 30), randInt(-40, 40)]],
      ["x, half-int y", () => [unif(-20, 20), randInt(-80, 80) / 2]],
      ["x, y over/underflow edge", () => { const x = unif(0.5, 4); return [x, (randInt(-1080, 1030) / Math.log2(x)) * (1 + unif(-1e-6, 1e-6))]; }],
      ["subnormal x", () => [fromBits(rand32() & 0xfffff, rand32()), unif(-2, 2)]],
      ["special x", () => [SPECIAL[randInt(0, SPECIAL.length - 1)], randBits()]],
      ["special y", () => [randBits(), SPECIAL[randInt(0, SPECIAL.length - 1)]]],
      ["special both", () => [SPECIAL[randInt(0, SPECIAL.length - 1)], SPECIAL[randInt(0, SPECIAL.length - 1)]]],
    );
  } else if (name === "atan2") {
    gens.push(
      ["y tiny/x", () => [randExp(-1074, 1023), randExp(-1074, 1023)]],
      ["special pairs", () => [SPECIAL[randInt(0, SPECIAL.length - 1)], SPECIAL[randInt(0, SPECIAL.length - 1)]]],
      ["[-1,1]^2", () => [unif(-1, 1), unif(-1, 1)]],
    );
  } else if (name === "imul") {
    gens.push(["int32^2", () => [rand32() | 0, rand32() | 0]], ["uint32^2", () => [rand32(), rand32()]],
      ["exp[0,90]^2", () => [randExp(0, 90), randExp(0, 90)]]);
  } else if (name === "hypot") {
    gens.push(
      ["exp wide", () => [randExp(-1074, 1023), randExp(-1074, 1023)]],
      ["close magnitudes", () => { const a = randExp(-500, 500); return [a, a * unif(0.5, 2)]; }],
      ["ints", () => [randInt(-1e4, 1e4), randInt(-1e4, 1e4)]],
      ["near max", () => [randExp(1020, 1023), randExp(1020, 1023)]],
      ["special pairs", () => [SPECIAL[randInt(0, SPECIAL.length - 1)], SPECIAL[randInt(0, SPECIAL.length - 1)]]],
    );
  }
  return gens;
}
for (const name of ["atan2", "pow", "imul", "hypot"]) {
  const mine = M[name], ref = R[name];
  let count = 0;
  for (const a of SPECIAL) for (const b of SPECIAL) { check(name, mine(a, b), ref(a, b), [a, b]); count++; }
  for (const [, gen] of binaryGens(name)) {
    for (let i = 0; i < N; i++) {
      const [a, b] = gen();
      check(name, mine(a, b), ref(a, b), [a, b]);
      count++;
    }
  }
  perFn[name] = count;
}

// hypot with 0, 1, 3, 4 and 5 arguments
{
  const mine = M.hypot, ref = R.hypot;
  let count = 0;
  check("hypot()", mine(), ref(), []);
  const pick = () => {
    const r = rand32() % 8;
    return r === 0 ? SPECIAL[randInt(0, SPECIAL.length - 1)] : r < 3 ? randBits() : r < 5 ? randExp(-600, 600) : unif(-100, 100);
  };
  for (let n = 1; n <= 5; n++) {
    if (n === 2) continue;
    for (let i = 0; i < N; i++) {
      const args = [];
      for (let k = 0; k < n; k++) args.push(pick());
      check("hypot/" + n, mine(...args), ref(...args), args);
      count++;
    }
  }
  perFn["hypot (1,3,4,5 args)"] = count;
}

// __math_pow against node's ** (the operator)
{
  const mine = g.__math_pow;
  const ref = (a, b) => a ** b;
  let count = 0;
  for (const a of SPECIAL) for (const b of SPECIAL) { check("__math_pow", mine(a, b), ref(a, b), [a, b]); count++; }
  for (const [, gen] of binaryGens("pow")) {
    for (let i = 0; i < N; i++) {
      const [a, b] = gen();
      check("__math_pow", mine(a, b), ref(a, b), [a, b]);
      count++;
    }
  }
  perFn["__math_pow vs **"] = count;
}

// ---------------------------------------------- properties and coercion --
function expect(what, cond) {
  totalChecks++;
  if (!cond) { totalMismatch++; report.push({ name: what, n: 1, ex: [] }); }
}
for (const k of ["E", "LN10", "LN2", "LOG10E", "LOG2E", "PI", "SQRT1_2", "SQRT2"]) {
  const d = Object.getOwnPropertyDescriptor(M, k);
  expect("constant " + k, d && Object.is(d.value, R[k]) && !d.writable && !d.enumerable && !d.configurable);
}
for (const k of unaryNames.concat(["atan2", "pow", "imul", "hypot", "random"])) {
  const d = Object.getOwnPropertyDescriptor(M, k);
  expect("descriptor " + k, d && d.writable && !d.enumerable && d.configurable);
  expect("length " + k, M[k].length === R[k].length);
  expect("name " + k, M[k].name === R[k].name);
}
{
  const log = [];
  const v = (tag, x) => ({ valueOf() { log.push(tag); return x; } });
  M.atan2(v("y", 1), v("x", 2));
  M.pow(v("a", 2), v("b", 3));
  M.imul(v("p", 2), v("q", 3));
  M.hypot(v("h1", 3), v("h2", NaN), v("h3", Infinity));
  expect("coercion order", log.join() === "y,x,a,b,p,q,h1,h2,h3");
  expect("sin(valueOf)", Object.is(M.sin(v("s", 1)), R.sin(1)));
  expect("sin('2')", Object.is(M.sin("2"), R.sin("2")) && Object.is(M.sin(), R.sin()) && Object.is(M.cos(null), R.cos(null)));
  let threw = false;
  try { M.random(); } catch (e) { threw = e.message.includes("host call Math.random"); }
  expect("random is a host call", threw);
}
const unsupported = await frontEndUnsupported("math");
expect("front end supports math.js (" + JSON.stringify(unsupported) + ")", unsupported.length === 0);

// --------------------- informational: is V8's ** on integral exponents correctly rounded? --
function bitLength(n) { return n === 0n ? 0 : n.toString(2).length; }
// the double nearest num/den * 2^sh (num, den > 0 BigInt), ties to even
function ratToDouble(num, den, sh) {
  let e = bitLength(num) - bitLength(den) + sh - 54; // quantum exponent guess
  for (;;) {
    if (e < -1074) e = -1074;
    // q = floor(num * 2^(sh - e) / den)
    let n2 = num, d2 = den;
    if (sh - e >= 0) n2 <<= BigInt(sh - e); else d2 <<= BigInt(e - sh);
    const q = n2 / d2;
    if (q >= 1n << 53n) { e++; continue; }
    if (q < 1n << 52n && e > -1074) { e--; continue; }
    const rem2 = (n2 - q * d2) * 2n;
    let r = q;
    if (rem2 > d2 || (rem2 === d2 && (q & 1n))) r++;
    // Number(r) * 2^e: exact, or Infinity when it overflows (r < 2^53, so
    // r * 2^e >= 2^1024 means the rounded value overflows); below 2^0 in two
    // exact power-of-two steps so that 2^e itself never underflows
    if (e >= 0) return Number(r) * 2 ** e;
    return (Number(r) * 2 ** (e + 200)) * 2 ** -200;
  }
}
function decompose(x) {
  // x > 0 finite: x = m * 2^e, m integer
  f64[0] = x;
  const b = new BigUint64Array(f64.buffer)[0];
  const ex = Number((b >> 52n) & 0x7ffn), fr = b & 0xfffffffffffffn;
  return ex === 0 ? [fr, -1074] : [fr | (1n << 52n), ex - 1075];
}
function exactPow(x, n) {
  // correctly rounded x^n for finite x != 0 and integer n != 0
  const neg = x < 0 && n % 2 !== 0;
  const [m, e] = decompose(Math.abs(x));
  const k = BigInt(Math.abs(n));
  const r = n > 0 ? ratToDouble(m ** k, 1n, e * n) : ratToDouble(1n, m ** k, e * n);
  return neg ? -r : r;
}
// self-check of the exact reference: IEEE division is correctly rounded
for (let i = 0; i < 20000; i++) {
  const a = randInt(1, 2 ** 53 - 1), b = randInt(1, 2 ** 53 - 1);
  expect("ratToDouble self-check " + a + "/" + b, Object.is(ratToDouble(BigInt(a), BigInt(b), 0), a / b));
}
expect("ratToDouble subnormal", ratToDouble(3n, 1n, -1074) === 1.5e-323 && ratToDouble(1n, 3n, -1073) === 5e-324 &&
  ratToDouble(1n, 1n, -1075) === 0 && ratToDouble(3n, 1n, -1076) === 5e-324 && ratToDouble(1n, 1n, 1024) === Infinity);
function ulpDiff(a, b) {
  f64[0] = a; const x = new BigInt64Array(f64.buffer)[0];
  f64[0] = b; const y = new BigInt64Array(f64.buffer)[0];
  return Number(x > y ? x - y : y - x);
}
const powStats = { tests: 0, nodeDiffers: 0, maxUlp: 0, examples: [], mineDiffersFromNode: 0 };
function powCase(x, n) {
  if (!Number.isFinite(x) || x === 0 || n === 0) return;
  const want = exactPow(x, n), got = x ** n, mineV = g.__math_pow(x, n);
  powStats.tests++;
  if (!Object.is(mineV, got)) powStats.mineDiffersFromNode++;
  if (!Object.is(got, want)) {
    powStats.nodeDiffers++;
    powStats.maxUlp = Math.max(powStats.maxUlp, ulpDiff(got, want));
    if (powStats.examples.length < 12) powStats.examples.push(`${x} ** ${n}: node ${got}, correctly rounded ${want}`);
  }
}
[[1.1, 10], [3, 40], [0.1, 3], [10, -5], [10, 22], [10, 23], [10, -22], [2, -1074], [2, 1023], [5, -324], [7, 19],
 [1.0000001, 100000], [3, 34], [3, 35], [10, 308], [10, -308], [1.5, -1000]].forEach(([x, n]) => powCase(x, n));
for (let i = 0; i < Math.max(N / 2, 20000); i++) {
  const r = rand32() % 5;
  if (r === 0) powCase(unif(-10, 10), randInt(-12, 12));
  else if (r === 1) powCase(randInt(-1000, 1000), randInt(1, 6));
  else if (r === 2) powCase(unif(0.5, 2), randInt(-200, 200));
  else if (r === 3) powCase(randExp(-30, 30), randInt(-20, 20));
  else powCase(randInt(1, 99) / 10, randInt(-30, 30));
}

// -------------------------------------------------------------- summary --
for (const [k, v] of Object.entries(perFn)) console.log(`${k.padEnd(22)} ${v} inputs`);
for (const r of report) {
  console.log(`MISMATCH ${r.name}: ${r.n}`);
  for (const e of r.ex) console.log("   " + e);
}
console.log(`\nV8 ** on integral exponents: ${powStats.tests} cases, ${powStats.nodeDiffers} differ from the correctly rounded value (max ${powStats.maxUlp} ulp); __math_pow differs from node on ${powStats.mineDiffersFromNode}`);
for (const e of powStats.examples) console.log("   " + e);
console.log(`\nmath: ${totalChecks} checks, ${totalMismatch} mismatches`);
process.exit(totalMismatch === 0 ? 0 : 1);
