// Rules every backend is held to at every width (lanes/identity.mjs), until compiled packages supply their own.
// Each case states its rule, the operand lengths it runs at and the corner values laid into its operands first. The
// lengths are this corpus's inputs: short runs that leave tails of every size, and runs long enough that several
// strips and several levels of the reduction tree meet.

const int = (bits, signed = false) => ({ integer: { bits, signed } });
const float = (exponent, fraction) => ({ float: { exponent, fraction } });
const BOOLEAN = { boolean: {} };
const read = (column) => ({ read: { column } });
// Each case's ops read their operands as the case's own type `t`, so the builders take it once.
const ops = (t) => ({
  bin: (op, left, right) => ({ binary: { op, type: t, left, right } }),
  un: (op, arg, target) => ({ unary: target ? { op, type: t, arg, target } : { op, type: t, arg } }),
  bool: (op, left, right) => ({ binary: { op, type: BOOLEAN, left, right } }),
  select: (a, b, c) => ({ ternary: { op: "select", type: t, a, b, c } }),
  fma: (a, b, c) => ({ ternary: { op: "fma", type: t, a, b, c } }),
});
const assign = (column, type, of, expression) => ({ assign: { column, type, length: { of }, expression } });
const reduce = (column, op, type, of, expression) => ({ reduce: { column, op, type, length: { of }, expression } });
const scan = (column, op, type, of, expression) => ({ scan: { column, op, type, length: { of }, expression } });

const LENGTHS = [1, 2, 3, 5, 17, 64, 100, 257];

// IEEE corner values of a format, as bit patterns: a NaN with a payload that is not canonical, both zeros, the least
// subnormal, infinity, one, and the largest finite value.
export function floatCorners({ float: { exponent, fraction } }) {
  const e = BigInt(exponent);
  const f = BigInt(fraction);
  const expAll = (1n << e) - 1n;
  const sign = 1n << (e + f);
  const bias = (1n << (e - 1n)) - 1n;
  return [(expAll << f) | 1n, 0n, sign, 1n, expAll << f, sign | (expAll << f), bias << f, ((expAll - 1n) << f) | ((1n << f) - 1n)];
}
// Integer corner values: zero, one, all ones (-1 when signed), the most negative, the largest.
export function intCorners({ integer: { bits, signed } }) {
  const b = BigInt(bits);
  const all = (1n << b) - 1n;
  const top = 1n << (b - 1n);
  return signed ? [0n, 1n, all, top, top - 1n] : [0n, 1n, all, top, top - 1n];
}

function integerCase(t) {
  const { bin, un, bool, select, fma } = ops(t);
  return {
    name: `integer ${t.integer.signed ? "i" : "u"}${t.integer.bits}`,
    rule: {
      inputs: [{ column: "a", type: t }, { column: "b", type: t }],
      outputs: ["mix", "q", "r", "lo", "hi", "shifted", "rot", "bits", "sum", "prefix", "order", "flags", "fused", "stepped"],
      body: [
        assign("mix", t, "a", bin("xor", bin("add", bin("mul", read("a"), read("b")), read("a")), bin("sub", read("b"), { lane: { type: t } }))),
        assign("q", t, "a", bin("div", read("a"), read("b"))),
        assign("r", t, "a", bin("rem", read("a"), read("b"))),
        assign("lo", t, "a", bin("min", read("a"), read("b"))),
        assign("hi", t, "a", bin("max", read("a"), read("b"))),
        assign("shifted", t, "a", bin("or", bin("shl", read("a"), read("b")), bin("shr", read("b"), read("a")))),
        assign("rot", t, "a", bin("xor", bin("rotl", read("a"), read("b")), bin("rotr", read("b"), un("swapBytes", read("a"))))),
        assign("bits", t, "a", bin("add", bin("add", un("popcount", read("a")), un("leadingZeros", read("b"))), bin("sub", un("trailingZeros", un("reverseBits", read("a"))), un("abs", un("neg", un("not", read("b"))))))),
        reduce("sum", "add", t, "a", read("mix")),
        scan("prefix", "add", t, "a", read("mix")),
        assign("order", BOOLEAN, "a", bool("and", bin("lt", read("a"), read("b")), bool("ne", bin("le", read("b"), read("a")), bin("ge", read("a"), read("b"))))),
        assign("flags", t, "a", bin("add", bin("cmp", read("a"), read("b")), select(bin("addOverflows", read("a"), read("b")), bin("subOverflows", read("a"), read("b")), bin("mulOverflows", read("a"), read("b"))))),
        assign("fused", t, "a", fma(read("a"), read("b"), read("mix"))),
        assign("stepped", t, "a", bin("pow", un("succ", read("a")), un("pred", read("b")))),
      ],
    },
    lengths: LENGTHS,
    special: { a: intCorners(t), b: [...intCorners(t)].reverse() },
  };
}

function floatCase(t) {
  const { bin, un, bool, select, fma } = ops(t);
  return {
    name: `float e${t.float.exponent} f${t.float.fraction}`,
    rule: {
      inputs: [{ column: "a", type: t }, { column: "b", type: t }],
      outputs: ["sum", "product", "quotient", "remainder", "root", "rounded", "lo", "hi", "picked", "fused", "signed", "order", "bitwise", "total", "running", "biggest", "less"],
      body: [
        assign("sum", t, "a", bin("add", read("a"), read("b"))),
        assign("product", t, "a", bin("mul", read("a"), un("neg", read("b")))),
        assign("quotient", t, "a", bin("div", bin("sub", read("a"), read("b")), read("b"))),
        assign("remainder", t, "a", bin("rem", read("a"), read("b"))),
        assign("root", t, "a", un("sqrt", un("abs", read("a")))),
        assign("rounded", t, "a", bin("add", bin("add", un("ceil", read("a")), un("floor", read("b"))), bin("sub", un("trunc", read("quotient")), un("nearest", read("product"))))),
        assign("lo", t, "a", bin("min", read("a"), read("b"))),
        assign("hi", t, "a", bin("max", read("a"), read("b"))),
        assign("picked", t, "a", select(bin("lt", read("a"), read("b")), read("a"), read("sum"))),
        assign("fused", t, "a", fma(read("a"), read("b"), read("sum"))),
        assign("signed", t, "a", bin("xor", bin("copySign", read("a"), read("b")), bin("shr", read("b"), read("a")))),
        assign("order", t, "a", bin("cmp", read("a"), read("b"))),
        assign("bitwise", t, "a", bin("pow", un("succ", read("a")), un("pred", read("b")))),
        reduce("total", "add", t, "a", read("sum")),
        scan("running", "add", t, "a", read("product")),
        reduce("biggest", "max", t, "a", read("a")),
        assign("less", BOOLEAN, "a", bool("or", bin("le", read("a"), read("b")), bool("and", bin("ne", read("a"), read("a")), bin("ge", read("b"), read("b"))))),
      ],
    },
    lengths: LENGTHS,
    special: { a: floatCorners(t), b: [...floatCorners(t)].reverse() },
  };
}

// Index maps, value tables and conversions between types.
function shapeCase() {
  const u32 = int(32);
  const i32 = int(32, true);
  const f32 = float(8, 23);
  const f64 = float(11, 52);
  const conv = (type, arg, target, op = "convert") => ({ unary: { op, type, arg, target } });
  return {
    name: "index maps, tables, conversions",
    rule: {
      inputs: [{ column: "a", type: u32 }, { column: "x", type: f64 }],
      outputs: ["rotated", "strided", "tabled", "toInt", "toFloat", "narrow", "wide", "raw", "truth", "back"],
      body: [
        assign("rotated", u32, "a", { readAt: { column: "a", map: { rotate: { by: 3n } } } }),
        assign("strided", u32, "a", { readAt: { column: "a", map: { affine: { scale: 5n, offset: 2n } } } }),
        assign("tabled", u32, "a", { table: { selector: { binary: { op: "and", type: u32, left: read("a"), right: { constant: { type: u32, value: 3n } } } }, candidates: [read("a"), { lane: { type: u32 } }, read("rotated")] } }),
        assign("toInt", i32, "x", conv(f64, read("x"), i32)),
        assign("toFloat", f32, "a", conv(u32, read("a"), f32)),
        assign("narrow", f32, "x", conv(f64, read("x"), f32)),
        assign("wide", f64, "x", conv(f32, read("narrow"), f64)),
        assign("raw", u32, "a", conv(f32, read("toFloat"), u32, "bitcast")),
        assign("truth", BOOLEAN, "x", conv(f64, read("x"), BOOLEAN)),
        assign("back", i32, "x", conv(BOOLEAN, read("truth"), i32)),
      ],
    },
    lengths: LENGTHS,
    special: { x: floatCorners(f64) },
  };
}

export const CORPUS = [
  ...[int(8), int(16, true), int(32), int(64, true), int(1), int(7, true), int(12), int(65), int(130, true)].map(integerCase),
  ...[float(8, 23), float(11, 52), float(5, 10)].map(floatCase),
  shapeCase(),
];
