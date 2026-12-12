// Block programs from lane rules: the cells of a channel as columns, and a kernel's sweep as one block program.
//
// The rule language (lanes/src, UorXLanes) works on channels of cells; the backends run block programs (rule.mjs) over
// columns of words. This file is the bridge execute.mjs builds on:
//   * the layout of a cell as columns (`FIELDS` below), the same on the host, in a program and on every backend;
//   * terms: typed IR expressions with the constant cases folded on the host, so a program never carries a select
//     whose condition is known before it runs;
//   * `Program`, a builder of one block program with its operand columns, its lengths and its outputs;
//   * cell algebra in a program: read, gather, select, pad, and the tree's combine (Run::combineCells);
//   * `compileSweep`, one masked sweep of a kernel (Run::sweepAll with finishAll) as straight-line selects.
// Nothing here runs anything: execute.mjs owns channels on the host and drives the backends.
import { BITS_PER_BYTE, elementBits, elementBytes, OP1, OP2, TRUTHS } from "./rule.mjs";

// ---------------------------------------------------------------------------------------------------------------------
// The model's constructors, in the order lanes/src/Rule.lex.tex declares them. A constructor's position is the number a
// column holds for it, so the first of each (outcome, ok, word, running) is zero and a column of zeros is all pads
// (Run::pad, `outcome (ok (word 0))`).

export const CELLS = Object.freeze(["outcome", "lane"]);
export const OUTCOMES = Object.freeze(["ok", "raised", "faulted"]);
export const VALUES = Object.freeze(["word", "pointer", "loose"]);
export const STATUSES = Object.freeze(["running", "waiting", "done"]);
export const FAULTS = Object.freeze(["unreachable", "noBlock", "noRegister", "noChannel", "noCandidate", "noAllocation", "outOfBounds", "notAWord", "notAPointer", "exposedAddress", "uninitialized", "readOnly", "freed", "terminated", "notUnwinding"]);
const position = (names, name) => {
  const at = names.indexOf(name);
  if (at < 0) throw new Error(`no constructor ${name} among ${names.join(", ")}`);
  return BigInt(at);
};
export const CELL = Object.fromEntries(CELLS.map((n) => [n, position(CELLS, n)]));
export const OUTCOME = Object.fromEntries(OUTCOMES.map((n) => [n, position(OUTCOMES, n)]));
export const VALUE = Object.fromEntries(VALUES.map((n) => [n, position(VALUES, n)]));
export const STATUS = Object.fromEntries(STATUSES.map((n) => [n, position(STATUSES, n)]));
export const FAULT = Object.fromEntries(FAULTS.map((n) => [n, position(FAULTS, n)]));

/** The constructor name of a model-eval constructor without its module: `Rule::Fault.noBlock` -> `Fault.noBlock`. */
export const local = (c) => c.slice(c.lastIndexOf("::") + "::".length);
/** The constructor's own name: `Rule::Fault.noBlock` -> `noBlock`. */
export const ctorName = (c) => c.slice(c.lastIndexOf(".") + 1);

/** The error every construct this executor does not lower yet throws, so a caller can tell it from a defect. */
export class NotLowered extends Error {
  constructor(what) {
    super(`not lowered yet: ${what}`);
    this.name = "NotLowered";
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The layout of a cell as columns. A value is a slot of four fields; a cell has the outcome's fields and, for a lane,
// the state's. A field absent from a channel is zero in every cell. A field that a cell's constructors do not use (a
// register of an outcome cell, the fault of an ok outcome) holds anything: only the constructors decide what is read.
//
//   kind                 CELLS: an outcome or a lane
//   outcome, fault, v.*  the outcome of an outcome cell, or of a lane whose status is done
//   index, block, top    the lane's fields of the same names
//   status               STATUSES
//   extra                the lane's stack and memory, an index into the channel's table of them (0: both empty)
//   count, r<i>.*        how many registers the lane has, and register i (zero beyond count, so setAt's padding with
//                        `word 0` is already in place)
//   raising, x.*         whether the lane is unwinding, and the value it unwinds with
//   operation, reply, next, argCount, a<j>.*   a waiting lane's effect: the operation (an index into the channel's
//                        table of operation names), the register its answer goes to, the block it resumes at, its
//                        arguments

export const SLOT_FIELDS = Object.freeze(["kind", "word", "allocation", "offset"]);
export const slotField = (slot, field) => `${slot}.${field}`;
export const VALUE_SLOT = "v";
export const RAISING_SLOT = "x";
export const registerSlot = (i) => `r${i}`;
export const argumentSlot = (j) => `a${j}`;

// ---------------------------------------------------------------------------------------------------------------------
// Terms: an IR expression with its type, and its value when the host already knows it. Every column a program makes is
// an unsigned integer as wide as the widest value it can hold, so a word keeps its bits whatever op made it.

export const unsigned = (bits) => ({ integer: { bits, signed: false } });
const BOOLEAN_TYPE = { boolean: {} };
export const bitLength = (v) => {
  let bits = 0;
  for (let x = BigInt(v); x > 0n; x >>= 1n) bits += 1;
  return bits;
};
/** The bits a column needs to hold every value up to `v` (at least one). */
export const widthFor = (v) => Math.max(1, bitLength(v));
export const widthOf = (term) => elementBits(term.type);

export const num = (v) => {
  const value = BigInt(v);
  const type = unsigned(widthFor(value));
  return { type, expr: { constant: { type, value } }, value };
};
export const ZERO = num(0);
export const ONE = num(1);
export const isConstant = (t) => t.value !== undefined;
const sameTerm = (a, b) => (isConstant(a) && isConstant(b) ? a.value === b.value : Boolean(a.column) && a.column === b.column && Boolean(a.direct) && Boolean(b.direct));
const wider = (...terms) => unsigned(Math.max(...terms.map(widthOf)));
const truth = (holds) => (holds ? ONE : ZERO);

// Comparisons of unsigned words, as wide as the wider operand. Each gives a flag: 0 or 1.
const compare = (op, decide) => (a, b) => {
  if (isConstant(a) && isConstant(b)) return truth(decide(a.value, b.value));
  const type = wider(a, b);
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
  });
export const or = (...flags) =>
  flags.reduce((a, b) => {
    if (isConstant(a)) return a.value === 0n ? b : ONE;
    if (isConstant(b)) return b.value === 0n ? a : ONE;
    return { type: unsigned(1), expr: { binary: { op: "or", type: unsigned(1), left: a.expr, right: b.expr } } };
  });
export const not = (flag) => eq(flag, ZERO);

/** `a` where `condition` is not zero, else `b`. */
export const select = (condition, a, b) => {
  if (isConstant(condition)) return condition.value !== 0n ? a : b;
  if (sameTerm(a, b)) return a;
  const type = wider(a, b);
  return { type, expr: { ternary: { op: "select", type, a: condition.expr, b: a.expr, c: b.expr } } };
};
/** The first value whose condition holds, else `otherwise`: [[condition, value], ...]. */
export const choose = (cases, otherwise) => cases.reduceRight((rest, [condition, value]) => select(condition, value, rest), otherwise);

// Unsigned arithmetic wide enough never to wrap.
export const add = (a, b) => {
  if (isConstant(a) && isConstant(b)) return num(a.value + b.value);
  if (isConstant(b) && b.value === 0n) return a;
  const type = unsigned(Math.max(widthOf(a), widthOf(b)) + 1);
  return { type, expr: { binary: { op: "add", type, left: a.expr, right: b.expr } } };
};
export const shiftRight = (a, by) => {
  if (by === 0) return a;
  if (isConstant(a)) return num(a.value >> BigInt(by));
  const type = a.type;
  return { type, expr: { binary: { op: "shr", type, left: a.expr, right: num(by).expr } } };
};

/** The element index of a program over `length` elements. */
export const laneIndex = (length) => {
  const type = unsigned(widthFor(Math.max(length - 1, 0)));
  return { type, expr: { lane: { type } } };
};

// The rule language's types as the IR names them; `address` has no IR type (an op on it has no word result).
export function irType(ty) {
  switch (ctorName(ty.c)) {
    case "integer":
      return { integer: { bits: Number(ty.a[0]), signed: ty.a[1] } };
    case "float":
      return { float: { exponent: Number(ty.a[0]), fraction: Number(ty.a[1]) } };
    case "boolean":
      return BOOLEAN_TYPE;
    case "address":
      return null;
  }
  throw new Error(`not a Rule::Ty: ${ty.c}`);
}

/** An Op2 of the rule language on `ty`, as the IR runs it (Ops::wordBinary). Both words must fit `ty`. */
export function op2(op, ty, a, b) {
  if (!OP2.includes(op)) throw new Error(`no Op2 ${op}`);
  const result = TRUTHS.includes(op) ? BOOLEAN_TYPE : ty;
  return { type: unsigned(elementBits(result)), expr: { binary: { op, type: ty, left: a.expr, right: b.expr } } };
}
/** An Op1 on `ty` (Ops::wordUnary, Ops::convertWord); `target` for convert. */
export function op1(op, ty, a, target) {
  if (!OP1.includes(op)) throw new Error(`no Op1 ${op}`);
  const result = target ?? ty;
  return { type: unsigned(elementBits(result)), expr: { unary: target ? { op, type: ty, arg: a.expr, target } : { op, type: ty, arg: a.expr } } };
}
export function fma(ty, a, b, c) {
  return { type: unsigned(elementBits(ty)), expr: { ternary: { op: "fma", type: ty, a: a.expr, b: b.expr, c: c.expr } } };
}
/** Refuse a word wider than the type an op reads it as: the model reads the whole number, a backend only its bits. */
export function fitting(word, ty, what) {
  if (widthOf(word) > elementBits(ty)) throw new NotLowered(`${what} reads a word of ${widthOf(word)} bits as a ${elementBits(ty)}-bit type`);
  return word;
}

// ---------------------------------------------------------------------------------------------------------------------
// A block program under construction.

/**
 * One block program: operand columns ({type, bytes}) in, columns out. `gather` says the backend runs the `gather`
 * index map itself; otherwise a gather is written as a table of single-element reads (exact, and as long as the
 * column).
 */
export class Program {
  constructor({ gather }) {
    this.gather = gather;
    this.inputs = [];
    this.operands = new Map();
    this.body = [];
    this.outputs = [];
    this.lengths = new Map();
    this.known = new Map();
    this.names = 0;
  }
  get empty() {
    return this.body.length === 0;
  }
  /** A term reading `column` (a host column of `length` elements) at the element index. */
  input(column, length) {
    if (this.known.has(column)) return this.known.get(column);
    const name = `in${this.inputs.length}`;
    this.inputs.push({ column: name, type: column.type });
    this.operands.set(name, column.bytes);
    this.lengths.set(name, length);
    const term = { type: column.type, expr: { read: { column: name } }, column: name, direct: true, source: column };
    this.known.set(column, term);
    return term;
  }
  /** A column of `length` elements, for a statement's length (an operand's, or a new column of zeros). */
  shape(length) {
    for (const [name, count] of this.lengths) if (count === length) return name;
    const zeros = { type: unsigned(1), bytes: new Uint8Array(length * elementBytes(unsigned(1))) };
    return this.input(zeros, length).column;
  }
  /** The term as a column of `length` elements (a constant or a column already stays as it is). */
  let(term, length, { always = false } = {}) {
    if ((isConstant(term) && !always) || term.direct) return term;
    const name = `c${this.names++}`;
    const type = unsigned(widthOf(term));
    this.body.push({ assign: { column: name, type, length: { of: this.shape(length) }, expression: term.expr } });
    this.lengths.set(name, length);
    return { type, expr: { read: { column: name } }, column: name, direct: true };
  }
  /** The column `term` (made with `let`) read at an affine index map, modulo its length. */
  affine(term, scale, offset) {
    if (isConstant(term)) return term;
    return { type: term.type, expr: { readAt: { column: term.column, map: { affine: { scale: BigInt(scale), offset: BigInt(offset) } } } } };
  }
  /** The column `term` read at the index `index` holds (a column, read at the element index), modulo its length. */
  gathered(term, index) {
    if (isConstant(term)) return term;
    if (isConstant(index)) return this.affine(term, 0, index.value);
    const length = this.lengths.get(term.column);
    if (this.gather) return { type: term.type, expr: { readAt: { column: term.column, map: { gather: { column: index.column } } } } };
    if (length === 0) return ZERO;
    // Without the backend's gather: a table with one candidate per element, selected by the index modulo the length.
    const reach = (1n << BigInt(widthOf(index))) - 1n;
    const selector = reach < BigInt(length) ? index : op2("rem", index.type, index, num(length));
    const candidates = Array.from({ length }, (_, j) => this.affine(term, 0, j).expr);
    return { type: term.type, expr: { table: { selector: selector.expr, candidates } } };
  }
  /** One element: the left-balanced tree of `op` on `ty` over the `length` elements of `term` (rule.mjs reduce). */
  reduce(op, ty, term, length) {
    const name = `c${this.names++}`;
    this.body.push({ reduce: { column: name, op, type: ty, length: { of: this.shape(length) }, expression: term.expr } });
    this.lengths.set(name, 1);
    return { type: ty, expr: { read: { column: name } }, column: name, direct: true };
  }
  /** Element i: the tree of `op` on `ty` over elements 0..i (rule.mjs scan). */
  scan(op, ty, term, length) {
    const name = `c${this.names++}`;
    this.body.push({ scan: { column: name, op, type: ty, length: { of: this.shape(length) }, expression: term.expr } });
    this.lengths.set(name, length);
    return { type: ty, expr: { read: { column: name } }, column: name, direct: true };
  }
  /** Keep `term` as an output: a promise of a host column (`null` for a column of zeros). */
  keep(term, length) {
    if (isConstant(term) && term.value === 0n) return { zero: true };
    if (term.source) return { column: term.source };
    const made = this.let(term, length, { always: true });
    if (!this.outputs.includes(made.column)) this.outputs.push(made.column);
    return { name: made.column, type: made.type };
  }
  /** Run on `backend`; gives a reader of kept outputs. */
  async run(backend, take) {
    let results = new Map();
    if (this.outputs.length > 0) {
      const rule = { inputs: this.inputs, outputs: this.outputs, body: this.body };
      results = await backend.run(rule, this.operands, take ? { take } : {});
    }
    const body = new Map(this.body.map((s) => Object.values(s)[0]).map((s) => [s.column, s.type]));
    return (kept) => (kept.zero ? null : kept.column ? kept.column : { type: body.get(kept.name), bytes: results.get(kept.name) });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Cells in a program: a Map from field name to term. A field the map lacks is zero.

export const field = (cell, name) => cell.get(name) ?? ZERO;
export const PAD = new Map();

/** The cell at the element index of `channel` (execute.mjs's host form), whose length is the program's. */
export function readCell(p, channel) {
  const cell = new Map();
  for (const [name, column] of channel.columns) cell.set(name, p.input(column, channel.length));
  return cell;
}
/** The cell of `channel` at an affine index (modulo its length). */
export function affineCell(p, channel, scale, offset) {
  const cell = new Map();
  for (const [name, column] of channel.columns) cell.set(name, p.affine(p.input(column, channel.length), scale, offset));
  return cell;
}
/** The cell of `channel` at the index the column `index` holds (modulo its length). */
export function gatherCell(p, channel, index) {
  const cell = new Map();
  for (const [name, column] of channel.columns) cell.set(name, p.gathered(p.input(column, channel.length), index));
  return cell;
}
/** Each field made a column of `length` elements. */
export function letCell(p, cell, length) {
  return new Map([...cell].map(([name, term]) => [name, p.let(term, length)]));
}
/** `a` where `condition` holds, else `b`, field by field. */
export function selectCell(condition, a, b) {
  if (isConstant(condition)) return condition.value !== 0n ? a : b;
  const out = new Map();
  for (const name of new Set([...a.keys(), ...b.keys()])) {
    const term = select(condition, field(a, name), field(b, name));
    if (!(isConstant(term) && term.value === 0n)) out.set(name, term);
  }
  return out;
}
/** An outcome cell: `outcome` one of OUTCOME, with a value slot (a Map of SLOT_FIELDS) or a fault. */
export function outcomeCell(outcome, { value = PAD, fault = ZERO } = {}) {
  const cell = new Map([["outcome", num(outcome)], ["fault", fault]]);
  for (const f of SLOT_FIELDS) cell.set(slotField(VALUE_SLOT, f), field(value, f));
  return cell;
}
export const faultCell = (fault) => outcomeCell(OUTCOME.faulted, { fault: num(FAULT[fault]) });
/** The value slot `slot` of a cell, as a Map of SLOT_FIELDS. */
export const slotOf = (cell, slot) => new Map(SLOT_FIELDS.map((f) => [f, field(cell, slotField(slot, f))]));
export const wordSlot = (word) => new Map([["word", word]]);

// Facts about a cell, each a flag.
export const isLane = (cell) => eq(field(cell, "kind"), num(CELL.lane));
export const isOutcome = (cell) => eq(field(cell, "kind"), num(CELL.outcome));
export const isOk = (cell) => and(isOutcome(cell), eq(field(cell, "outcome"), num(OUTCOME.ok)));
/** An outcome cell holding `ok (word w)`. */
export const isOkWord = (cell) => and(isOk(cell), eq(field(cell, slotField(VALUE_SLOT, "kind")), num(VALUE.word)));
/** An outcome cell that is raised or faulted. */
export const isFailure = (cell) => and(isOutcome(cell), ne(field(cell, "outcome"), num(OUTCOME.ok)));

/**
 * A verdict cell read as a word the way Run reads a tag, a gather index or a verdict: a lane is the fault notAWord, a
 * raised or faulted outcome is itself, an ok value that is not a word is notAWord. Gives { word, failed, failure }:
 * whether the cell is not a word, and the cell it stands for then.
 */
export function wordOrFailure(cell) {
  const failure = selectCell(isFailure(cell), cell, faultCell("notAWord"));
  return { word: field(cell, slotField(VALUE_SLOT, "word")), failed: not(isOkWord(cell)), failure };
}

/**
 * Run::combineCells with `by op ty` on two cells that hold no lane (a lane combines as the fault notAWord does, so
 * callers write lanes as that fault first: `withoutLanes`). The first failure wins; two ok values combine by the op,
 * or are notAWord when either is not a word or `ty` has no words.
 */
export function combine(a, b, op, ty) {
  const aFails = ne(field(a, "outcome"), num(OUTCOME.ok));
  const bFails = ne(field(b, "outcome"), num(OUTCOME.ok));
  const word = (cell) => field(cell, slotField(VALUE_SLOT, "word"));
  const notWord = (cell) => ne(field(cell, slotField(VALUE_SLOT, "kind")), num(VALUE.word));
  const type = irType(ty);
  const value = type ? outcomeCell(OUTCOME.ok, { value: wordSlot(op2(op, type, fitting(word(a), type, `a tree of ${op}`), fitting(word(b), type, `a tree of ${op}`))) }) : faultCell("notAWord");
  const both = type ? selectCell(or(notWord(a), notWord(b)), faultCell("notAWord"), value) : value;
  return selectCell(aFails, a, selectCell(bFails, b, both));
}
/** The cell with a lane written as the fault notAWord (what Run::combineCells makes of it) and no lane fields. */
export function withoutLanes(cell) {
  const outcome = new Map([...cell].filter(([name]) => name === "outcome" || name === "fault" || name.startsWith(`${VALUE_SLOT}.`)));
  return selectCell(isLane(cell), faultCell("notAWord"), outcome);
}

// ---------------------------------------------------------------------------------------------------------------------
// Kernels, read from their model-eval value into plain objects.

const listItems = (v) => {
  const out = [];
  for (let at = v; ctorName(at.c) === "cons"; at = at.a[1]) out.push(at.a[0]);
  return out;
};
const operandOf = (o) => {
  switch (ctorName(o.c)) {
    case "register":
      return { register: o.a[0] };
    case "constant":
      return { constant: o.a[0] };
    case "lane":
      return { lane: true };
  }
  throw new Error(`not a Rule::Operand: ${o.c}`);
};
const byteCount = (bytes) => BigInt(listItems(bytes).length);
const alignUp = (at, align) => (align === 0n ? at : ((at + align - 1n) / align) * align);
// Lane::nullAddress and Lane::firstAddress.
const NULL_ADDRESS = 0n;
const FIRST_ADDRESS = NULL_ADDRESS + 1n;

// Run::linkTerm: a terminator of a function whose blocks start at `base`, with its block targets made global and its
// callees (function indices) replaced by their entry blocks (Run::offsetOf: past the last function gives `total`).
const shiftUnwind = (base, u) => (ctorName(u.c) === "cleanup" ? { ...u, a: [u.a[0] + base] } : u);
const linkTerm = (starts, total, base, t) => {
  const entryOf = (callee) => (callee < BigInt(starts.length) ? starts[Number(callee)] : total);
  const a = t.a;
  switch (ctorName(t.c)) {
    case "goto":
      return [a[0] + base];
    case "branch":
      return [a[0], a[1] + base, a[2] + base];
    case "switch":
      return [a[0], listItems(a[1]).map((arm) => ({ fields: { value: arm.fields.value, target: arm.fields.target + base } })), a[2] + base];
    case "call":
      return [entryOf(a[0]), a[1], a[2], a[3] + base, shiftUnwind(base, a[4])];
    case "dispatch":
      return [a[0], listItems(a[1]).map(entryOf), a[2], a[3], a[4] + base, shiftUnwind(base, a[5])];
    case "effect":
      return [a[0], a[1], a[2], a[3] + base];
    default:
      return a;
  }
};

/**
 * The kernel `{functions, entry, statics}` as plain objects, its functions linked into one list of blocks as Run::linked
 * does (each function's blocks after the ones before it); `entry` is Run::entryBlock and `top` is Lane::topOf the placed
 * statics (a new lane's top). Switch arms and dispatch callees come out as arrays.
 */
export function readKernel(kernel) {
  const functions = listItems(kernel.fields.functions).map((f) => listItems(f.fields.blocks));
  const starts = [];
  let total = 0n;
  for (const blocks of functions) {
    starts.push(total);
    total += BigInt(blocks.length);
  }
  const blocks = functions.flatMap((list, f) =>
    list.map((block) => ({
      statements: listItems(block.fields.statements).map((s) => ({ kind: ctorName(s.c), a: s.a })),
      terminator: { kind: ctorName(block.fields.terminator.c), a: linkTerm(starts, total, starts[f], block.fields.terminator) },
    })),
  );
  const entry = kernel.fields.entry < BigInt(starts.length) ? starts[Number(kernel.fields.entry)] : total;
  const statics = listItems(kernel.fields.statics ?? { c: "List.nil", a: [] });
  let top = FIRST_ADDRESS;
  for (const s of statics) top = alignUp(top, s.fields.align) + byteCount(s.fields.bytes);
  return { blocks, entry, statics: statics.length, top, value: kernel };
}

// Statements and terminators lowered here; every other one refuses (NotLowered) when a kernel holds it.
const LOWERED_STATEMENTS = ["unary", "binary", "ternary", "pick", "lookup", "caught"];
const LOWERED_TERMINATORS = ["goto", "branch", "switch", "effect", "return", "raise", "resumeUnwind", "unreachable"];
// The terminators whose meaning reads the lane's stack (Lane::leave, Lane::unwindFrames).
const STACK_TERMINATORS = ["return", "raise", "resumeUnwind"];
// Every lowered statement names the register it writes first.
const DESTINATION = 0;

/** Check that every construct of the kernel is lowered; gives the facts a sweep needs. */
export function kernelFacts(k) {
  let registers = 0;
  let args = 0;
  let replies = 0;
  const operations = [];
  let stack = false;
  for (const block of k.blocks) {
    for (const s of block.statements) {
      if (!LOWERED_STATEMENTS.includes(s.kind)) throw new NotLowered(`the statement ${s.kind} (memory)`);
      const destination = Number(s.a[DESTINATION]);
      registers = Math.max(registers, destination + 1);
    }
    const t = block.terminator;
    if (!LOWERED_TERMINATORS.includes(t.kind)) throw new NotLowered(`the terminator ${t.kind} (calls and frames)`);
    if (STACK_TERMINATORS.includes(t.kind)) stack = true;
    if (t.kind === "effect") {
      const [operation, list, result] = t.a;
      if (!operations.includes(operation)) operations.push(operation);
      args = Math.max(args, listItems(list).length);
      replies = Math.max(replies, Number(result) + 1);
    }
  }
  return { registers, args, replies, operations, stack };
}

// ---------------------------------------------------------------------------------------------------------------------
// A kernel's sweep.

/**
 * One sweep of the kernel over the lanes of `cell` (Run::sweepAll then Run::finishAll at any width): every lane that
 * is active (`active`), is a lane and is running is at block `at` when the sweep begins; block b's statements and
 * terminator apply, under that mask, to the lanes that were at b, in block order, each update a select. A lane whose
 * block is past the last faults noBlock. Gives the new cell and the flag "this lane is still running".
 *
 * `context`: { length, channels (the rule's host channels, for pick), registers, operationIndex(name),
 * memoryFree (no statics and no lane memory: a pointer's address is then the fault noAllocation), stackFree (no lane
 * has a frame) }.
 */
export function compileSweep(p, k, cell, active, context) {
  const { length } = context;
  const lanes = new Map(cell);
  const get = (name) => field(lanes, name);
  const put = (name, term) => {
    const made = p.let(term, length);
    if (isConstant(made) && made.value === 0n) lanes.delete(name);
    else lanes.set(name, made);
  };
  const running = () => eq(get("status"), num(STATUS.running));
  const on = p.let(and(active, isLane(lanes), running()), length);
  const at = get("block");

  // Updates, each under a flag.
  const faultIf = (when, code) => {
    if (isConstant(when) && when.value === 0n) return;
    put("fault", select(when, code, get("fault")));
    put("outcome", select(when, num(OUTCOME.faulted), get("outcome")));
    put("status", select(when, num(STATUS.done), get("status")));
  };
  const finishIf = (when, outcome, slot) => {
    if (isConstant(when) && when.value === 0n) return;
    for (const f of SLOT_FIELDS) put(slotField(VALUE_SLOT, f), select(when, field(slot, f), get(slotField(VALUE_SLOT, f))));
    put("outcome", select(when, num(outcome), get("outcome")));
    put("status", select(when, num(STATUS.done), get("status")));
  };
  const writeIf = (when, register, slot) => {
    if (isConstant(when) && when.value === 0n) return;
    for (const f of SLOT_FIELDS) put(slotField(registerSlot(register), f), select(when, field(slot, f), get(slotField(registerSlot(register), f))));
    const at = num(register);
    put("count", select(and(when, le(get("count"), at)), add(at, ONE), get("count")));
  };

  // Operands (Lane::operand): { missing, slot }.
  const operand = (o) => {
    if (o.register !== undefined) {
      const r = Number(o.register);
      if (r >= context.registers) return { missing: ONE, slot: PAD };
      return { missing: le(get("count"), num(r)), slot: slotOf(lanes, registerSlot(r)) };
    }
    if (o.lane) return { missing: ZERO, slot: wordSlot(get("index")) };
    const v = o.constant;
    switch (ctorName(v.c)) {
      case "word":
        return { missing: ZERO, slot: wordSlot(num(v.a[0])) };
      case "pointer":
        return { missing: ZERO, slot: new Map([["kind", num(VALUE.pointer)], ["allocation", num(v.a[0])], ["offset", num(v.a[1])]]) };
      case "loose":
        return { missing: ZERO, slot: new Map([["kind", num(VALUE.loose)], ["word", num(v.a[0])]]) };
    }
    throw new Error(`not a Rule::Value: ${v.c}`);
  };
  const kindIs = (slot, kind) => eq(field(slot, "kind"), num(VALUE[kind]));
  // Lane::wordOperand: { failed, code, word }.
  const wordOperand = (o) => {
    const { missing, slot } = operand(o);
    return { failed: or(missing, not(kindIs(slot, "word"))), code: select(missing, num(FAULT.noRegister), num(FAULT.notAWord)), word: field(slot, "word"), slot, missing };
  };
  // Lane::addressOf for a value that is not a word: a loose value's address; a pointer's needs memory.
  const pointerAddress = (slot, what) => {
    const pointer = kindIs(slot, "pointer");
    if (!(isConstant(pointer) && pointer.value === 0n) && !context.memoryFree) throw new NotLowered(`${what}: the address of a pointer into memory`);
    return { failed: pointer, code: num(FAULT.noAllocation), address: field(slot, "word") };
  };

  const lowerStatement = (s, live) => {
    const [destination] = s.a;
    const dst = Number(destination);
    switch (s.kind) {
      case "unary": {
        const [, opValue, tyValue, a] = s.a;
        const op = ctorName(opValue.c);
        const target = opValue.a[0];
        const { missing, slot } = operand(operandOf(a));
        const isWord = kindIs(slot, "word");
        const toAddress = target && ctorName(target.c) === "address";
        // A word.
        let word;
        let wordFault = null;
        if (toAddress) {
          // Lane::resolve: with no statics and no memory, every address is loose.
          if (!context.memoryFree && !(isConstant(isWord) && isWord.value === 0n)) throw new NotLowered("resolving an address into memory");
          word = new Map([["kind", num(VALUE.loose)], ["word", field(slot, "word")]]);
        } else {
          const ty = irType(tyValue);
          const x = field(slot, "word");
          if (op === "bitcast") {
            // Ops::unaryWord: bitcast keeps the bits that fit the target; the source type is not read.
            const bits = elementBits(irType(target));
            word = wordSlot(widthOf(x) <= bits ? x : op1("convert", unsigned(widthOf(x)), x, unsigned(bits)));
          } else if (!ty || (op === "convert" && !irType(target))) {
            wordFault = num(FAULT.notAWord);
            word = PAD;
          } else {
            if (op === "swapBytes" && elementBits(ty) % BITS_PER_BYTE !== 0) {
              throw new NotLowered("swapBytes on a type that is not whole bytes");
            }
            const fitted = isConstant(isWord) && isWord.value === 0n ? x : fitting(x, ty, `the unary ${op}`);
            word = wordSlot(op === "convert" ? op1(op, ty, fitted, irType(target)) : op1(op, ty, fitted));
          }
        }
        // A pointer or a loose address (Lane::pointerUnary).
        let pointerFault = num(FAULT.notAWord);
        let pointerValue = PAD;
        let pointerFails = ONE;
        if (!(isConstant(isWord) && isWord.value !== 0n) && (op === "convert" || op === "bitcast")) {
          const kind = ctorName(target.c);
          if (kind === "address") {
            pointerValue = slot;
            pointerFails = ZERO;
          } else if (kind === "integer") {
            const { failed, code, address } = pointerAddress(slot, `${op} of a pointer`);
            const bits = Number(target.a[0]);
            pointerValue = wordSlot(widthOf(address) <= bits ? address : op1("convert", unsigned(widthOf(address)), address, unsigned(bits)));
            pointerFails = failed;
            pointerFault = code;
          }
        }
        const fails = or(missing, select(isWord, wordFault ? ONE : ZERO, pointerFails));
        const code = select(missing, num(FAULT.noRegister), select(isWord, wordFault ?? ZERO, pointerFault));
        faultIf(and(live, fails), code);
        writeIf(and(live, not(fails)), dst, selectSlot(isWord, word, pointerValue));
        return;
      }
      case "binary": {
        const [, opValue, tyValue, a, b] = s.a;
        const op = ctorName(opValue.c);
        const ty = irType(tyValue);
        const A = wordOperand(operandOf(a));
        const B = wordOperand(operandOf(b));
        const aWord = not(A.failed);
        // Both words.
        const wordCase = {
          fails: or(B.failed, ty ? ZERO : ONE),
          code: select(B.failed, B.code, num(FAULT.notAWord)),
          value: ty && !(isConstant(aWord) && aWord.value === 0n) && !(isConstant(B.failed) && B.failed.value !== 0n) ? wordSlot(op2(op, ty, fitting(A.word, ty, `the binary ${op}`), fitting(B.word, ty, `the binary ${op}`))) : PAD,
        };
        // The first operand is not a word: only eq and ne compare addresses (Lane::sameAddress).
        let otherCase = { fails: ONE, code: select(A.missing, num(FAULT.noRegister), select(B.missing, num(FAULT.noRegister), num(FAULT.notAWord))), value: PAD };
        if ((op === "eq" || op === "ne") && !(isConstant(aWord) && aWord.value !== 0n)) {
          const left = pointerAddress(A.slot, `${op} of pointers`);
          const rightIsWord = kindIs(B.slot, "word");
          const right = isConstant(rightIsWord) && rightIsWord.value !== 0n ? { failed: ZERO, code: ZERO, address: ZERO } : pointerAddress(B.slot, `${op} of pointers`);
          const same = eq(left.address, right.address);
          otherCase = {
            fails: or(A.missing, B.missing, left.failed, rightIsWord, right.failed),
            code: choose([[A.missing, num(FAULT.noRegister)], [B.missing, num(FAULT.noRegister)], [left.failed, left.code], [rightIsWord, num(FAULT.notAPointer)]], right.code),
            value: wordSlot(op === "eq" ? same : not(same)),
          };
        }
        const fails = select(aWord, wordCase.fails, otherCase.fails);
        faultIf(and(live, fails), select(aWord, wordCase.code, otherCase.code));
        writeIf(and(live, not(fails)), dst, selectSlot(aWord, wordCase.value, otherCase.value));
        return;
      }
      case "ternary": {
        const [, opValue, tyValue, a, b, c] = s.a;
        const op = ctorName(opValue.c);
        if (op === "select") {
          const condition = wordOperand(operandOf(a));
          const yes = operand(operandOf(b));
          const no = operand(operandOf(c));
          const chosen = ne(condition.word, ZERO);
          const missing = select(chosen, yes.missing, no.missing);
          const fails = or(condition.failed, missing);
          faultIf(and(live, fails), select(condition.failed, condition.code, num(FAULT.noRegister)));
          writeIf(and(live, not(fails)), dst, selectSlot(chosen, yes.slot, no.slot));
          return;
        }
        const ty = irType(tyValue);
        const [A, B, C] = [a, b, c].map((o) => wordOperand(operandOf(o)));
        const fails = or(A.failed, B.failed, C.failed, ty ? ZERO : ONE);
        const code = choose([[A.failed, A.code], [B.failed, B.code], [C.failed, C.code]], num(FAULT.notAWord));
        faultIf(and(live, fails), code);
        if (ty) writeIf(and(live, not(fails)), dst, wordSlot(fma(ty, ...[A, B, C].map((x) => fitting(x.word, ty, "fma")))));
        return;
      }
      case "pick": {
        const [, channelAt, index] = s.a;
        const I = wordOperand(operandOf(index));
        const source = context.channels[Number(channelAt)];
        let picked;
        if (!source) picked = faultCell("noChannel");
        else if (source.length === 0) picked = faultCell("outOfBounds");
        else picked = gatherCell(p, source, p.let(I.word, length));
        // Lane::pickStep: a lane is notAWord, raised ends the lane raised, faulted faults it, ok assigns.
        const lane = isLane(picked);
        const outcome = field(picked, "outcome");
        const raised = and(not(I.failed), not(lane), eq(outcome, num(OUTCOME.raised)));
        const fails = or(I.failed, lane, eq(outcome, num(OUTCOME.faulted)));
        faultIf(and(live, fails), choose([[I.failed, I.code], [lane, num(FAULT.notAWord)]], field(picked, "fault")));
        finishIf(and(live, raised), OUTCOME.raised, slotOf(picked, VALUE_SLOT));
        writeIf(and(live, not(fails), not(raised)), dst, slotOf(picked, VALUE_SLOT));
        return;
      }
      case "lookup": {
        const [, table, index] = s.a;
        const I = wordOperand(operandOf(index));
        const values = listItems(table);
        const slot = new Map();
        for (const f of SLOT_FIELDS) {
          const candidates = values.map((v) => field(operand({ constant: v }).slot, f));
          if (candidates.every((t) => t.value === 0n)) continue;
          const type = wider(...candidates);
          slot.set(f, { type, expr: { table: { selector: I.word.expr, candidates: candidates.map((t) => t.expr) } } });
        }
        faultIf(and(live, I.failed), I.code);
        writeIf(and(live, not(I.failed)), dst, slot);
        return;
      }
      case "caught": {
        // Lane::caughtStep.
        const unwinding = ne(get("raising"), ZERO);
        faultIf(and(live, not(unwinding)), num(FAULT.notUnwinding));
        const when = and(live, unwinding);
        // The lane stays unwinding until it raises again or resumes the unwind.
        writeIf(when, dst, slotOf(lanes, RAISING_SLOT));
        return;
      }
    }
    throw new NotLowered(`the statement ${s.kind}`);
  };

  const lowerTerminator = (t, live) => {
    const jump = (when, target) => put("block", select(when, target, get("block")));
    switch (t.kind) {
      case "goto":
        jump(live, num(t.a[0]));
        return;
      case "branch": {
        const [condition, yes, no] = t.a;
        const C = wordOperand(operandOf(condition));
        faultIf(and(live, C.failed), C.code);
        jump(and(live, not(C.failed)), select(eq(C.word, ZERO), num(no), num(yes)));
        return;
      }
      case "switch": {
        const [given, arms, otherwise] = t.a;
        const G = wordOperand(operandOf(given));
        faultIf(and(live, G.failed), G.code);
        const target = choose(
          arms.map((arm) => [eq(G.word, num(arm.fields.value)), num(arm.fields.target)]),
          num(otherwise),
        );
        jump(and(live, not(G.failed)), target);
        return;
      }
      case "effect": {
        const [operation, list, result, next] = t.a;
        const values = listItems(list).map((o) => operand(operandOf(o)));
        const missing = or(ZERO, ...values.map((v) => v.missing));
        faultIf(and(live, missing), num(FAULT.noRegister));
        const when = and(live, not(missing));
        put("status", select(when, num(STATUS.waiting), get("status")));
        put("operation", select(when, num(context.operationIndex(operation)), get("operation")));
        put("reply", select(when, num(result), get("reply")));
        put("next", select(when, num(next), get("next")));
        put("argCount", select(when, num(values.length), get("argCount")));
        values.forEach((v, j) => {
          for (const f of SLOT_FIELDS) put(slotField(argumentSlot(j), f), select(when, field(v.slot, f), get(slotField(argumentSlot(j), f))));
        });
        return;
      }
      case "return":
      case "raise": {
        if (!context.stackFree) throw new NotLowered(`${t.kind} from a lane with frames`);
        const { missing, slot } = operand(operandOf(t.a[0]));
        faultIf(and(live, missing), num(FAULT.noRegister));
        const when = and(live, not(missing));
        finishIf(when, t.kind === "return" ? OUTCOME.ok : OUTCOME.raised, slot);
        // Lane::unwindFrames with no frames: the lane is no longer unwinding.
        if (t.kind === "raise") put("raising", select(when, ZERO, get("raising")));
        return;
      }
      case "resumeUnwind": {
        if (!context.stackFree) throw new NotLowered("resumeUnwind from a lane with frames");
        const unwinding = ne(get("raising"), ZERO);
        faultIf(and(live, not(unwinding)), num(FAULT.notUnwinding));
        const when = and(live, unwinding);
        finishIf(when, OUTCOME.raised, slotOf(lanes, RAISING_SLOT));
        put("raising", select(when, ZERO, get("raising")));
        return;
      }
      case "unreachable":
        faultIf(live, num(FAULT.unreachable));
        return;
    }
    throw new NotLowered(`the terminator ${t.kind}`);
  };

  k.blocks.forEach((block, b) => {
    const here = p.let(and(on, eq(at, num(b))), length);
    if (isConstant(here) && here.value === 0n) return;
    for (const s of block.statements) lowerStatement(s, p.let(and(here, running()), length));
    lowerTerminator(block.terminator, p.let(and(here, running()), length));
  });
  // Run::finishOne: a running lane whose block is past the last faults noBlock.
  faultIf(and(on, le(num(k.blocks.length), at)), num(FAULT.noBlock));
  return { cell: lanes, running: and(active, isLane(lanes), running()) };
}

/** A value slot chosen field by field. */
function selectSlot(condition, a, b) {
  const out = new Map();
  for (const f of SLOT_FIELDS) out.set(f, select(condition, field(a, f), field(b, f)));
  return out;
}
