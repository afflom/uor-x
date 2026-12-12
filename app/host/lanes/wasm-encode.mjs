// A structural WebAssembly binary encoder: the module sections, LEB128 integers and the instructions the lane backend
// emits, each written from its encoding in the WebAssembly specification (Wasm 3.0, "Binary Format",
// https://webassembly.github.io/spec/core/binary/). Nothing here parses text: an instruction is a name looked up in the
// table below, its opcode bytes and the kind of immediate it takes.
//
// Every number in this file is the specification's: opcodes, section ids, value type codes, the module preamble.

// Value types (binary/types.html, "Number Types" and "Vector Types").
export const TYPE = Object.freeze({ i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c, v128: 0x7b });
// The bits of each number type (syntax/types.html): i32 and f32 are 32 bits, i64 and f64 are 64.
export const TYPE_BITS = Object.freeze({ i32: 32, i64: 64, f32: 32, f64: 64 });
const EMPTY_BLOCK = 0x40; // blocktype ε (binary/instructions.html, "Control Instructions")
const FUNC_TYPE = 0x60; // functype (binary/types.html)
const SECTION = Object.freeze({ type: 1, import: 2, function: 3, export: 7, code: 10 }); // binary/modules.html
const EXTERN = Object.freeze({ func: 0x00, memory: 0x02 }); // importdesc / exportdesc
const LIMITS_MIN = 0x00; // limits with a minimum only
const MAGIC = [0x00, 0x61, 0x73, 0x6d]; // "\0asm"
const VERSION = [0x01, 0x00, 0x00, 0x00];
const PREFIX = Object.freeze({ fc: 0xfc, simd: 0xfd }); // the prefixed instruction spaces
// What a JS embedding accepts of a module (JS API, "Limits", https://webassembly.github.io/spec/js-api/#limits): a
// function body's bytes (its locals declarations included), its locals (its parameters included), its parameters
// and its results.
export const LIMITS = Object.freeze({ bodyBytes: 7654321, locals: 50000, params: 1000, results: 1000 });

// LEB128 (binary/values.html, "Integers"). Seven payload bits per byte; the top bit says more bytes follow.
const LEB_PAYLOAD = 7n;
const LEB_MORE = 1n << LEB_PAYLOAD;
const LEB_LOW = LEB_MORE - 1n;
const LEB_SIGN = LEB_MORE >> 1n;
export function uleb(value) {
  let v = BigInt(value);
  if (v < 0n) throw new RangeError(`uleb of ${v}`);
  const out = [];
  do {
    let byte = v & LEB_LOW;
    v >>= LEB_PAYLOAD;
    if (v !== 0n) byte |= LEB_MORE;
    out.push(Number(byte));
  } while (v !== 0n);
  return out;
}
export function sleb(value) {
  let v = BigInt(value);
  const out = [];
  for (;;) {
    const byte = v & LEB_LOW;
    v >>= LEB_PAYLOAD;
    const done = (v === 0n && (byte & LEB_SIGN) === 0n) || (v === -1n && (byte & LEB_SIGN) !== 0n);
    out.push(Number(done ? byte : byte | LEB_MORE));
    if (done) return out;
  }
}
const name = (text) => {
  const bytes = [...new TextEncoder().encode(text)];
  return [...uleb(bytes.length), ...bytes];
};
const vector = (items) => [...uleb(items.length), ...items.flat()];
// Byte sequences (arrays or typed arrays) one after another, copied once into one array.
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const END = () => [OPS.get("end")[1]]; // the end instruction that closes a body

// The instruction table: name -> [space, opcode, immediate kind]. Spaces: "" (one-byte opcodes), "fc", "simd" (a prefix
// byte then the opcode as a u32 LEB128). Immediate kinds: none, local, block, label, func, i32, i64, mem (memarg),
// lane (a lane index byte), memlane (memarg then lane), bytes (v128.const's and i8x16.shuffle's byte immediates).
const OPS = new Map();
const def = (space, kind, start, names) => names.forEach((n, i) => n && OPS.set(n, [space, start + i, kind]));
// Control and variable instructions (binary/instructions.html).
def("", "none", 0x00, ["unreachable", "nop"]);
def("", "block", 0x02, ["block", "loop", "if"]);
def("", "none", 0x05, ["else"]);
def("", "none", 0x0b, ["end"]);
def("", "label", 0x0c, ["br", "br_if"]);
def("", "none", 0x0f, ["return"]);
def("", "func", 0x10, ["call"]);
def("", "none", 0x1a, ["drop", "select"]);
def("", "local", 0x20, ["local.get", "local.set", "local.tee"]);
// Memory instructions, 0x28 to 0x3e.
def("", "mem", 0x28, [
  "i32.load", "i64.load", "f32.load", "f64.load", "i32.load8_s", "i32.load8_u", "i32.load16_s", "i32.load16_u",
  "i64.load8_s", "i64.load8_u", "i64.load16_s", "i64.load16_u", "i64.load32_s", "i64.load32_u",
  "i32.store", "i64.store", "f32.store", "f64.store", "i32.store8", "i32.store16", "i64.store8", "i64.store16", "i64.store32",
]);
def("", "i32", 0x41, ["i32.const"]);
def("", "i64", 0x42, ["i64.const"]);
// Numeric instructions, 0x45 to 0xc4, in the specification's order.
def("", "none", 0x45, [
  "i32.eqz", "i32.eq", "i32.ne", "i32.lt_s", "i32.lt_u", "i32.gt_s", "i32.gt_u", "i32.le_s", "i32.le_u", "i32.ge_s", "i32.ge_u",
  "i64.eqz", "i64.eq", "i64.ne", "i64.lt_s", "i64.lt_u", "i64.gt_s", "i64.gt_u", "i64.le_s", "i64.le_u", "i64.ge_s", "i64.ge_u",
  "f32.eq", "f32.ne", "f32.lt", "f32.gt", "f32.le", "f32.ge", "f64.eq", "f64.ne", "f64.lt", "f64.gt", "f64.le", "f64.ge",
  "i32.clz", "i32.ctz", "i32.popcnt", "i32.add", "i32.sub", "i32.mul", "i32.div_s", "i32.div_u", "i32.rem_s", "i32.rem_u",
  "i32.and", "i32.or", "i32.xor", "i32.shl", "i32.shr_s", "i32.shr_u", "i32.rotl", "i32.rotr",
  "i64.clz", "i64.ctz", "i64.popcnt", "i64.add", "i64.sub", "i64.mul", "i64.div_s", "i64.div_u", "i64.rem_s", "i64.rem_u",
  "i64.and", "i64.or", "i64.xor", "i64.shl", "i64.shr_s", "i64.shr_u", "i64.rotl", "i64.rotr",
  "f32.abs", "f32.neg", "f32.ceil", "f32.floor", "f32.trunc", "f32.nearest", "f32.sqrt", "f32.add", "f32.sub", "f32.mul", "f32.div", "f32.min", "f32.max", "f32.copysign",
  "f64.abs", "f64.neg", "f64.ceil", "f64.floor", "f64.trunc", "f64.nearest", "f64.sqrt", "f64.add", "f64.sub", "f64.mul", "f64.div", "f64.min", "f64.max", "f64.copysign",
  "i32.wrap_i64", "i32.trunc_f32_s", "i32.trunc_f32_u", "i32.trunc_f64_s", "i32.trunc_f64_u",
  "i64.extend_i32_s", "i64.extend_i32_u", "i64.trunc_f32_s", "i64.trunc_f32_u", "i64.trunc_f64_s", "i64.trunc_f64_u",
  "f32.convert_i32_s", "f32.convert_i32_u", "f32.convert_i64_s", "f32.convert_i64_u", "f32.demote_f64",
  "f64.convert_i32_s", "f64.convert_i32_u", "f64.convert_i64_s", "f64.convert_i64_u", "f64.promote_f32",
  "i32.reinterpret_f32", "i64.reinterpret_f64", "f32.reinterpret_i32", "f64.reinterpret_i64",
  "i32.extend8_s", "i32.extend16_s", "i64.extend8_s", "i64.extend16_s", "i64.extend32_s",
]);
// Saturating truncation (0xfc 0 to 7).
def("fc", "none", 0, [
  "i32.trunc_sat_f32_s", "i32.trunc_sat_f32_u", "i32.trunc_sat_f64_s", "i32.trunc_sat_f64_u",
  "i64.trunc_sat_f32_s", "i64.trunc_sat_f32_u", "i64.trunc_sat_f64_s", "i64.trunc_sat_f64_u",
]);
// Vector instructions (0xfd), binary/instructions.html "Vector Instructions". Gaps are opcodes the spec leaves unused
// or that this backend never emits under the deterministic profile.
def("simd", "mem", 0, ["v128.load", "v128.load8x8_s", "v128.load8x8_u", "v128.load16x4_s", "v128.load16x4_u", "v128.load32x2_s", "v128.load32x2_u", "v128.load8_splat", "v128.load16_splat", "v128.load32_splat", "v128.load64_splat", "v128.store"]);
def("simd", "bytes", 12, ["v128.const", "i8x16.shuffle"]);
def("simd", "none", 14, ["i8x16.swizzle", "i8x16.splat", "i16x8.splat", "i32x4.splat", "i64x2.splat", "f32x4.splat", "f64x2.splat"]);
def("simd", "lane", 21, [
  "i8x16.extract_lane_s", "i8x16.extract_lane_u", "i8x16.replace_lane", "i16x8.extract_lane_s", "i16x8.extract_lane_u", "i16x8.replace_lane",
  "i32x4.extract_lane", "i32x4.replace_lane", "i64x2.extract_lane", "i64x2.replace_lane", "f32x4.extract_lane", "f32x4.replace_lane", "f64x2.extract_lane", "f64x2.replace_lane",
]);
def("simd", "none", 35, [
  "i8x16.eq", "i8x16.ne", "i8x16.lt_s", "i8x16.lt_u", "i8x16.gt_s", "i8x16.gt_u", "i8x16.le_s", "i8x16.le_u", "i8x16.ge_s", "i8x16.ge_u",
  "i16x8.eq", "i16x8.ne", "i16x8.lt_s", "i16x8.lt_u", "i16x8.gt_s", "i16x8.gt_u", "i16x8.le_s", "i16x8.le_u", "i16x8.ge_s", "i16x8.ge_u",
  "i32x4.eq", "i32x4.ne", "i32x4.lt_s", "i32x4.lt_u", "i32x4.gt_s", "i32x4.gt_u", "i32x4.le_s", "i32x4.le_u", "i32x4.ge_s", "i32x4.ge_u",
  "f32x4.eq", "f32x4.ne", "f32x4.lt", "f32x4.gt", "f32x4.le", "f32x4.ge", "f64x2.eq", "f64x2.ne", "f64x2.lt", "f64x2.gt", "f64x2.le", "f64x2.ge",
  "v128.not", "v128.and", "v128.andnot", "v128.or", "v128.xor", "v128.bitselect", "v128.any_true",
]);
def("simd", "memlane", 84, ["v128.load8_lane", "v128.load16_lane", "v128.load32_lane", "v128.load64_lane", "v128.store8_lane", "v128.store16_lane", "v128.store32_lane", "v128.store64_lane"]);
def("simd", "mem", 92, ["v128.load32_zero", "v128.load64_zero"]);
def("simd", "none", 94, ["f32x4.demote_f64x2_zero", "f64x2.promote_low_f32x4", "i8x16.abs", "i8x16.neg", "i8x16.popcnt"]);
def("simd", "none", 103, ["f32x4.ceil", "f32x4.floor", "f32x4.trunc", "f32x4.nearest"]);
def("simd", "none", 116, ["f64x2.ceil", "f64x2.floor"]);
def("simd", "none", 122, ["f64x2.trunc"]);
def("simd", "none", 148, ["f64x2.nearest"]);
def("simd", "none", 107, ["i8x16.shl", "i8x16.shr_s", "i8x16.shr_u", "i8x16.add", null, null, "i8x16.sub"]);
def("simd", "none", 118, ["i8x16.min_s", "i8x16.min_u", "i8x16.max_s", "i8x16.max_u"]);
def("simd", "none", 124, ["i16x8.extadd_pairwise_i8x16_s", "i16x8.extadd_pairwise_i8x16_u", "i32x4.extadd_pairwise_i16x8_s", "i32x4.extadd_pairwise_i16x8_u", "i16x8.abs", "i16x8.neg"]);
def("simd", "none", 135, ["i16x8.extend_low_i8x16_s", null, "i16x8.extend_low_i8x16_u", null, "i16x8.shl", "i16x8.shr_s", "i16x8.shr_u", "i16x8.add", null, null, "i16x8.sub"]);
def("simd", "none", 149, ["i16x8.mul", "i16x8.min_s", "i16x8.min_u", "i16x8.max_s", "i16x8.max_u"]);
def("simd", "none", 160, ["i32x4.abs", "i32x4.neg"]);
def("simd", "none", 167, ["i32x4.extend_low_i16x8_s", null, "i32x4.extend_low_i16x8_u", null, "i32x4.shl", "i32x4.shr_s", "i32x4.shr_u", "i32x4.add", null, null, "i32x4.sub"]);
def("simd", "none", 181, ["i32x4.mul", "i32x4.min_s", "i32x4.min_u", "i32x4.max_s", "i32x4.max_u"]);
def("simd", "none", 192, ["i64x2.abs", "i64x2.neg"]);
def("simd", "none", 199, ["i64x2.extend_low_i32x4_s", null, "i64x2.extend_low_i32x4_u", null, "i64x2.shl", "i64x2.shr_s", "i64x2.shr_u", "i64x2.add", null, null, "i64x2.sub"]);
def("simd", "none", 213, ["i64x2.mul", "i64x2.eq", "i64x2.ne", "i64x2.lt_s", "i64x2.gt_s", "i64x2.le_s", "i64x2.ge_s"]);
def("simd", "none", 224, ["f32x4.abs", "f32x4.neg", null, "f32x4.sqrt", "f32x4.add", "f32x4.sub", "f32x4.mul", "f32x4.div", "f32x4.min", "f32x4.max"]);
def("simd", "none", 236, ["f64x2.abs", "f64x2.neg", null, "f64x2.sqrt", "f64x2.add", "f64x2.sub", "f64x2.mul", "f64x2.div", "f64x2.min", "f64x2.max"]);
def("simd", "none", 248, ["i32x4.trunc_sat_f32x4_s", "i32x4.trunc_sat_f32x4_u", "f32x4.convert_i32x4_s", "f32x4.convert_i32x4_u", "i32x4.trunc_sat_f64x2_s_zero", "i32x4.trunc_sat_f64x2_u_zero", "f64x2.convert_low_i32x4_s", "f64x2.convert_low_i32x4_u"]);

export const isVectorOp = (op) => OPS.get(op)?.[0] === "simd";
export const hasOp = (op) => OPS.has(op);

/** One function body under construction: its locals, its code bytes and the labels of the blocks it is inside. */
export class FunctionBody {
  constructor(params = [], results = []) {
    this.params = params;
    this.results = results;
    this.locals = [];
    this.code = [];
    this.labels = [];
    this.counts = new Map();
    // Locals are reused by liveness: a scope records the locals taken inside it, and closing it gives back every one
    // the scope's result does not hold, so the next local of that type is taken from those before a new one is made.
    this.free = new Map();
    this.scopes = [];
  }
  local(type) {
    const free = this.free.get(type);
    let index;
    if (free?.length) index = free.pop();
    else {
      this.locals.push(type);
      index = this.params.length + this.locals.length - 1;
    }
    this.scopes.at(-1)?.add(index);
    return index;
  }
  /** The body as it stands, for `rewind`: its code, locals, free locals and instruction counts. */
  mark() {
    return { code: this.code.length, locals: this.locals.length, free: new Map([...this.free].map(([type, list]) => [type, [...list]])), counts: new Map(this.counts) };
  }
  /** Take back everything emitted since `mark` (no scope or block opened since may still be open). */
  rewind(mark) {
    this.code.length = mark.code;
    this.locals.length = mark.locals;
    this.free = mark.free;
    this.counts = mark.counts;
  }
  /** A local's value type (a parameter's or a declared local's). */
  typeOf(index) {
    return index < this.params.length ? this.params[index] : this.locals[index - this.params.length];
  }
  /** Open a scope of locals. */
  openScope() {
    this.scopes.push(new Set());
  }
  /** Close the innermost scope: its locals not in `keep` are free again; those kept pass to the enclosing scope. */
  closeScope(keep = []) {
    const taken = this.scopes.pop();
    const kept = new Set(keep);
    for (const index of taken) {
      if (kept.has(index)) {
        this.scopes.at(-1)?.add(index);
        continue;
      }
      const type = this.typeOf(index);
      if (!this.free.has(type)) this.free.set(type, []);
      this.free.get(type).push(index);
    }
  }
  /** Give back locals of the innermost scope before it closes, once nothing reads them: each is free again at once. */
  release(indices) {
    const scope = this.scopes.at(-1);
    for (const index of indices) {
      if (!scope?.delete(index)) continue;
      const type = this.typeOf(index);
      if (!this.free.has(type)) this.free.set(type, []);
      this.free.get(type).push(index);
    }
  }
  /** Emit one instruction with its immediates. */
  op(opName, ...imm) {
    const entry = OPS.get(opName);
    if (!entry) throw new Error(`the encoder has no instruction ${opName}`);
    const [space, code, kind] = entry;
    this.counts.set(opName, (this.counts.get(opName) ?? 0) + 1);
    if (space === "") this.code.push(code);
    else this.code.push(PREFIX[space], ...uleb(code));
    switch (kind) {
      case "none":
        break;
      case "local":
      case "func":
        this.code.push(...uleb(imm[0]));
        break;
      case "label":
        this.code.push(...uleb(this.depth(imm[0])));
        break;
      case "block":
        this.code.push(imm[0] === undefined ? EMPTY_BLOCK : TYPE[imm[0]]);
        break;
      case "i32":
      case "i64":
        this.code.push(...sleb(imm[0]));
        break;
      case "mem": {
        const { align = 0, offset = 0 } = imm[0] ?? {};
        this.code.push(...uleb(align), ...uleb(offset));
        break;
      }
      case "lane":
        this.code.push(imm[0]);
        break;
      case "memlane": {
        const { align = 0, offset = 0 } = imm[0] ?? {};
        this.code.push(...uleb(align), ...uleb(offset), imm[1]);
        break;
      }
      case "bytes":
        this.code.push(...imm[0]);
        break;
      default:
        throw new Error(`unknown immediate kind ${kind}`);
    }
    return this;
  }
  // Structured control with named labels: open() gives a label a later br names; close() ends the block.
  open(kind, type) {
    this.op(kind, type);
    const label = { kind };
    this.labels.push(label);
    return label;
  }
  close() {
    this.labels.pop();
    this.op("end");
  }
  depth(label) {
    const at = this.labels.lastIndexOf(label);
    if (at < 0) throw new Error("a branch to a block it is not inside");
    return this.labels.length - 1 - at;
  }
  else() {
    this.op("else");
  }
  /** The locals declarations: the locals, run-length grouped. */
  declarations() {
    const groups = [];
    for (const type of this.locals) {
      const last = groups[groups.length - 1];
      if (last && last.type === type) last.count += 1;
      else groups.push({ type, count: 1 });
    }
    return vector(groups.map((g) => [...uleb(g.count), TYPE[g.type]]));
  }
  /** The body's size in bytes (what LIMITS.bodyBytes counts) were `more` bytes of code added. */
  size(more = 0) {
    return this.declarations().length + this.code.length + more + END().length;
  }
  /** Whether the body as it stands is within LIMITS. */
  fits() {
    return this.size() <= LIMITS.bodyBytes && this.params.length + this.locals.length <= LIMITS.locals && this.params.length <= LIMITS.params && this.results.length <= LIMITS.results;
  }
  /** The body's bytes: its locals declarations, then its code and the closing end. */
  encode() {
    const body = concat([this.declarations(), this.code, END()]);
    return concat([uleb(body.length), body]);
  }
}

const section = (id, content) => (content.length ? concat([[id], uleb(content.length), content]) : []);
const funcType = ({ params, results }) => [FUNC_TYPE, ...vector(params.map((t) => [TYPE[t]])), ...vector(results.map((t) => [TYPE[t]]))];

/**
 * Encode a module: `imports` [{module, name, func: {params, results}} | {module, name, memory: {min}}], `functions`
 * [FunctionBody], `exports` [{name, func: index}]. Function indices count imported functions first.
 */
export function encodeModule({ imports = [], functions = [], exports = [] }) {
  const types = [];
  const typeIndex = (sig) => {
    const key = JSON.stringify(sig);
    let at = types.findIndex((t) => t.key === key);
    if (at < 0) at = types.push({ key, bytes: funcType(sig) }) - 1;
    return at;
  };
  const importBytes = imports.map((im) => [
    ...name(im.module),
    ...name(im.name),
    ...(im.func ? [EXTERN.func, ...uleb(typeIndex(im.func))] : [EXTERN.memory, LIMITS_MIN, ...uleb(im.memory.min)]),
  ]);
  const funcBytes = functions.map((f) => uleb(typeIndex({ params: f.params, results: f.results })));
  const exportBytes = exports.map((ex) => [...name(ex.name), EXTERN.func, ...uleb(ex.func)]);
  return concat([
    MAGIC,
    VERSION,
    section(SECTION.type, vector(types.map((t) => t.bytes))),
    section(SECTION.import, vector(importBytes)),
    section(SECTION.function, vector(funcBytes)),
    section(SECTION.export, vector(exportBytes)),
    section(SECTION.code, concat([uleb(functions.length), ...functions.map((f) => f.encode())])),
  ]);
}
