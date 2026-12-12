// The native backend held to byte identity at every width (docs/completeness.md W7), plus hand-checked corner values.
//
//   node lanes/native-test.mjs        (from app/host; builds the crate first; exits non-zero on any failure)
//
// Every case runs at strip widths 1, 2, 3, 4, 7, 16, 64, 1000, at an irregular cycle of widths, and at the host's own
// width; every output column must be byte-identical to the width-1 run. The cases cover every op family: integers at
// odd bit counts (1, 7, 12, 24, 65, 130) and machine ones, binary32, binary64 and narrow and wide soft formats, booleans,
// reductions and scans (floats included, where the tree's shape shows), readAt, table, select, lane, conversions and
// bitcasts.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { columnBytes, columnValues, checkRule } from "./rule.mjs";
import { openNative } from "./native.mjs";

const native = await openNative();
if (!native) throw new Error("the native backend could not be built here (no cargo?)");
after(() => native.close());

const WIDTHS = [1, 2, 3, 4, 7, 16, 64, 1000];
const CYCLE = [3, 1, 4, 1, 5, 9, 2, 6];
const LENGTHS = [1, 37, 300];

// Rule builders. Every op names the type it reads its operands as.
const int = (bits, signed = false) => ({ integer: { bits, signed } });
const float = (exponent, fraction) => ({ float: { exponent, fraction } });
const BOOLEAN = { boolean: {} };
const read = (column) => ({ read: { column } });
const bin = (op, type, left, right) => ({ binary: { op, type, left, right } });
const un = (op, type, arg, target) => ({ unary: target ? { op, type, arg, target } : { op, type, arg } });
const ter = (op, type, a, b, c) => ({ ternary: { op, type, a, b, c } });
const constant = (type, value) => ({ constant: { type, value: BigInt(value) } });
const assign = (column, type, of, expression) => ({ assign: { column, type, length: { of }, expression } });
const reduce = (column, op, type, of, expression) => ({ reduce: { column, op, type, length: { of }, expression } });
const scan = (column, op, type, of, expression) => ({ scan: { column, op, type, length: { of }, expression } });
const columnsOf = (body) => body.map((s) => Object.values(s)[0].column);

// A deterministic stream of 64-bit values (SplitMix64), so every run reads the same operands.
function random(seed) {
  let state = BigInt(seed);
  const MASK64 = (1n << 64n) - 1n;
  return () => {
    state = (state + 0x9e3779b97f4a7c15n) & MASK64;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return z ^ (z >> 31n);
  };
}
const bitsOf = (next, bits) => {
  let v = 0n;
  for (let have = 0; have < bits; have += 64) v = (v << 64n) | next();
  return v & ((1n << BigInt(bits)) - 1n);
};

// Integer operands: corner values first, then random bits, with small values mixed in so division and shifts see
// them.
function intValues(type, n, seed) {
  const { bits } = type.integer;
  const b = BigInt(bits);
  const all = (1n << b) - 1n;
  const corners = [0n, 1n, all, 1n << (b - 1n), (1n << (b - 1n)) - 1n, 2n & all, 3n & all];
  const next = random(seed);
  return Array.from({ length: n }, (_, i) => (i < corners.length ? corners[i] : next() % 3n === 0n ? next() % 9n & all : bitsOf(next, bits)));
}

// Float operands. `moderate` values have exponents near the bias (so sums stay finite and rounding shows the tree);
// otherwise corner values come first (a non-canonical NaN, both zeros, the least subnormal, infinities, one, the
// largest finite), then arbitrary bits.
function floatValues(type, n, seed, moderate) {
  const e = BigInt(type.float.exponent);
  const f = BigInt(type.float.fraction);
  const expAll = (1n << e) - 1n;
  const sign = 1n << (e + f);
  const bias = (1n << (e - 1n)) - 1n;
  const next = random(seed);
  const spread = e < 4n ? 1n : 4n;
  const nice = () => ((next() & 1n) * sign) | ((bias - spread + (next() % (2n * spread + 1n))) << f) | bitsOf(next, Number(f));
  if (moderate) return Array.from({ length: n }, nice);
  const corners = [(expAll << f) | 1n, 0n, sign, 1n, expAll << f, sign | (expAll << f), bias << f, ((expAll - 1n) << f) | ((1n << f) - 1n), sign | 1n, 1n << f];
  return Array.from({ length: n }, (_, i) => (i < corners.length ? corners[i] : next() % 2n === 0n ? nice() : bitsOf(next, Number(1n + e + f))));
}

// Run `rule` at every width; every output must match the width-1 run byte for byte. Gives the width-1 outputs.
async function everyWidth(rule, operands, label) {
  checkRule(rule);
  const one = (r) => Math.min(1, r);
  const takes = [...WIDTHS.map((w) => [`width ${w}`, (r) => Math.min(w, r)]), ["cycle", CYCLE], ["host", undefined]];
  const reference = await native.run(rule, operands, { take: one });
  const runs = await Promise.all(takes.map(([name, take]) => native.run(rule, operands, take === undefined ? {} : { take }).then((out) => [name, out])));
  for (const [name, out] of runs) {
    for (const column of rule.outputs) {
      const a = reference.get(column);
      const b = out.get(column);
      assert.ok(Buffer.from(a).equals(Buffer.from(b)), `${label}: ${column} differs at ${name}`);
    }
  }
  return reference;
}

const OP2 = ["add", "sub", "mul", "div", "rem", "min", "max", "and", "or", "xor", "shl", "shr", "rotl", "rotr", "copySign", "cmp", "pow"];
const TRUTHS = ["eq", "ne", "lt", "le", "gt", "ge", "addOverflows", "subOverflows", "mulOverflows"];
const INT_OP1 = ["not", "neg", "abs", "popcount", "leadingZeros", "trailingZeros", "swapBytes", "reverseBits", "succ", "pred", "sqrt", "nearest"];
const FLOAT_OP1 = ["neg", "abs", "sqrt", "ceil", "floor", "trunc", "nearest", "not", "popcount", "leadingZeros", "trailingZeros", "reverseBits", "succ", "pred"];
const REDUCERS = ["add", "mul", "and", "or", "xor", "min", "max", "sub", "lt", "cmp"];

function intRule(t) {
  const body = [
    ...OP2.map((op) => assign(op, t, "a", bin(op, t, read("a"), read("b")))),
    ...TRUTHS.map((op) => assign(op, BOOLEAN, "a", bin(op, t, read("a"), read("b")))),
    ...INT_OP1.map((op) => assign(op, t, "a", un(op, t, read("a")))),
    assign("fma", t, "a", ter("fma", t, read("a"), read("b"), read("lane"))),
    assign("lane", t, "a", bin("add", t, { lane: { type: t } }, read("a"))),
    assign("select", t, "a", ter("select", t, bin("lt", t, read("a"), read("b")), read("a"), read("lane"))),
    ...REDUCERS.map((op) => reduce(`reduce_${op}`, op, t, "a", read("a"))),
    ...["add", "max", "xor"].map((op) => scan(`scan_${op}`, op, t, "a", read("b"))),
  ];
  // fma reads lane, which is defined after it in the list above: put lane first.
  const ordered = [body.find((s) => s.assign?.column === "lane"), ...body.filter((s) => s.assign?.column !== "lane")];
  return { inputs: [{ column: "a", type: t }, { column: "b", type: t }], outputs: columnsOf(ordered), body: ordered };
}

for (const bits of [1, 7, 8, 12, 16, 24, 32, 64, 65, 130]) {
  for (const signed of [false, true]) {
    const t = int(bits, signed);
    test(`integers ${signed ? "i" : "u"}${bits} agree at every width`, async () => {
      for (const n of LENGTHS) {
        const operands = new Map([
          ["a", columnBytes(t, intValues(t, n, bits * 2 + 1))],
          ["b", columnBytes(t, intValues(t, n, bits * 2 + 2).reverse())],
        ]);
        await everyWidth(intRule(t), operands, `${signed ? "i" : "u"}${bits} n=${n}`);
      }
    });
  }
}

test("booleans agree at every width", async () => {
  const body = [
    ...["and", "or", "xor", "add", "sub", "mul", "div", "min", "cmp", "pow"].map((op) => assign(op, BOOLEAN, "a", bin(op, BOOLEAN, read("a"), read("b")))),
    ...["eq", "ne", "lt", "addOverflows"].map((op) => assign(op, BOOLEAN, "a", bin(op, BOOLEAN, read("a"), read("b")))),
    ...["not", "succ", "pred"].map((op) => assign(op, BOOLEAN, "a", un(op, BOOLEAN, read("a")))),
    ...["and", "or", "xor"].map((op) => reduce(`reduce_${op}`, op, BOOLEAN, "a", read("a"))),
    scan("scan_xor", "xor", BOOLEAN, "a", read("b")),
    assign("picked", BOOLEAN, "a", ter("select", BOOLEAN, read("a"), read("b"), un("not", BOOLEAN, read("b")))),
    // A boolean read as u8 is 0 or 1.
    assign("widened", int(8), "a", bin("add", int(8), read("a"), read("b"))),
  ];
  const rule = { inputs: [{ column: "a", type: BOOLEAN }, { column: "b", type: BOOLEAN }], outputs: columnsOf(body), body };
  for (const n of LENGTHS) {
    const next = random(n);
    const operands = new Map(["a", "b"].map((c) => [c, columnBytes(BOOLEAN, Array.from({ length: n }, () => next() & 1n))]));
    await everyWidth(rule, operands, `boolean n=${n}`);
  }
});

function floatRule(t) {
  const body = [
    ...OP2.map((op) => assign(op, t, "c", bin(op, t, read("c"), read("d")))),
    ...TRUTHS.map((op) => assign(op, BOOLEAN, "c", bin(op, t, read("c"), read("d")))),
    ...FLOAT_OP1.map((op) => assign(op, t, "c", un(op, t, read("c")))),
    assign("fma", t, "c", ter("fma", t, read("c"), read("d"), read("a"))),
    assign("fmaModerate", t, "a", ter("fma", t, read("a"), read("b"), un("neg", t, bin("mul", t, read("a"), read("b"))))),
    assign("select", t, "c", ter("select", t, bin("lt", t, read("c"), read("d")), read("c"), read("d"))),
    // Reductions and scans over moderate values, where a different tree would round differently.
    ...["add", "mul", "min", "max", "sub"].map((op) => reduce(`reduce_${op}`, op, t, "a", read("a"))),
    reduce("reduce_mixed", "add", t, "a", bin("mul", t, read("a"), read("b"))),
    ...["add", "mul", "max"].map((op) => scan(`scan_${op}`, op, t, "a", read("b"))),
    // Over corner values: NaN and infinities through the tree.
    reduce("reduce_corners", "add", t, "c", read("c")),
    reduce("min_corners", "min", t, "c", read("c")),
  ];
  return { inputs: ["a", "b", "c", "d"].map((column) => ({ column, type: t })), outputs: columnsOf(body), body };
}

for (const [exponent, fraction, name] of [[8, 23, "binary32"], [11, 52, "binary64"], [5, 10, "binary16 (soft)"], [8, 7, "bfloat16 (soft)"], [15, 112, "binary128 (soft)"], [3, 2, "f3.2 (soft)"], [70, 9, "f70.9 (soft, exponent wider than a machine word)"]]) {
  const t = float(exponent, fraction);
  test(`floats ${name} agree at every width`, async () => {
    for (const n of LENGTHS) {
      const operands = new Map([
        ["a", columnBytes(t, floatValues(t, n, exponent * 3 + 1, true))],
        ["b", columnBytes(t, floatValues(t, n, exponent * 3 + 2, true))],
        ["c", columnBytes(t, floatValues(t, n, exponent * 3 + 3, false))],
        ["d", columnBytes(t, floatValues(t, n, exponent * 3 + 4, false).reverse())],
      ]);
      await everyWidth(floatRule(t), operands, `${name} n=${n}`);
    }
  });
}

test("readAt, table, select, lane and narrow operands agree at every width", async () => {
  const x = int(32, true);
  const w = int(65);
  const h = float(5, 10);
  const body = [
    assign("affine", x, "x", { readAt: { column: "x", map: { affine: { scale: -3n, offset: 7n } } } }),
    assign("rotated", x, "x", { readAt: { column: "x", map: { rotate: { by: -5n } } } }),
    assign("far", w, "x", { readAt: { column: "w", map: { rotate: { by: 10n ** 30n } } } }),
    assign("short", h, "x", { readAt: { column: "h", map: { affine: { scale: 2n ** 70n + 1n, offset: -(10n ** 25n) } } } }),
    assign("chosen", x, "x", {
      table: {
        selector: bin("rem", x, read("x"), constant(x, 5)),
        candidates: [read("x"), { lane: { type: x } }, constant(x, -42), { readAt: { column: "x", map: { rotate: { by: 1n } } } }],
      },
    }),
    // Candidates of different widths: the table is as wide as the widest, the narrower zero-extended.
    assign("mixed", w, "x", { table: { selector: un("convert", x, read("x"), int(3)), candidates: [read("far"), constant(int(8), 200), read("short")] } }),
    assign("picked", x, "x", ter("select", x, bin("lt", x, read("x"), constant(x, 0)), un("neg", x, read("x")), { lane: { type: x } })),
    assign("anyCondition", w, "x", ter("select", w, read("x"), read("far"), constant(w, 7))),
    assign("laneF", h, "x", { lane: { type: h } }),
    assign("laneB", BOOLEAN, "x", { lane: { type: BOOLEAN } }),
    // A narrower word read as a wider type: its bits zero-extended.
    assign("narrowRead", w, "x", bin("add", w, read("x"), read("short"))),
    scan("prefix", "add", h, "x", read("short")),
    // gather: the index is the word another column holds at the element index (read modulo its length), modulo the
    // target's length; indices of any width, a target of any storage.
    assign("gathered", x, "x", { readAt: { column: "x", map: { gather: { column: "w" } } } }),
    assign("gatheredWide", w, "x", { readAt: { column: "w", map: { gather: { column: "x" } } } }),
    assign("gatheredFloat", h, "x", { readAt: { column: "h", map: { gather: { column: "idx" } } } }),
    assign("gatheredByWide", int(8), "x", { readAt: { column: "small", map: { gather: { column: "big" } } } }),
    assign("gatheredEmpty", x, "x", { readAt: { column: "none", map: { gather: { column: "x" } } } }),
    assign("gatheredByEmpty", x, "x", { readAt: { column: "x", map: { gather: { column: "none" } } } }),
  ];
  const rule = {
    inputs: [
      { column: "x", type: x }, { column: "w", type: w }, { column: "h", type: h }, { column: "idx", type: int(5) },
      { column: "small", type: int(8) }, { column: "big", type: int(130) }, { column: "none", type: x },
    ],
    outputs: columnsOf(body),
    body,
  };
  for (const n of LENGTHS) {
    const operands = new Map([
      ["x", columnBytes(x, intValues(x, n, 7))],
      ["w", columnBytes(w, intValues(w, n + 3, 8))],
      ["h", columnBytes(h, floatValues(h, 11, 9, true))],
      ["idx", columnBytes(int(5), intValues(int(5), 13, 10))],
      ["small", columnBytes(int(8), intValues(int(8), 19, 11))],
      ["big", columnBytes(int(130), intValues(int(130), 23, 12))],
      ["none", new Uint8Array()],
    ]);
    await everyWidth(rule, operands, `index n=${n}`);
  }
});

test("conversions and bitcasts agree at every width", async () => {
  const types = { i12: int(12, true), u65: int(65), i130: int(130, true), u7: int(7), i64: int(64, true), f32: float(8, 23), f64: float(11, 52), h: float(5, 10), q: float(15, 112), b: BOOLEAN };
  const conversions = [
    ["i12", "u65"], ["i12", "i130"], ["i130", "i12"], ["u65", "u7"], ["u7", "i64"], ["i64", "i12"],
    ["i12", "f32"], ["u65", "f32"], ["i130", "f64"], ["i64", "f64"], ["u7", "h"], ["i130", "h"], ["i64", "q"],
    ["f32", "i12"], ["f64", "i64"], ["f64", "u65"], ["f32", "i130"], ["h", "u7"], ["q", "i64"], ["h", "i130"],
    ["f32", "f64"], ["f64", "f32"], ["f32", "h"], ["f64", "h"], ["h", "f64"], ["q", "f64"], ["f64", "q"], ["h", "q"], ["f32", "f32"],
    ["i12", "b"], ["u65", "b"], ["f64", "b"], ["h", "b"], ["b", "i12"], ["b", "f32"], ["b", "q"], ["b", "u65"],
  ];
  const body = [
    ...conversions.map(([from, to]) => assign(`${from}_${to}`, types[to], "f64", un("convert", types[from], read(from), types[to]))),
    assign("f32_bits", int(32), "f64", un("bitcast", types.f32, read("f32"), int(32))),
    assign("bits_f32", types.f32, "f64", un("bitcast", int(32), un("convert", types.i64, read("i64"), int(32)), types.f32)),
    assign("h_bits", int(16, true), "f64", un("bitcast", types.h, read("h"), int(16, true))),
    assign("q_bits", int(128), "f64", un("bitcast", types.q, read("q"), int(128))),
  ];
  const rule = { inputs: Object.entries(types).map(([column, type]) => ({ column, type })), outputs: columnsOf(body), body };
  for (const n of LENGTHS) {
    const operands = new Map(
      Object.entries(types).map(([column, type], k) => {
        const next = random(30 + k);
        const values = type.integer ? intValues(type, n, 20 + k) : type.float ? floatValues(type, n, 20 + k, k % 2 === 0) : Array.from({ length: n }, () => next() & 1n);
        return [column, columnBytes(type, values)];
      }),
    );
    await everyWidth(rule, operands, `conversions n=${n}`);
  }
});

// Hand-checked values: one rule per case, its operands written out and its expected output.
async function expect(label, inputs, expression, outType, expected) {
  const rule = { inputs: inputs.map(([column, type]) => ({ column, type })), outputs: ["out"], body: [assign("out", outType, inputs[0][0], expression)] };
  const operands = new Map(inputs.map(([column, type, values]) => [column, columnBytes(type, values.map(BigInt))]));
  const out = await everyWidth(rule, operands, label);
  assert.deepEqual(columnValues(outType, out.get("out")), expected.map(BigInt), label);
}

test("hand-checked corner values", async () => {
  const f32 = float(8, 23);
  const f64 = float(11, 52);
  const h = float(5, 10);
  const NAN32 = 0x7fc00000n;
  const NAN16 = 0x7e00n;
  const ONE32 = 0x3f800000n;
  const NEG0 = 0x80000000n;
  const ALL130_ = (1n << 130n) - 1n;
  const [a, b] = [read("a"), read("b")];
  // NaN results are canonical whatever made them: inf - inf, 0/0, sqrt(-1), a NaN operand carrying a payload.
  await expect("f32 NaN canonical", [["a", f32, [0x7f800000n, 0n, 0xbf800000n, 0xffc00001n]], ["b", f32, [0xff800000n, 0n, 0n, ONE32]]], bin("add", f32, a, b), f32, [NAN32, 0n, 0xbf800000n, NAN32]);
  await expect("f32 0/0", [["a", f32, [0n, ONE32]], ["b", f32, [0n, 0n]]], bin("div", f32, a, b), f32, [NAN32, 0x7f800000n]);
  await expect("f32 sqrt(-1), sqrt(-0), sqrt(4)", [["a", f32, [0xbf800000n, NEG0, 0x40800000n]]], un("sqrt", f32, a), f32, [NAN32, NEG0, 0x40000000n]);
  // neg and abs are sign-bit ops: a NaN keeps its payload (Ops.floatUnary does not canonicalize them).
  await expect("f32 neg NaN keeps payload", [["a", f32, [0xffc00001n, ONE32]]], un("neg", f32, a), f32, [0x7fc00001n, 0xbf800000n]);
  // IEEE 754-2019 minimum and maximum: -0 < +0, NaN wins.
  await expect("f32 min zeros", [["a", f32, [0n, NEG0, 0x7fc00001n, ONE32]], ["b", f32, [NEG0, 0n, ONE32, 0x40000000n]]], bin("min", f32, a, b), f32, [NEG0, NEG0, NAN32, ONE32]);
  await expect("f32 max zeros", [["a", f32, [0n, NEG0, ONE32]], ["b", f32, [NEG0, 0n, 0xffc00000n]]], bin("max", f32, a, b), f32, [0n, 0n, NAN32]);
  // Subnormals.
  await expect("f32 subnormal sum", [["a", f32, [1n, 0x007fffffn]], ["b", f32, [1n, 1n]]], bin("add", f32, a, b), f32, [2n, 0x00800000n]);
  await expect("f32 subnormal product", [["a", f32, [1n, 0x00800000n]], ["b", f32, [1n, 0x3f000000n]]], bin("mul", f32, a, b), f32, [0n, 0x00400000n]);
  await expect("binary16 subnormal", [["a", h, [0x0400n, 0x0001n]], ["b", h, [0x0001n, 0x0001n]]], bin("sub", h, a, b), h, [0x03ffn, 0n]);
  // Ties to even in binary16: 1 + 2^-11 is a tie and stays at 1; 1+2^-10 + 2^-11 rounds up to 1+2^-9; overflow to inf.
  await expect("binary16 ties to even", [["a", h, [0x3c00n, 0x3c01n, 0x7bffn]], ["b", h, [0x1000n, 0x1000n, 0x7bffn]]], bin("add", h, a, b), h, [0x3c00n, 0x3c02n, 0x7c00n]);
  await expect("binary16 NaN", [["a", h, [0x7c00n, 0xfe01n]], ["b", h, [0xfc00n, 0x3c00n]]], bin("add", h, a, b), h, [NAN16, NAN16]);
  // fma rounds once: (1+2^-12)^2 - 1 is 2^-11 + 2^-24 exactly; mul then add would give 2^-11.
  await expect("f32 fma one rounding", [["a", f32, [0x3f800800n]], ["b", f32, [0x3f800800n]], ["c", f32, [0xbf800000n]]], ter("fma", f32, a, b, read("c")), f32, [0x3a000400n]);
  // (1+2^-10)(1+2^-9) - 1 = 3*2^-10 + 2^-19 exactly; mul then add would lose the 2^-19.
  await expect("binary16 fma one rounding", [["a", h, [0x3c01n]], ["b", h, [0x3c02n]], ["c", h, [0xbc00n]]], ter("fma", h, a, b, read("c")), h, [0x1a01n]);
  // Rounding to integral values, ties to even for nearest; ceil(-0.5) is -0.
  await expect("f32 nearest", [["a", f32, [0x40200000n, 0x40600000n, 0xbf000000n]]], un("nearest", f32, a), f32, [0x40000000n, 0x40800000n, NEG0]);
  await expect("f32 ceil floor trunc", [["a", f32, [0xbf000000n, 0xbf000000n, 0xbfd9999an]]], { table: { selector: { lane: { type: int(8) } }, candidates: [un("ceil", f32, a), un("floor", f32, a), un("trunc", f32, a)] } }, f32, [NEG0, 0xbf800000n, 0xbf800000n]);
  // rem is fmod: the dividend's sign; x rem 0 is NaN; x rem inf is x.
  await expect("f32 rem", [["a", f32, [0x40b00000n, 0xc0b00000n, ONE32, ONE32]], ["b", f32, [0x40000000n, 0x40000000n, 0n, 0x7f800000n]]], bin("rem", f32, a, b), f32, [0x3fc00000n, 0xbfc00000n, NAN32, ONE32]);
  await expect("binary16 rem", [["a", h, [0x4580n, 0xc580n]], ["b", h, [0x4000n, 0x4000n]]], bin("rem", h, a, b), h, [0x3e00n, 0xbe00n]);
  // cmp: -1 (all ones) / 0 / 1 in the operand's type; floats by totalOrder (-0 below +0, NaN above everything).
  await expect("f32 cmp", [["a", f32, [ONE32, 0x40000000n, ONE32, NEG0, NAN32]], ["b", f32, [0x40000000n, ONE32, ONE32, 0n, ONE32]]], bin("cmp", f32, a, b), f32, [0xffffffffn, 1n, 0n, 0xffffffffn, 1n]);
  await expect("i8 cmp", [["a", int(8, true), [0xffn, 1n, 5n]], ["b", int(8, true), [1n, 0xffn, 5n]]], bin("cmp", int(8, true), a, b), int(8, true), [0xffn, 1n, 0n]);
  await expect("u8 cmp", [["a", int(8), [0xffn]], ["b", int(8), [1n]]], bin("cmp", int(8), a, b), int(8), [1n]);
  // Overflow flags.
  await expect("u8 addOverflows", [["a", int(8), [200n, 100n]], ["b", int(8), [100n, 100n]]], bin("addOverflows", int(8), a, b), BOOLEAN, [1n, 0n]);
  await expect("i8 addOverflows", [["a", int(8, true), [100n, 0x9cn]], ["b", int(8, true), [100n, 0xe4n]]], bin("addOverflows", int(8, true), a, b), BOOLEAN, [1n, 0n]);
  await expect("u8 subOverflows", [["a", int(8), [1n, 2n]], ["b", int(8), [2n, 1n]]], bin("subOverflows", int(8), a, b), BOOLEAN, [1n, 0n]);
  await expect("i8 mulOverflows", [["a", int(8, true), [0x80n, 0xc0n]], ["b", int(8, true), [0xffn, 2n]]], bin("mulOverflows", int(8, true), a, b), BOOLEAN, [1n, 0n]);
  await expect("u130 mulOverflows", [["a", int(130), [1n << 65n, 1n << 64n]], ["b", int(130), [1n << 65n, 1n << 64n]]], bin("mulOverflows", int(130), a, b), BOOLEAN, [1n, 0n]);
  // pow: base^exponent mod 2^bits, the exponent read as unsigned bits; on floats it acts on the bit pattern.
  await expect("u8 pow", [["a", int(8), [3n, 3n, 0n, 2n, 0xffn]], ["b", int(8), [5n, 6n, 0n, 8n, 3n]]], bin("pow", int(8), a, b), int(8), [243n, 217n, 1n, 0n, 0xffn]);
  await expect("i8 pow", [["a", int(8, true), [0xffn, 2n]], ["b", int(8, true), [3n, 0xffn]]], bin("pow", int(8, true), a, b), int(8, true), [0xffn, 0n]);
  await expect("u12 pow", [["a", int(12), [5n]], ["b", int(12), [3n]]], bin("pow", int(12), a, b), int(12), [0x7dn]);
  await expect("u65 pow", [["a", int(65), [3n]], ["b", int(65), [41n]]], bin("pow", int(65), a, b), int(65), [0x1fa2a1cf67b5fb863n]);
  await expect("u130 pow", [["a", int(130), [3n, 0x12345n]], ["b", int(130), [100n, 7n]]], bin("pow", int(130), a, b), int(130), [0x2673768565b41f775d6947d55cf3813d1n, 0x277dded37d75605ac0116d14cadedn]);
  await expect("f32 pow on bits", [["a", f32, [ONE32, 3n]], ["b", f32, [1n, 2n]]], bin("pow", f32, a, b), f32, [ONE32, 9n]);
  // succ and pred wrap modulo 2^bits; on floats they step the bit pattern.
  await expect("u12 succ", [["a", int(12), [0xfffn, 5n]]], un("succ", int(12), a), int(12), [0n, 6n]);
  await expect("u12 pred", [["a", int(12), [0n, 5n]]], un("pred", int(12), a), int(12), [0xfffn, 4n]);
  await expect("i130 succ pred", [["a", int(130, true), [ALL130_, 0n]], ["b", int(130, true), [0n, 1n << 129n]]], bin("xor", int(130, true), un("succ", int(130, true), a), un("pred", int(130, true), b)), int(130, true), [ALL130_, (1n << 129n) - 2n]);
  await expect("u65 pred", [["a", int(65), [0n, 1n << 64n]]], un("pred", int(65), a), int(65), [(1n << 65n) - 1n, (1n << 64n) - 1n]);
  await expect("f32 succ pred", [["a", f32, [0x7f7fffffn, 0n]]], { table: { selector: { lane: { type: int(8) } }, candidates: [un("succ", f32, a), un("pred", f32, a)] } }, f32, [0x7f800000n, 0xffffffffn]);
  await expect("boolean succ", [["a", BOOLEAN, [0n, 1n]]], un("succ", BOOLEAN, a), BOOLEAN, [1n, 0n]);
  // gather: indices [4, 0, 7, 2, 1] into [10, 20, 30]: 4 mod 3 = 1, 7 mod 3 = 1; the indices column (length 5)
  // repeats for elements past its end; an empty target reads zero.
  await expect("gather", [["a", int(8), [10n, 20n, 30n, 40n, 50n, 60n, 70n]], ["i", int(8), [4n, 0n, 7n, 2n, 1n]], ["t", int(16), [10n, 20n, 30n]], ["e", int(16), []]],
    bin("add", int(16), { readAt: { column: "t", map: { gather: { column: "i" } } } }, { readAt: { column: "e", map: { gather: { column: "i" } } } }), int(16), [20n, 10n, 20n, 30n, 20n, 20n, 10n]);
  await expect("gather by u130", [["a", int(8), [0n, 0n]], ["i", int(130), [(1n << 129n) + 1n, 5n]], ["t", int(65), [1n << 64n, 3n, 9n]]], { readAt: { column: "t", map: { gather: { column: "i" } } } }, int(65), [1n << 64n, 9n]);
  // Bit reordering.
  await expect("u32 swapBytes", [["a", int(32), [0x12345678n]]], un("swapBytes", int(32), a), int(32), [0x78563412n]);
  await expect("u24 swapBytes", [["a", int(24), [0x123456n]]], un("swapBytes", int(24), a), int(24), [0x563412n]);
  await expect("u12 reverseBits", [["a", int(12), [1n, 0x801n]]], un("reverseBits", int(12), a), int(12), [0x800n, 0x801n]);
  // abs changes only negative signed values.
  await expect("abs by signedness", [["a", int(8), [0xffn]], ["b", int(8, true), [0xffn]]], bin("add", int(8), un("abs", int(8), a), un("abs", int(8, true), b)), int(8), [0n]);
  // Float to integer truncates and saturates; NaN gives 0.
  const f64v = (x) => new BigUint64Array(new Float64Array([x]).buffer)[0];
  await expect("f64 to i32 saturates", [["a", f64, [f64v(1e300), f64v(-1e300), f64v(NaN), f64v(-2.9), f64v(2147483647.5)]]], un("convert", f64, a, int(32, true)), int(32, true), [0x7fffffffn, 0x80000000n, 0n, 0xfffffffen, 0x7fffffffn]);
  await expect("f64 to u8 saturates", [["a", f64, [f64v(-1.5), f64v(300.7), f64v(255.9), f64v(-0)]]], un("convert", f64, a, int(8)), int(8), [0n, 255n, 255n, 0n]);
  await expect("f64 to i12", [["a", f64, [f64v(-3.9), f64v(5000), f64v(-5000)]]], un("convert", f64, a, int(12, true)), int(12, true), [0xffdn, 0x7ffn, 0x800n]);
  await expect("u64 max to f32", [["a", int(64), [(1n << 64n) - 1n, 16777217n]]], un("convert", int(64), a, f32), f32, [0x5f800000n, 0x4b800000n]);
  // To boolean is "not zero" (a float's magnitude, so NaN is true and -0 false).
  await expect("to boolean", [["a", f64, [f64v(NaN), f64v(-0), f64v(0.5)]], ["b", int(8), [2n, 0n, 1n]]], bin("and", BOOLEAN, un("convert", f64, a, BOOLEAN), un("convert", int(8), b, BOOLEAN)), BOOLEAN, [1n, 0n, 1n]);
  // Integer division is total: x div 0 = all ones, x rem 0 = x, MIN div -1 = MIN, MIN rem -1 = 0.
  await expect("u8 div 0", [["a", int(8), [7n, 200n]], ["b", int(8), [0n, 3n]]], bin("div", int(8), a, b), int(8), [255n, 66n]);
  await expect("u8 rem 0", [["a", int(8), [7n, 200n]], ["b", int(8), [0n, 3n]]], bin("rem", int(8), a, b), int(8), [7n, 2n]);
  await expect("i8 MIN div -1", [["a", int(8, true), [0x80n, 0xf9n, 7n]], ["b", int(8, true), [0xffn, 2n, 0n]]], bin("div", int(8, true), a, b), int(8, true), [0x80n, 0xfdn, 0xffn]);
  await expect("i8 MIN rem -1", [["a", int(8, true), [0x80n, 0xf9n]], ["b", int(8, true), [0xffn, 2n]]], bin("rem", int(8, true), a, b), int(8, true), [0n, 0xffn]);
  await expect("i7 MIN div -1", [["a", int(7, true), [0x40n]], ["b", int(7, true), [0x7fn]]], bin("div", int(7, true), a, b), int(7, true), [0x40n]);
  const MIN130 = 1n << 129n;
  const ALL130 = (1n << 130n) - 1n;
  await expect("i130 MIN div -1", [["a", int(130, true), [MIN130, ALL130 - 6n]], ["b", int(130, true), [ALL130, 2n]]], bin("div", int(130, true), a, b), int(130, true), [MIN130, ALL130 - 2n]);
  await expect("u65 mul wraps", [["a", int(65), [(1n << 64n) + 3n]], ["b", int(65), [2n]]], bin("mul", int(65), a, b), int(65), [6n]);
  // Shift amounts are taken modulo the bits; shr is arithmetic when signed.
  await expect("u12 shl 13", [["a", int(12), [1n]], ["b", int(12), [13n]]], bin("shl", int(12), a, b), int(12), [2n]);
  await expect("i12 shr", [["a", int(12, true), [0x800n]], ["b", int(12, true), [4n]]], bin("shr", int(12, true), a, b), int(12, true), [0xf80n]);
  await expect("u12 rotl", [["a", int(12), [0x801n]], ["b", int(12), [1n]]], bin("rotl", int(12), a, b), int(12), [0x003n]);
  await expect("u12 clz ctz", [["a", int(12), [1n, 0n]]], bin("add", int(12), un("leadingZeros", int(12), a), un("trailingZeros", int(12), a)), int(12), [11n, 24n]);
  await expect("i12 to u65 sign-extends", [["a", int(12, true), [0xfffn]]], un("convert", int(12, true), a, int(65)), int(65), [(1n << 65n) - 1n]);
  // A narrower word read as a wider type is zero-extended: 255 + 1 read as u16 is 256.
  await expect("narrow operands", [["a", int(8), [255n]], ["b", int(8), [1n]]], bin("add", int(16), a, b), int(16), [256n]);
  // The reduction tree: the left-balanced tree over [2^24, 1, 1, 1] in binary32 is (2^24 + 1) + (1 + 1) = 2^24 + 2
  // (a left-to-right fold would give 2^24).
  const rule = { inputs: [{ column: "a", type: f32 }], outputs: ["s"], body: [reduce("s", "add", f32, "a", read("a"))] };
  const out = await everyWidth(rule, new Map([["a", columnBytes(f32, [0x4b800000n, ONE32, ONE32, ONE32])]]), "tree");
  assert.deepEqual(columnValues(f32, out.get("s")), [0x4b800001n]);
});

test("a reduction over no elements is one zero; reads wrap modulo the column length", async () => {
  const t = int(8);
  const empty = { inputs: [{ column: "a", type: t }], outputs: ["b", "c"], body: [reduce("b", "add", t, "a", read("a")), scan("c", "add", t, "a", read("a"))] };
  const out = await native.run(empty, new Map([["a", new Uint8Array()]]));
  assert.deepEqual([...out.get("b")], [0]);
  assert.equal(out.get("c").length, 0);
  // A plain read takes its index modulo the column's length: a reduced column broadcasts, an empty one reads zero.
  const wrap = {
    inputs: [{ column: "a", type: t }, { column: "b", type: t }, { column: "z", type: t }],
    outputs: ["c", "d", "e"],
    body: [assign("c", t, "a", read("b")), reduce("s", "add", t, "a", read("a")), assign("d", t, "a", bin("sub", t, read("a"), read("s"))), assign("e", t, "a", read("z"))],
  };
  const wrapped = await everyWidth(wrap, new Map([["a", columnBytes(t, [1n, 2n, 3n, 4n, 5n])], ["b", columnBytes(t, [7n, 9n])], ["z", new Uint8Array()]]), "read modulo length");
  assert.deepEqual(columnValues(t, wrapped.get("c")), [7n, 9n, 7n, 9n, 7n]);
  assert.deepEqual(columnValues(t, wrapped.get("d")), [242n, 243n, 244n, 245n, 246n]);
  assert.deepEqual(columnValues(t, wrapped.get("e")), [0n, 0n, 0n, 0n, 0n]);
});

// An expression nested far deeper than any call stack: the rule goes over the wire, is read and is evaluated without
// recursing on its depth. a + 1 + 1 + ... in u32, as many additions as DEPTH, wraps modulo 2^32.
test("an expression nested 200,000 deep runs", async () => {
  const DEPTH = 200_000;
  const t = int(32);
  let expression = read("a");
  for (let i = 0; i < DEPTH; i++) expression = bin("add", t, expression, constant(t, 1));
  const rule = { inputs: [{ column: "a", type: t }], outputs: ["out"], body: [assign("out", t, "a", expression)] };
  checkRule(rule);
  const values = intValues(t, LENGTHS[1], DEPTH);
  const operands = new Map([["a", columnBytes(t, values)]]);
  const modulus = 1n << BigInt(t.integer.bits);
  const expected = values.map((v) => (v + BigInt(DEPTH)) % modulus);
  for (const take of [undefined, CYCLE]) {
    const out = await native.run(rule, operands, take === undefined ? {} : { take });
    assert.deepEqual(columnValues(t, out.get("out")), expected);
  }
});

// One process serves every run: a plan that fails answers its reason, and the runs queued behind it still run.
test("a failed run does not stop the runs after it", async () => {
  const t = int(8);
  const rule = { inputs: [{ column: "a", type: t }], outputs: ["b"], body: [assign("b", t, "a", bin("add", t, read("a"), read("a")))] };
  const operands = new Map([["a", columnBytes(t, [1n, 2n, 3n])]]);
  const runs = [native.run(rule, operands), native.run(rule, operands, { take: [0] }), native.run(rule, operands)];
  const [before, failed, later] = await Promise.allSettled(runs);
  assert.equal(failed.status, "rejected");
  assert.ok(failed.reason.message.startsWith("native: a take policy"), failed.reason.message);
  for (const ok of [before, later]) assert.deepEqual(columnValues(t, ok.value.get("b")), [2n, 4n, 6n]);
});
