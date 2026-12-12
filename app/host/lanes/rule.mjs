// A lane rule as the host receives it, and the facts every backend shares about it.
//
// The rule language is the LexLean package UorXLanes (lanes/, owned by the rule-language work): a rule is a value of
// UorXLanes.Rule::Rule, its meaning is UorXLanes.Run with the width as a parameter, and width 1 is the reference. This
// file is the host's reading of a decoded rule: the plain object the codecs give, checked once, plus what every backend
// must agree on (element sizes, canonical column bytes, the reduction tree, strip-mining). It evaluates nothing: each
// backend lowers the rule to its own code (wasm simd128, native vectors, WGSL), and the reference for all of them is
// the model run at width 1 on Verdant, never a JavaScript evaluator.
//
// Shapes. These are the host's block programs: what a backend runs over a strip of lanes. lanes/kernel.mjs compiles a
// rule of UorXLanes (its kernels' blocks, trees, scans and index maps) into them, so the op vocabulary is the rule
// language's own: Op1, Op2 and Op3 by their constructor names, read on a type exactly as lanes/src/Ops.lex.tex reads them
// (wordUnary, wordBinary, wordFma, convertWord). That file is the authority on every op; the summary below is a guide.
//   type       {integer: {bits, signed}} | {float: {exponent, fraction}} | {boolean: {}}
//   expression {constant: {type, value}}          value a BigInt holding the element's bits
//            | {lane: {type}}                      the element index
//            | {read: {column}}                    the column at the element index
//            | {readAt: {column, map}}             the column at an index map, map {affine: {scale, offset}} | {rotate: {by}}
//                                                  (index scale*i+offset, or i+by, both modulo the column's length)
//                                                  | {gather: {column: indices}}: the index is the word `indices`
//                                                  holds at the element index (read as `read` reads it), modulo the
//                                                  column's length; a column with no elements reads zero. A backend
//                                                  that runs gather says so with `gather: true` on its object;
//                                                  execute.mjs writes a gather for any other backend as a table of
//                                                  single-element reads (affine scale 0), which means the same.
//            | {unary: {op, type, arg, target}}    an Op1 reading arg as `type`; convert and bitcast name `target`
//            | {binary: {op, type, left, right}}   an Op2 reading both operands as `type`
//            | {ternary: {op, type, a, b, c}}      fma (a*b+c, one rounding), or select (b where a is not zero, else c)
//            | {table: {selector, candidates}}     every lane computes candidates[selector]; out of range gives zero
//   statement  {assign: {column, type, length, expression}}         length {of: column}: the element count of a column
//            | {reduce: {column, op, type, length, expression}}     one element, by the left-balanced tree (below)
//            | {scan: {column, op, type, length, expression}}
//   rule       {inputs: [{column, type}], outputs: [column], body: [statement]}
//
// A type is a layout. A register in the rule language holds a word, not a type, so an operand may have any type with
// no more bits than the type an op reads it as: its bit pattern zero-extended (an i32 word read as u32 is the same
// word; a boolean's 0 or 1 read as u8 is 0 or 1). A table's candidates and a statement's column are as wide as the
// widest word they hold.
//
// No width, size or limit appears in a rule. Every number a backend needs comes from the rule's types, its operands'
// lengths or the host (width.mjs).
import { readFileSync } from "node:fs";
import { kappa } from "prism-code";
// prism-code's own BLAKE3, read a piece at a time (its index exports only the one-shot forms).
import { Blake3, toHex } from "../node_modules/prism-code/src/blake3.mjs";
import { canonicalChunks, canonicalText, fold } from "./walk.mjs";

// The name a κ label starts with: prism-code's kappa's own.
const KAPPA_HASH = kappa(new Uint8Array()).slice(0, kappa(new Uint8Array()).indexOf(":"));

export const BITS_PER_BYTE = 8;

// The element types.
export const elementBits = (type) => {
  if (type.integer) return type.integer.bits;
  if (type.float) return 1 + type.float.exponent + type.float.fraction;
  if (type.boolean) return 1;
  throw new TypeError(`not an element type: ${JSON.stringify(type)}`);
};
// Bytes per element in canonical content: the bits rounded up to whole bytes (the blocks work's B1 form).
export const elementBytes = (type) => Math.ceil(elementBits(type) / BITS_PER_BYTE);
export const typeKey = (type) =>
  type.integer ? `${type.integer.signed ? "i" : "u"}${type.integer.bits}` : type.float ? `f${type.float.exponent}.${type.float.fraction}` : "boolean";
export const sameType = (a, b) => typeKey(a) === typeKey(b);
export const sameBits = (a, b) => elementBits(a) === elementBits(b);
export const BOOLEAN = Object.freeze({ boolean: {} });
// A word of type `a` is read as type `b` when it has no more bits: its bit pattern, zero-extended (a word has no type).
export const fits = (a, b) => elementBits(a) <= elementBits(b);

// The ops, by the rule language's constructor names (lanes/src/Rule.lex.tex), each read on the type it names as
// lanes/src/Ops.lex.tex defines. In short: integers wrap modulo 2^bits (succ/pred step by one, pow is
// base^exp), div/rem are total as RISC-V V defines them,
// shift and rotate amounts are taken modulo bits, cmp gives -1/0/1 in the operand's type (IEEE totalOrder on floats),
// the *Overflows ops give the flag a checked op needs; floats round to nearest-even and every NaN result is the
// canonical quiet NaN (Wasm 3.0's deterministic profile), min/max are IEEE 754-2019 minimum/maximum, bitwise ops on a
// float read its bits as an unsigned integer; convert follows Ops::convertWord (float to integer truncates and
// saturates, NaN to 0; to boolean is "not zero"); bitcast keeps bits.
// The constructor names come from the layout `sh tools/codecs.sh lanes` generates from lanes/src/Rule.lex.tex
// (reference.json), so a constructor added there is known here with no copy to keep in step.
const RULE_TYPES = JSON.parse(readFileSync(new URL("./reference.json", import.meta.url), "utf8")).types;
const constructorNames = (type) => RULE_TYPES[type].constructors.map(([name]) => name);
export const OP1 = constructorNames("Rule::Op1");
export const OP2 = constructorNames("Rule::Op2");
export const OP3 = constructorNames("Rule::Op3");
// Op2s whose result is a truth (0 or 1), so a boolean.
export const TRUTHS = ["eq", "ne", "lt", "le", "gt", "ge", "addOverflows", "subOverflows", "mulOverflows"];
export const CONVERSIONS = ["convert", "bitcast"];

// The canonical reduction tree: BLAKE3's left-balanced binary tree over element indices. The left subtree of n > 1
// elements holds the largest power of two below n. Computed level by level (pairwise combines, the odd last element
// carried up), it is the same tree, so a backend with 2^k lanes reduces each aligned run of 2^k elements in its
// registers and the runs by the same rule, and the result never depends on the width.
export const leftSplit = (n) => {
  if (n < 2) throw new RangeError("a split needs at least two elements");
  let left = 1;
  while (left * 2 < n) left *= 2;
  return left;
};
// A scan's element i is the reduction of elements 0..i by that same tree over i+1 elements: the complete aligned
// power-of-two runs given by the binary digits of i+1, largest first, folded from the right. Each run's total is a
// node of the whole column's tree, so a backend computes the runs once and every prefix from at most log2 n of them.
export const prefixRuns = (count) => {
  const runs = [];
  let size = 1;
  while (size * 2 <= count) size *= 2;
  for (let start = 0; size >= 1; size /= 2) if (Math.floor(count / size) % 2 === 1) runs.push([start, size]), (start += size);
  return runs;
};
// The tree as nested pairs of index ranges, for backends that print it and for tests.
export const reductionTree = (from, n) => (n === 1 ? from : [reductionTree(from, leftSplit(n)), reductionTree(from + leftSplit(n), n - leftSplit(n))]);

// Strip-mining: while elements remain, the host takes as many as it will (vsetvli's shape: take(remaining) <= remaining)
// and the rule runs on them under a predicate that holds for exactly those lanes. Chunks go in index order.
export function* strips(n, take) {
  let start = 0;
  while (start < n) {
    const count = take(n - start);
    if (!(count >= 1 && count <= n - start)) throw new RangeError(`take(${n - start}) answered ${count}`);
    yield { start, count };
    start += count;
  }
}

// Canonical column content: elements in index order, each in elementBytes little-endian, high bits zero, no padding.
export function columnBytes(type, values) {
  const size = elementBytes(type);
  const out = new Uint8Array(values.length * size);
  const mask = (1n << BigInt(elementBits(type))) - 1n;
  values.forEach((value, i) => {
    let v = BigInt(value) & mask;
    for (let b = 0; b < size; b++, v >>= BigInt(BITS_PER_BYTE)) out[i * size + b] = Number(v & 0xffn);
  });
  return out;
}
export function columnValues(type, bytes) {
  const size = elementBytes(type);
  if (bytes.length % size !== 0) throw new RangeError(`${bytes.length} bytes are not whole ${typeKey(type)} elements`);
  const values = new Array(bytes.length / size);
  for (let i = 0; i < values.length; i++) {
    let v = 0n;
    for (let b = size - 1; b >= 0; b--) v = (v << BigInt(BITS_PER_BYTE)) | BigInt(bytes[i * size + b]);
    values[i] = v;
  }
  return values;
}

// A rule's canonical bytes, provisional until the blocks work (B1) fixes canonical content for rules: its canonical
// JSON, with integers written as decimal text and marked so they read back as integers. Its κ is BLAKE3 over them. The
// width never enters either.
const INTEGER = "integer";
const integerForm = (value) => (typeof value === "bigint" ? { [INTEGER]: value.toString() } : value);
// The parsed JSON with each marked integer read back, in place.
const revive = (root) => {
  const holder = { root };
  const stack = [[holder, "root"]];
  while (stack.length) {
    const [owner, key] = stack.pop();
    const value = owner[key];
    if (Array.isArray(value)) value.forEach((_, i) => stack.push([value, i]));
    else if (value && typeof value === "object") {
      const keys = Object.keys(value);
      if (keys.length === 1 && typeof value[INTEGER] === "string") owner[key] = BigInt(value[INTEGER]);
      else for (const k of keys) stack.push([value, k]);
    }
  }
  return holder.root;
};
const shown = (value) => canonicalText(value, integerForm);
/** A rule's canonical bytes as chunks, in order: a rule of any size is never one string. */
export const ruleChunks = (rule) => canonicalChunks(rule, integerForm);
// A rule is a value: its bytes and its κ are worked out once per rule object and kept while the object lives.
const BYTES = new WeakMap();
const KAPPAS = new WeakMap();
/** The rule's canonical bytes (the chunks of ruleChunks, one after another). */
export const ruleBytes = (rule) => {
  if (!BYTES.has(rule)) {
    const chunks = [...ruleChunks(rule)];
    const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    BYTES.set(rule, bytes);
  }
  return BYTES.get(rule);
};
export const ruleFromBytes = (bytes) => revive(JSON.parse(new TextDecoder().decode(bytes)));
/** The rule's κ: prism-code's kappa of its bytes, hashed chunk by chunk (the bytes once read, if they were). */
export const ruleKappa = (rule) => {
  if (!KAPPAS.has(rule)) {
    const hasher = new Blake3();
    for (const chunk of BYTES.has(rule) ? [BYTES.get(rule)] : ruleChunks(rule)) hasher.update(chunk);
    KAPPAS.set(rule, `${KAPPA_HASH}:${toHex(hasher.digest())}`);
  }
  return KAPPAS.get(rule);
};

// The operands of an expression, in the order its type check reads them.
const OPERANDS = {
  constant: () => [],
  lane: () => [],
  read: () => [],
  readAt: () => [],
  table: (e) => [e.selector, ...e.candidates],
  unary: (e) => [e.arg],
  binary: (e) => [e.left, e.right],
  ternary: (e) => [e.a, e.b, e.c],
};

/**
 * An expression as a list of nodes in evaluation order (operands before the node that reads them), each
 * `{ kind, e, operands }` with `operands` the indices of its operand nodes in OPERANDS' order. A subexpression held
 * twice (the same object) is one node. Backends print and run this list, so no backend recurses on an expression.
 */
export function expressionNodes(root) {
  const nodes = [];
  const seen = new Map();
  fold(root, (expression) => {
    if (seen.has(expression)) return { value: seen.get(expression) };
    const [kind] = Object.keys(expression);
    if (!OPERANDS[kind]) throw new TypeError(`unknown expression ${kind}`);
    const e = expression[kind];
    return {
      parts: OPERANDS[kind](e),
      make: (operands) => {
        if (!seen.has(expression)) seen.set(expression, nodes.push({ kind, e, operands }) - 1);
        return seen.get(expression);
      },
    };
  });
  return nodes;
}

// The type every expression has, checking the rule as it goes. `columns` maps a column name to its type. The walk
// keeps its own stack, so an expression may nest to any depth.
export function typeOf(root, columns) {
  return fold(root, (expression) => {
    const [kind] = Object.keys(expression);
    const e = expression[kind];
    const need = (cond, what) => {
      if (!cond) throw new TypeError(`${what}: ${shown(expression)}`);
    };
    if (!OPERANDS[kind]) throw new TypeError(`unknown expression ${kind}`);
    const reads = (given, wanted, what) => need(fits(given, wanted), `${what} is wider than ${typeKey(wanted)}`);
    switch (kind) {
      case "constant":
      case "lane":
        return { value: e.type };
      case "read":
      case "readAt":
        need(columns.has(e.column), `unknown column ${e.column}`);
        if (e.map?.gather) need(columns.has(e.map.gather.column), `unknown index column ${e.map.gather.column}`);
        return { value: columns.get(e.column) };
      case "table":
        need(e.candidates.length >= 1, "a table has candidates");
        return { parts: OPERANDS.table(e), make: ([, ...types]) => types.reduce((wide, t) => (elementBits(t) > elementBits(wide) ? t : wide)) };
      case "unary":
        need(OP1.includes(e.op), `no Op1 ${e.op}`);
        return {
          parts: OPERANDS.unary(e),
          make: ([arg]) => {
            reads(arg, e.type, "the operand");
            if (!CONVERSIONS.includes(e.op)) return e.type;
            need(e.target, "a conversion names its target type");
            if (e.op === "bitcast") need(sameBits(e.type, e.target), "bitcast keeps the width");
            return e.target;
          },
        };
      case "binary":
        need(OP2.includes(e.op), `no Op2 ${e.op}`);
        return {
          parts: OPERANDS.binary(e),
          make: ([left, right]) => {
            reads(left, e.type, "the left operand");
            reads(right, e.type, "the right operand");
            return TRUTHS.includes(e.op) ? BOOLEAN : e.type;
          },
        };
      case "ternary":
        need(OP3.includes(e.op), `no Op3 ${e.op}`);
        return {
          parts: OPERANDS.ternary(e),
          make: ([a, b, c]) => {
            if (e.op === "fma") reads(a, e.type, "the first operand");
            reads(b, e.type, "the second operand");
            reads(c, e.type, "the third operand");
            return e.type;
          },
        };
    }
  });
}

// Check a rule and return its column types, in the order statements define them.
export function checkRule(rule) {
  const columns = new Map(rule.inputs.map((i) => [i.column, i.type]));
  for (const statement of rule.body) {
    const [kind] = Object.keys(statement);
    const s = statement[kind];
    if (kind !== "assign" && kind !== "reduce" && kind !== "scan") throw new TypeError(`no statement ${kind}`);
    if (columns.has(s.column)) throw new TypeError(`column ${s.column} is defined twice`);
    if (!columns.has(s.length.of)) throw new TypeError(`length of unknown column ${s.length.of}`);
    const t = typeOf(s.expression, columns);
    if (!fits(t, s.type)) throw new TypeError(`${s.column} is ${typeKey(s.type)} but its expression is ${typeKey(t)}`);
    if (kind !== "assign" && !OP2.includes(s.op)) throw new TypeError(`${s.op} is not an Op2`);
    columns.set(s.column, s.type);
  }
  for (const out of rule.outputs) if (!columns.has(out)) throw new TypeError(`output ${out} is never defined`);
  return columns;
}
