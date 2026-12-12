// Block programs from lane rules: the cells of a channel as columns, and a kernel's sweep as programs per function.
//
// The rule language (lanes/src, UorXLanes) works on channels of cells; the backends run block programs (rule.mjs) over
// columns of words. This file is the bridge execute.mjs builds on:
//   * the layout of a cell as columns (`FIELDS` below), the same on the host, in a program and on every backend;
//   * terms: typed IR expressions with the constant cases folded on the host, so a program never carries a select
//     whose condition is known before it runs;
//   * `Program`, a builder of one block program with its operand columns, its lengths and its outputs;
//   * cell algebra in a program: read, gather, select, pad, and the tree's combine (Run::combineCells);
//   * `compileBlocks` and `compileStack`, a masked sweep of a kernel (Run::sweepAll with finishAll) as straight-line
//     selects: a program for each function's blocks, then one for the stacks.
// Nothing here runs anything: execute.mjs owns channels on the host and drives the backends.
import { BYTE, Memory, placeStatics, wordFromBytes } from "./memory.mjs";
import { BITS_PER_BYTE, elementBits, elementBytes, typeOf } from "./rule.mjs";
import {
  BOOLEAN_TYPE, ONE, ZERO, add, and, binaryWord, bitcastWord, choose, convertWord, eq, fmaWord, isConstant, laneIndex, le, lt, minus, ne, not, num, or,
  quotient, remainder, saturating, select, signedOf, times, unaryWord, unsigned, widthFor, widthOf, wrap,
} from "./words.mjs";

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
//   extra                the lane's memory, an index into the channel's table of memories (0: none)
//   count, r<i>.*        how many registers the lane has, and register i (zero beyond count, so setAt's padding with
//                        `word 0` is already in place)
//   raising, x.*         whether the lane is unwinding, and the value it unwinds with
//   depth, f<L>.*        how many frames the lane's stack holds, and frame L counted from the bottom: its registers
//                        (f<L>.count, f<L>.r<i>.*), result, next, unwind (UNWINDS) and cleanup (the target of a
//                        cleanup); the fields of a level at or past depth hold anything
//   operation, reply, next, argCount, a<j>.*   a waiting lane's effect: the operation (an index into the channel's
//                        table of operation names), the register its answer goes to, the block it resumes at, its
//                        arguments

export const SLOT_FIELDS = Object.freeze(["kind", "word", "allocation", "offset"]);
// A frame's unwind (Rule::Unwind), in the model's order: a frame that continues the unwind is zero.
export const UNWINDS = Object.freeze(["continue", "cleanup", "terminate", "unreachable"]);
export const UNWIND = Object.fromEntries(UNWINDS.map((n) => [n, position(UNWINDS, n)]));
/** Field `name` of the frame at `level` of a lane's stack (level 0 the bottom, depth - 1 the top). */
export const frameField = (level, name) => `f${level}.${name}`;
export const slotField = (slot, field) => `${slot}.${field}`;
export const VALUE_SLOT = "v";
export const RAISING_SLOT = "x";
export const registerSlot = (i) => `r${i}`;
export const argumentSlot = (j) => `a${j}`;

// ---------------------------------------------------------------------------------------------------------------------
// Terms (words.mjs): an IR expression with its type, and its value when the host already knows it.

export * from "./words.mjs";
const wider = (...terms) => unsigned(Math.max(...terms.map(widthOf)));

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

// ---------------------------------------------------------------------------------------------------------------------
// A block program under construction.

/**
 * One block program: operand columns ({type, bytes}) in, columns out. `gather` says the backend runs the `gather`
 * index map itself; otherwise a gather is written as a table of single-element reads (exact, and as long as the
 * column).
 */
// The expressions that hold no other, and the parts of each other expression that are expressions (rule.mjs).
const LEAF_EXPRESSIONS = ["constant", "lane", "read", "readAt"];
const EXPRESSION_PARTS = { table: ["selector", "candidates"], unary: ["arg"], binary: ["left", "right"], ternary: ["a", "b", "c"] };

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
    // Each input's host column, and the columns the program made itself (zeros a length is read from).
    this.sources = new Map();
    this.own = new Set();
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
    this.sources.set(name, column);
    this.lengths.set(name, length);
    const term = { type: column.type, expr: { read: { column: name } }, column: name, direct: true, source: column };
    this.known.set(column, term);
    return term;
  }
  /** A column of `length` elements, for a statement's length (an operand's, or a new column of zeros). */
  shape(length) {
    for (const [name, count] of this.lengths) if (count === length) return name;
    const zeros = { type: unsigned(1), bytes: new Uint8Array(length * elementBytes(unsigned(1))) };
    this.own.add(zeros);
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
    const selector = reach < BigInt(length) ? index : remainder(index, num(length));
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
  /**
   * The rule, built once. Terms share subterms (a term read twice is one object), and a rule's text is a tree: so every
   * subexpression a statement's expressions hold more than once (at one length) becomes a column of its own, defined
   * just before the first statement that reads it, and the rule's size follows the program's terms, not the number of
   * ways down to them.
   */
  rule() {
    if (this.built) return this.built;
    const isLeaf = (expression) => LEAF_EXPRESSIONS.includes(Object.keys(expression)[0]);
    const childrenOf = (expression) => {
      const [kind] = Object.keys(expression);
      const e = expression[kind];
      return EXPRESSION_PARTS[kind].filter((part) => e[part] !== undefined).flatMap((part) => (Array.isArray(e[part]) ? e[part] : [e[part]]));
    };
    // How many times each subexpression is held, at each length.
    const holds = new Map();
    const heldAt = (expression, length) => holds.get(expression)?.get(length) ?? 0;
    for (const statement of this.body) {
      const s = Object.values(statement)[0];
      const stack = [s.expression];
      while (stack.length) {
        const expression = stack.pop();
        if (isLeaf(expression)) continue;
        if (!holds.has(expression)) holds.set(expression, new Map());
        const count = heldAt(expression, s.length.of);
        holds.get(expression).set(s.length.of, count + 1);
        if (count === 0) stack.push(...childrenOf(expression));
      }
    }
    const columns = new Map(this.inputs.map((i) => [i.column, i.type]));
    const body = [];
    const shared = new Map();
    let names = 0;
    for (const statement of this.body) {
      const [statementKind] = Object.keys(statement);
      const s = statement[statementKind];
      const length = s.length.of;
      const made = new Map();
      // Rebuilt bottom-up, a shared subexpression as a read of its column.
      const rebuild = (expression) => {
        if (isLeaf(expression)) return expression;
        const key = shared.get(expression)?.get(length);
        if (key) return { read: { column: key } };
        if (made.has(expression)) return made.get(expression);
        return null;
      };
      const stack = [{ expression: s.expression }];
      while (stack.length) {
        const frame = stack.pop();
        const { expression } = frame;
        if (rebuild(expression)) continue;
        if (!frame.ready) {
          stack.push({ expression, ready: true });
          for (const child of childrenOf(expression)) if (!rebuild(child)) stack.push({ expression: child });
          continue;
        }
        const [kind] = Object.keys(expression);
        const e = { ...expression[kind] };
        for (const part of EXPRESSION_PARTS[kind]) {
          if (e[part] === undefined) continue;
          e[part] = Array.isArray(e[part]) ? e[part].map(rebuild) : rebuild(e[part]);
        }
        const rebuilt = { [kind]: e };
        if (heldAt(expression, length) > 1) {
          const column = `s${names++}`;
          const type = typeOf(rebuilt, columns);
          body.push({ assign: { column, type, length: { of: length }, expression: rebuilt } });
          columns.set(column, type);
          if (!shared.has(expression)) shared.set(expression, new Map());
          shared.get(expression).set(length, column);
        } else made.set(expression, rebuilt);
      }
      body.push({ [statementKind]: { ...s, expression: rebuild(s.expression) } });
      columns.set(s.column, s.type);
    }
    this.built = { inputs: this.inputs, outputs: this.outputs, body };
    return this.built;
  }
  /**
   * The program again on other operands: `operands` maps each input's name to its host column. The program's own
   * columns (and its rule, its bytes and κ) stay; the terms that built it, and the columns they read, are let go.
   */
  reuse(operands) {
    this.rule();
    this.known.clear();
    for (const [name, column] of this.sources) if (!this.own.has(column)) this.sources.delete(name);
    this.operands = new Map([...this.inputs].map(({ column }) => [column, (this.sources.get(column) ?? operands.get(column)).bytes]));
    return this;
  }
  /** Run on `backend`; gives a reader of kept outputs. */
  async run(backend, take) {
    let results = new Map();
    if (this.outputs.length > 0) results = await backend.run(this.rule(), this.operands, take ? { take } : {});
    const body = new Map(this.body.map((s) => Object.values(s)[0]).map((s) => [s.column, s.type]));
    return (kept) => (kept.zero ? null : kept.column ? kept.column : { type: body.get(kept.name), bytes: results.get(kept.name) });
  }
}

/**
 * `term` as exactly `bits` bits: wrapped when it is typed wider (its values must fit, which the caller checks), widened
 * when narrower. A sweep keeps every column at the width its field's class has (execute.mjs), so the program a sweep
 * runs does not depend on the values.
 */
export function fit(term, bits) {
  const type = unsigned(bits);
  if (isConstant(term)) return { type, expr: { constant: { type, value: term.value } }, value: term.value };
  if (widthOf(term) === bits) return term;
  if (widthOf(term) > bits) return wrap(term, bits);
  return { type, expr: { unary: { op: "convert", type: term.type, arg: term.expr, target: type } } };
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
  const value = type ? outcomeCell(OUTCOME.ok, { value: wordSlot(binaryWord(op, type, word(a), word(b))) }) : faultCell("notAWord");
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

// Run::linkTerm: a terminator of a function whose blocks start at `base`, with its block targets made global and its
// callees (function indices) replaced by their entry blocks by `entryOf` (Run::offsetOf: past the last function gives
// `total`).
const shiftUnwind = (base, u) => (ctorName(u.c) === "cleanup" ? { ...u, a: [u.a[0] + base] } : u);
const linkTerm = (entryOf, base, t) => {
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
/** Run::linkBlocks: a function's blocks (a model list) as plain objects, its first block numbered `base`. */
const linkBlocks = (blocks, base, entryOf) =>
  blocks.map((block) => ({
    statements: listItems(block.fields.statements).map((s) => ({ kind: ctorName(s.c), a: s.a })),
    terminator: { kind: ctorName(block.fields.terminator.c), a: linkTerm(entryOf, base, block.fields.terminator) },
  }));

/**
 * The kernel `{functions, entry, statics}` as plain objects, its functions linked into one list of blocks as Run::linked
 * does (each function's blocks after the ones before it); `entry` is Run::entryBlock and `top` is Lane::topOf the placed
 * statics (a new lane's top). Switch arms and dispatch callees come out as arrays.
 *
 * `blocks` is indexed by global block number; `total` is Run::linkedCount, `loaded` the ranges [first, end) of the
 * functions present (each one's blocks), and `complete` says every block is. A kernel given as an opened stored kernel
 * (kernel-store.mjs openKernel) is read lazily (openStored below); a model-eval kernel is read whole. The reading is
 * kept with the kernel (one per kernel value or opened stored kernel), and the executor keeps there what shape its
 * sweeps have used (`sweeps`), so later runs of the kernel start from it.
 */
export async function readKernel(kernel) {
  if (typeof kernel.function === "function") return storedKernel(kernel);
  if (!readKernels.has(kernel)) readKernels.set(kernel, linkKernel(kernel));
  return readKernels.get(kernel);
}
// Each kernel value read once, for as long as the value is held: the rules that name it share its reading.
const readKernels = new WeakMap();
function linkKernel(kernel) {
  const functions = listItems(kernel.fields.functions).map((f) => listItems(f.fields.blocks));
  const starts = [];
  let total = 0n;
  for (const blocks of functions) {
    starts.push(total);
    total += BigInt(blocks.length);
  }
  const entryOf = (callee) => (callee < BigInt(starts.length) ? starts[Number(callee)] : total);
  const blocks = functions.flatMap((list, f) => linkBlocks(list, starts[f], entryOf));
  // Lane::placeStatics from the first address; a new lane's top is past them.
  const statics = placeStatics(listItems(kernel.fields.statics ?? { c: "List.nil", a: [] }));
  const loaded = functions.map((list, f) => [starts[f], starts[f] + BigInt(list.length)]).filter(([first, end]) => end > first);
  return { blocks, entry: entryOf(kernel.fields.entry), statics, top: statics.top, total, loaded, complete: true };
}

// The lazy reading of each opened stored kernel (a promise of it), kept for as long as the opened kernel is, so a
// function is loaded once for every rule and every run that names it.
const storedKernels = new WeakMap();
const storedKernel = (opened) => {
  if (!storedKernels.has(opened)) storedKernels.set(opened, openStored(opened));
  return storedKernels.get(opened);
};

/**
 * An opened stored kernel (kernel-store.mjs openKernel) read lazily, numbered as readKernel numbers the whole kernel:
 * the functions table's `base(i)` is function i's first block and `base(count)` the total, each one slice read. Only
 * the statics (a new lane's top is past all of them) are read up front; a function is loaded by `reach(block)`, which
 * the executor calls when a running lane stands at a block below the total that is not loaded yet.
 */
async function openStored(opened) {
  const count = opened.counts.functions;
  const total = await opened.base(count);
  // Run::offsetOf: a callee's entry block, the total past the last function.
  const entryOf = (callee) => opened.base(callee < BigInt(count) ? Number(callee) : count);
  const statics = [];
  for (let i = 0; i < opened.counts.statics; i += 1) statics.push(await opened.static(i));
  const placed = placeStatics(statics);
  const loadedFunctions = new Set();
  const k = { blocks: [], entry: await entryOf(opened.entry), statics: placed, top: placed.top, total, loaded: [], complete: count === 0 };
  k.reach = async (block) => {
    if (block >= total) throw new Error(`block ${block} is past the kernel's ${total} blocks`);
    // The function holding `block`: the last whose first block is at or before it (a binary search of the bases).
    let low = 0;
    let high = count - 1;
    while (low < high) {
      const middle = high - ((high - low) >> 1);
      if ((await opened.base(middle)) <= block) low = middle;
      else high = middle - 1;
    }
    if (loadedFunctions.has(low)) throw new Error(`block ${block} of function ${low} is loaded already`);
    const base = await opened.base(low);
    const blocks = listItems((await opened.function(low)).fields.blocks);
    // The entries of the functions its calls and dispatches name, read before the blocks are linked.
    const entries = new Map();
    for (const block of blocks) {
      const t = block.fields.terminator;
      const callees = ctorName(t.c) === "call" ? [t.a[0]] : ctorName(t.c) === "dispatch" ? listItems(t.a[1]) : [];
      for (const callee of callees) if (!entries.has(callee)) entries.set(callee, await entryOf(callee));
    }
    linkBlocks(blocks, base, (callee) => entries.get(callee)).forEach((linked, i) => {
      k.blocks[Number(base) + i] = linked;
    });
    loadedFunctions.add(low);
    k.loaded.push([base, base + BigInt(blocks.length)]);
    k.complete = loadedFunctions.size === count;
  };
  return k;
}

// Statements and terminators lowered here; every other one refuses (NotLowered) when a kernel holds it.
const LOWERED_STATEMENTS = ["unary", "binary", "ternary", "pick", "lookup", "caught", "allocate", "free", "advance", "address", "withAddress", "fromAddress", "load", "store", "copy", "fill", "compare"];
// The statements on lane memory, and those of them that write no register.
const MEMORY_STATEMENTS = ["allocate", "free", "advance", "address", "withAddress", "fromAddress", "load", "store", "copy", "fill", "compare"];
const NO_DESTINATION = ["free", "store", "copy", "fill"];
const LOWERED_TERMINATORS = ["goto", "branch", "switch", "call", "dispatch", "effect", "return", "raise", "resumeUnwind", "unreachable"];
// Every other statement names the register it writes first.
const DESTINATION = 0;

// The bits of the widest word a part of a statement or terminator names: an integer or float type's, an address type's
// bytes, a constant's own. A register holds what its kernel's statements write (as wide as their types, or their
// constants), besides what a lane is given.
function namedBits(root) {
  let bits = 0;
  const stack = [root];
  while (stack.length) {
    const v = stack.pop();
    if (Array.isArray(v)) stack.push(...v);
    else if (v?.fields) stack.push(...Object.values(v.fields));
    else if (v && typeof v.c === "string") {
      switch (local(v.c)) {
        case "Ty.integer":
          bits = Math.max(bits, Number(v.a[0]));
          break;
        case "Ty.float":
          bits = Math.max(bits, elementBits(irType(v)));
          break;
        case "Ty.address":
          bits = Math.max(bits, Number(v.a[0]) * BITS_PER_BYTE);
          break;
        case "Value.word":
        case "Value.loose":
          bits = Math.max(bits, widthFor(v.a[0]));
          break;
        case "Value.pointer":
          bits = Math.max(bits, widthFor(v.a[0]), widthFor(v.a[1]));
          break;
        default:
          stack.push(...v.a);
      }
    }
  }
  return bits;
}

/**
 * Check that every construct of the kernel is lowered; gives the facts a sweep needs, `wordBits` the widest word its
 * statements and terminators name (namedBits).
 */
export function kernelFacts(k) {
  let wordBits = 0;
  let registers = 0;
  let args = 0;
  let replies = 0;
  let calls = false;
  let memory = false;
  const operations = [];
  k.blocks.forEach((block) => {
    wordBits = Math.max(wordBits, namedBits(block.terminator.a));
    for (const s of block.statements) {
      wordBits = Math.max(wordBits, namedBits(s.a));
      if (!LOWERED_STATEMENTS.includes(s.kind)) throw new NotLowered(`the statement ${s.kind}`);
      if (MEMORY_STATEMENTS.includes(s.kind)) memory = true;
      if (!NO_DESTINATION.includes(s.kind)) registers = Math.max(registers, Number(s.a[DESTINATION]) + 1);
    }
    const t = block.terminator;
    if (!LOWERED_TERMINATORS.includes(t.kind)) throw new NotLowered(`the terminator ${t.kind}`);
    if (t.kind === "effect") {
      const [operation, list, result] = t.a;
      if (!operations.includes(operation)) operations.push(operation);
      args = Math.max(args, listItems(list).length);
      replies = Math.max(replies, Number(result) + 1);
    }
    if (t.kind === "call" || t.kind === "dispatch") {
      // A call's arguments become the callee's registers, and its result a register of the caller.
      const { list, result } = callParts(t);
      calls = true;
      registers = Math.max(registers, listItems(list).length, Number(result) + 1);
    }
  });
  return { registers, args, replies, operations, calls, memory, wordBits };
}
/** The parts of a call or dispatch terminator. */
function callParts(t) {
  if (t.kind === "call") {
    const [entry, list, result, next, unwind] = t.a;
    return { entry, list, result, next, unwind };
  }
  const [selector, candidates, list, result, next, unwind] = t.a;
  return { selector, candidates, list, result, next, unwind };
}

// The statements that write an address (a pointer, or a loose address, as wide as an address the lanes can hold), and
// those that write the operand at these places as it is.
const ADDRESS_STATEMENTS = ["advance", "address", "withAddress", "fromAddress"];
const COPY_OPERANDS = { withAddress: [2], fromAddress: [1] };
const isOperand = (v) => typeof v?.c === "string" && local(v.c).startsWith("Operand.");

/**
 * What the loaded blocks can write in each value slot (a register, an argument, the outcome's value, the raising
 * value), the least fixed point of their statements and terminators: `bits`, a Map from slot to the widest word, and
 * `pointers`, the slots that can hold a pointer or a loose address. A word a statement makes is as wide as its type
 * (namedBits); one it copies is as wide as its operand, a register's as its slot, the lane's index `laneBits`, a pick's
 * its channel's (`channel(at)`: { bits, pointer }), an address `addressBits`. A frame saves a register as it is, so its
 * slots are the register's. Values a lane is given or answered with come from outside the kernel: the executor widens
 * for those as it sees them.
 */
export function slotsWritten(k, { laneBits, addressBits, channel }) {
  const bits = new Map();
  const pointers = new Set();
  let changed = true;
  const widen = (slot, { word, pointer }) => {
    if (word > (bits.get(slot) ?? 0)) {
      bits.set(slot, word);
      changed = true;
    }
    if (pointer && !pointers.has(slot)) {
      pointers.add(slot);
      changed = true;
    }
  };
  const slot = (name) => ({ word: bits.get(name) ?? 0, pointer: pointers.has(name) });
  const either = (...all) => ({ word: Math.max(0, ...all.map((w) => w.word)), pointer: all.some((w) => w.pointer) });
  const constantOf = (v) => ({ word: namedBits(v), pointer: ctorName(v.c) !== "word" });
  const of = (o) => {
    const { register, lane, constant } = operandOf(o);
    if (register !== undefined) return slot(registerSlot(Number(register)));
    return lane ? { word: laneBits, pointer: false } : constantOf(constant);
  };
  const word = (b) => ({ word: b, pointer: false });
  const address = (...from) => ({ word: Math.max(addressBits, ...from.map((w) => w.word)), pointer: true });
  const written = (s) => {
    switch (s.kind) {
      case "unary": {
        const [, opValue, tyValue, a] = s.a;
        const target = opValue.a[0];
        return target && ctorName(target.c) === "address" ? address(of(a)) : word(namedBits(target ?? tyValue));
      }
      case "binary":
        return word(namedBits(s.a[2]));
      case "ternary": {
        const [, opValue, tyValue, , b, c] = s.a;
        return ctorName(opValue.c) === "select" ? either(of(b), of(c)) : word(namedBits(tyValue));
      }
      case "pick":
        return channel(Number(s.a[1]));
      case "lookup":
        return either(...listItems(s.a[1]).map(constantOf));
      case "caught":
        return slot(RAISING_SLOT);
      case "allocate":
        // A pointer: an allocation, no word.
        return { word: 0, pointer: true };
      case "load":
        return ctorName(s.a[1].c) === "address" ? address() : word(namedBits(s.a[1]));
    }
    if (COPY_OPERANDS[s.kind]) return address(...COPY_OPERANDS[s.kind].map((i) => of(s.a[i])));
    if (ADDRESS_STATEMENTS.includes(s.kind)) return address(...s.a.filter(isOperand).map(of));
    return either(word(namedBits(s.a)), ...s.a.filter(isOperand).map(of));
  };
  while (changed) {
    changed = false;
    k.blocks.forEach((block) => {
      for (const s of block.statements) {
        if (!NO_DESTINATION.includes(s.kind)) widen(registerSlot(Number(s.a[DESTINATION])), written(s));
        // A pick that ends its lane raised ends it with the picked value.
        if (s.kind === "pick") widen(VALUE_SLOT, written(s));
      }
      const t = block.terminator;
      switch (t.kind) {
        case "call":
        case "dispatch": {
          // The arguments become the callee's registers; the value it returns, the caller's result register.
          const { list, result } = callParts(t);
          listItems(list).forEach((o, j) => widen(registerSlot(j), of(o)));
          widen(registerSlot(Number(result)), slot(VALUE_SLOT));
          break;
        }
        case "effect":
          listItems(t.a[1]).forEach((o, j) => widen(argumentSlot(j), of(o)));
          break;
        case "return":
          widen(VALUE_SLOT, of(t.a[0]));
          break;
        case "raise":
          // An unwind no frame stops ends the lane raised with the value.
          widen(RAISING_SLOT, of(t.a[0]));
          widen(VALUE_SLOT, of(t.a[0]));
          break;
      }
    });
  }
  return { bits, pointers };
}

// ---------------------------------------------------------------------------------------------------------------------
// Editing lanes in a program.

// The frames of a cell's lanes, two ways. As fields (frameField: frame L's own fields and saved registers, each a
// column of the lanes), for a rule that changes a stack once; and as stack columns (stackFrames), for a sweep's stack
// program, whose size then does not grow with the levels.
function fieldFrames(get, put, frames) {
  return {
    at: (level, name) => choose(Array.from({ length: frames }, (_, L) => [eq(level, num(L)), get(frameField(L, name))]), ZERO),
    push(when, depth, pushed) {
      for (let L = 0; L < frames; L += 1) {
        const here = and(when, eq(depth, num(L)));
        for (const [name, term] of pushed) put(frameField(L, name), select(here, term, get(frameField(L, name))));
      }
    },
  };
}
/** A frame field's stack column: every level's, level-major (frame L of lane i is element L * lanes + i). */
export const stackField = (name) => `f.${name}`;
/**
 * The frames of `length` lanes as stack columns of `length * levels` elements, held in `cell` (a Map from stackField
 * name to term, changed in place): a frame at a level is a gather, a push one select per field over the stack.
 */
export function stackFrames(p, cell, { length, levels }) {
  const total = length * levels;
  // A lane's term read at each of its frames (the stack's element L * lanes + i reads element i).
  const atLane = (term) => (isConstant(term) ? term : p.affine(p.let(term, length), 1, 0));
  let levelOfElement = null;
  return {
    at(level, name) {
      const column = field(cell, stackField(name));
      if (isConstant(column)) return column;
      if (isConstant(level)) return p.affine(column, 1, Number(level.value) * length);
      return p.gathered(column, p.let(add(times(level, num(length)), laneIndex(length)), length));
    },
    push(when, depth, pushed) {
      levelOfElement ??= p.let(quotient(laneIndex(total), num(length)), total);
      const here = p.let(and(atLane(when), eq(levelOfElement, atLane(depth))), total);
      for (const [name, term] of pushed) {
        const made = p.let(select(here, atLane(term), field(cell, stackField(name))), total);
        if (isConstant(made) && made.value === 0n) cell.delete(stackField(name));
        else cell.set(stackField(name), made);
      }
    },
  };
}

/**
 * The lane updates Lane and Run make, on the cell `lanes` (a Map field -> term, changed in place) in program `p` over
 * `length` elements, each under a flag: `registers` registers and `frames` levels of stack are laid out, the frames
 * as fields of the cell or, given `stack` (stackFrames), as stack columns.
 */
export function laneEditor(p, lanes, { length, registers, frames, stack: given }) {
  const get = (name) => field(lanes, name);
  const put = (name, term) => {
    const made = p.let(term, length);
    if (isConstant(made) && made.value === 0n) lanes.delete(name);
    else lanes.set(name, made);
  };
  const putSlot = (when, slot, value) => {
    for (const f of SLOT_FIELDS) put(slotField(slot, f), select(when, field(value, f), get(slotField(slot, f))));
  };
  const never = (when) => isConstant(when) && when.value === 0n;
  // A depth is at most `frames`, so it is kept as wide as that and never grows a column.
  const depthAfter = (term) => wrap(term, widthFor(frames));

  const faultIf = (when, code) => {
    if (never(when)) return;
    put("fault", select(when, code, get("fault")));
    put("outcome", select(when, num(OUTCOME.faulted), get("outcome")));
    put("status", select(when, num(STATUS.done), get("status")));
  };
  const finishIf = (when, outcome, slot) => {
    if (never(when)) return;
    putSlot(when, VALUE_SLOT, slot);
    put("outcome", select(when, num(outcome), get("outcome")));
    put("status", select(when, num(STATUS.done), get("status")));
  };
  // Lane::assign: setAt pads with words 0, which the zero registers past count already are.
  const writeIf = (when, register, slot) => {
    if (never(when)) return;
    putSlot(when, registerSlot(register), slot);
    const at = num(register);
    put("count", select(and(when, le(get("count"), at)), add(at, ONE), get("count")));
  };
  const stack = given ?? fieldFrames(get, put, frames);
  /** A field of the frame at `level`, a term. */
  const frameAt = (level, name) => stack.at(level, name);
  const registerNames = ["count", ...Array.from({ length: registers }, (_, i) => SLOT_FIELDS.map((f) => slotField(registerSlot(i), f))).flat()];
  /** Every register of the lane from the frame at `level` (all terms read before any is written). */
  const restoreIf = (when, level) => {
    const saved = registerNames.map((name) => [name, frameAt(level, name)]);
    for (const [name, term] of saved) put(name, select(when, term, get(name)));
  };

  // Lane::enter: push the caller's registers, result, next and unwind; the callee's registers are the arguments.
  // `call`: terms { entry, values (a slot per register, PAD past the arguments), count, result, next, unwind, cleanup }.
  const enterIf = (when, call) => {
    if (never(when)) return;
    const depth = get("depth");
    const pushed = [...registerNames.map((name) => [name, get(name)]), ...["result", "next", "unwind", "cleanup"].map((name) => [name, call[name]])];
    stack.push(when, depth, pushed);
    for (let i = 0; i < registers; i += 1) putSlot(when, registerSlot(i), call.values[i] ?? PAD);
    put("count", select(when, call.count, get("count")));
    put("block", select(when, call.entry, get("block")));
    put("depth", select(when, depthAfter(add(depth, ONE)), depth));
  };
  // Lane::leave: done with the value when the stack is empty; else pop the top frame and set its result register.
  const leaveIf = (when, slot) => {
    if (never(when)) return;
    const depth = get("depth");
    const empty = eq(depth, ZERO);
    finishIf(and(when, empty), OUTCOME.ok, slot);
    const pop = and(when, not(empty));
    if (never(pop)) return;
    const top = minus(depth, ONE);
    const result = frameAt(top, "result");
    const next = frameAt(top, "next");
    restoreIf(pop, top);
    for (let i = 0; i < registers; i += 1) putSlot(and(pop, eq(result, num(i))), registerSlot(i), slot);
    put("count", select(and(pop, le(get("count"), result)), add(result, ONE), get("count")));
    put("block", select(pop, next, get("block")));
    put("depth", select(pop, top, depth));
  };
  // Lane::unwindFrames from the top of the stack: frames that continue are passed; the first other one decides.
  const unwindIf = (when, slot) => {
    if (never(when)) return;
    const depth = get("depth");
    let found = ZERO;
    let level = ZERO;
    for (let L = 0; L < frames; L += 1) {
      const stops = and(lt(num(L), depth), ne(frameAt(num(L), "unwind"), num(UNWIND.continue)));
      level = select(stops, num(L), level);
      found = or(found, stops);
    }
    const kind = frameAt(level, "unwind");
    const target = frameAt(level, "cleanup");
    const none = and(when, not(found));
    const cleanup = and(when, found, eq(kind, num(UNWIND.cleanup)));
    const ends = (name) => and(when, found, eq(kind, num(UNWIND[name])));
    // No frame stops it: the lane ends raised, its stack empty, no longer unwinding.
    finishIf(none, OUTCOME.raised, slot);
    // A cleanup frame: back to that frame's registers at its target, the frames above it gone, unwinding with the value.
    restoreIf(cleanup, level);
    put("block", select(cleanup, target, get("block")));
    putSlot(cleanup, RAISING_SLOT, slot);
    put("depth", select(none, ZERO, select(cleanup, level, depth)));
    put("raising", select(cleanup, ONE, select(when, ZERO, get("raising"))));
    // terminate and unreachable fault the lane where it is.
    faultIf(ends("terminate"), num(FAULT.terminated));
    faultIf(ends("unreachable"), num(FAULT.unreachable));
  };
  return { get, put, putSlot, faultIf, finishIf, writeIf, enterIf, leaveIf, unwindIf };
}

// ---------------------------------------------------------------------------------------------------------------------
// A kernel's sweep.

// Run::sweepAll applies block b's statements and terminator to the lanes that were at b when the sweep began, in block
// order, then Run::finishAll changes the stacks once (a lane calls, returns or unwinds at most once a sweep) and faults a
// lane at no block. Each lane's updates read and write only that lane, so the blocks of one function make a program of
// their own (compileBlocks) over the lanes that began the sweep in that function, run in any order with the others; its
// calls, returns and unwinds are left in the lane as requests, and the stack program (compileStack) applies them, and
// the noBlock fault, after the last of them. A sweep runs the programs of the functions some lane is in, and the stack
// program when a lane made a request or stands at no block.

// A request's fields: a call's terms, the callee's registers as its arguments, a return's value, an unwind's value.
export const CALL_FIELDS = Object.freeze(["entry", "count", "result", "next", "unwind", "cleanup"]);
export const callField = (name) => `call.${name}`;
export const CALL_ON = callField("on");
export const LEAVE = "leave";
export const UNWINDING = "unwinding";
export const requestOn = (request) => `${request}.on`;
export const requestSlot = (request) => `${request}.${request === LEAVE ? VALUE_SLOT : RAISING_SLOT}`;

/** A cell whose fields read `columns` (each a host column of `length` elements) as a program input once a field is read. */
export class InputCell extends Map {
  constructor(p, columns, length) {
    super();
    // `asked`: each field read before it was written, and the column it had then (null: none, so zero).
    Object.assign(this, { p, columns, length, asked: new Map() });
  }
  ask(name) {
    if (!super.has(name) && !this.asked.has(name)) this.asked.set(name, this.columns.get(name) ?? null);
  }
  get(name) {
    this.ask(name);
    if (!super.has(name) && this.columns.has(name)) super.set(name, this.p.input(this.columns.get(name), this.length));
    return super.get(name);
  }
  has(name) {
    this.ask(name);
    return super.has(name) || this.columns.has(name);
  }
}

/**
 * The blocks [first, end) of one function over the lanes of `cell` (an InputCell: only the fields its blocks read are
 * the program's inputs, and only those they write its outputs): every lane that is active (`active`), is a lane, is
 * running and began the sweep (`at`, its block then) in the function runs its block; a call, return or unwind is left as
 * a request (CALL_FIELDS, LEAVE, UNWINDING) for compileStack. Gives the new cell and the memory's tables if a block reads
 * or writes lane memory.
 *
 * `context`: { length, range: [first, end), at (a term), channel(i) (the rule's host channel i, for pick), registers,
 * operationIndex(name), memory ({ layout, statics }, when the lanes have memory) }.
 */
export function compileBlocks(p, k, cell, active, context) {
  const { length, at } = context;
  const [first, end] = context.range;
  const lanes = cell;
  const { get, put, faultIf, finishIf, writeIf } = laneEditor(p, lanes, context);
  // A lane runs one block a sweep, so at most one of its terminators calls, returns or unwinds: each block adds its
  // request here, and they are left in the lane once for all of them after the last block.
  const calls = [];
  const leaves = [];
  const unwinds = [];
  const running = () => eq(get("status"), num(STATUS.running));
  const on = p.let(and(active, isLane(lanes), running(), le(num(first), at), lt(at, num(end))), length);
  const blocks = Array.from({ length: Number(end - first) }, (_, i) => [first + BigInt(i), k.blocks[Number(first) + i]]);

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
  // The lanes' memory, when a lane can have any (memory.mjs); else every allocation index is absent.
  const memory = context.memory ? new Memory(p, { n: length, ...context.memory, get }) : null;
  const entry = (allocation) => (memory ? memory.entry(allocation) : { present: ZERO, isStatic: ZERO });
  // Lane::addressOf for a value that is not a word: a loose value's address, a pointer's allocation base plus offset.
  const pointerAddress = (slot) => {
    const pointer = kindIs(slot, "pointer");
    if (isConstant(pointer) && pointer.value === 0n) return { failed: ZERO, code: ZERO, address: field(slot, "word") };
    const e = entry(field(slot, "allocation"));
    return { failed: and(pointer, not(e.present)), code: num(FAULT.noAllocation), address: select(pointer, add(e.base ?? ZERO, field(slot, "offset")), field(slot, "word")) };
  };
  // Lane::resolve: an address as a pointer into the allocation holding it, else as a loose address.
  const resolve = (address) => (memory ? memory.resolve(address, VALUE) : new Map([["kind", num(VALUE.loose)], ["word", address]]));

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
          word = isConstant(isWord) && isWord.value === 0n ? PAD : resolve(field(slot, "word"));
        } else {
          const ty = irType(tyValue);
          const x = field(slot, "word");
          if (op === "bitcast") {
            // Ops::unaryWord: bitcast keeps the bits that fit the target; the source type is not read.
            word = wordSlot(bitcastWord(irType(target), x));
          } else if (!ty || (op === "convert" && !irType(target))) {
            wordFault = num(FAULT.notAWord);
            word = PAD;
          } else {
            const never = isConstant(isWord) && isWord.value === 0n;
            word = never ? PAD : wordSlot(op === "convert" ? convertWord(ty, irType(target), x) : unaryWord(op, ty, x));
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
            const { failed, code, address } = pointerAddress(slot);
            pointerValue = wordSlot(wrap(address, Number(target.a[0])));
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
          value: ty && !(isConstant(aWord) && aWord.value === 0n) && !(isConstant(B.failed) && B.failed.value !== 0n) ? wordSlot(binaryWord(op, ty, A.word, B.word)) : PAD,
        };
        // The first operand is not a word: only eq and ne compare addresses (Lane::sameAddress).
        let otherCase = { fails: ONE, code: select(A.missing, num(FAULT.noRegister), select(B.missing, num(FAULT.noRegister), num(FAULT.notAWord))), value: PAD };
        if ((op === "eq" || op === "ne") && !(isConstant(aWord) && aWord.value !== 0n)) {
          const left = pointerAddress(A.slot);
          const rightIsWord = kindIs(B.slot, "word");
          const right = isConstant(rightIsWord) && rightIsWord.value !== 0n ? { failed: ZERO, code: ZERO, address: ZERO } : pointerAddress(B.slot);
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
        if (ty) writeIf(and(live, not(fails)), dst, wordSlot(fmaWord(ty, A.word, B.word, C.word)));
        return;
      }
      case "pick": {
        const [, channelAt, index] = s.a;
        const I = wordOperand(operandOf(index));
        const source = context.channel(Number(channelAt));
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
      case "allocate":
      case "free":
      case "advance":
      case "address":
      case "withAddress":
      case "fromAddress":
      case "load":
      case "store":
      case "copy":
      case "fill":
      case "compare":
        lowerMemory(s, live, dst);
        return;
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

  // Memory statements (Lane's allocateStep ... compareStep). Each check in the model's order: a fault is the first
  // check that fails, so each later one is under "every earlier one held".
  const checks = (live, list) => {
    let ok = live;
    for (const [failed, code] of list) {
      faultIf(and(ok, failed), code);
      ok = and(ok, not(failed));
    }
    return ok;
  };
  // Lane::pointerOperand: { failed, code, allocation, offset }.
  const pointerOperand = (o) => {
    const { missing, slot } = operand(operandOf(o));
    const kind = field(slot, "kind");
    return {
      failed: or(missing, ne(kind, num(VALUE.pointer))),
      code: choose([[missing, num(FAULT.noRegister)], [eq(kind, num(VALUE.word)), num(FAULT.notAPointer)]], num(FAULT.noAllocation)),
      allocation: field(slot, "allocation"),
      offset: field(slot, "offset"),
    };
  };
  const pointerSlot = (allocation, offset) => new Map([["kind", num(VALUE.pointer)], ["allocation", allocation], ["offset", offset]]);
  const looseSlot = (address) => new Map([["kind", num(VALUE.loose)], ["word", address]]);
  const MEMORY_FAULTS = { freed: num(FAULT.freed), noAllocation: num(FAULT.noAllocation), readOnly: num(FAULT.readOnly) };
  // Lane::readAt's checks: the allocation is reachable and holds `count` bytes from `offset`.
  const readable = (e, offset, count) => {
    const r = memory.reachable(e, MEMORY_FAULTS);
    return [[r.failed, r.code], [memory.outside(e, offset, count), num(FAULT.outOfBounds)]];
  };
  // Lane::writeAt's checks.
  const writable = (e, offset, count) => {
    const w = memory.writable(e, MEMORY_FAULTS);
    return [[w.failed, w.code], [memory.outside(e, offset, count), num(FAULT.outOfBounds)]];
  };
  // The fault a byte that is not plain gives when read as part of a word (Lane::wordOf, orderBytes).
  const notPlainCode = (byte) => select(eq(byte.kind, num(BYTE.uninit)), num(FAULT.uninitialized), num(FAULT.exposedAddress));
  const isPlain = (byte) => eq(byte.kind, num(BYTE.plain));
  // Ops::bitsOf.
  const bitsOf = (tyValue) => (ctorName(tyValue.c) === "address" ? Number(tyValue.a[0]) * BITS_PER_BYTE : elementBits(irType(tyValue)));
  const bytesFor = (bits) => Math.ceil(bits / BITS_PER_BYTE);

  const lowerMemory = (s, live, dst) => {
    switch (s.kind) {
      case "allocate": {
        // Lane::allocateStep: a new allocation of uninitialized bytes at the top, aligned up.
        const [, size, align] = s.a;
        const S = wordOperand(operandOf(size));
        const A = wordOperand(operandOf(align));
        const go = checks(live, [[S.failed, S.code], [A.failed, A.code]]);
        const [top, used, allocs] = ["top", "used", "allocs"].map(get);
        const base = select(eq(A.word, ZERO), top, times(quotient(add(top, saturating(A.word, ONE)), A.word), A.word));
        memory.setSlot(go, allocs, { base, size: S.word, live: ONE, start: used });
        writeIf(go, dst, pointerSlot(add(num(memory.statics.count), allocs), ZERO));
        put("top", select(go, add(base, S.word), top));
        put("used", select(go, add(used, S.word), used));
        put("allocs", select(go, add(allocs, ONE), allocs));
        return;
      }
      case "free": {
        // Lane::freeStep: only at offset 0, and not a static; the allocation keeps its base and loses its bytes.
        const P = pointerOperand(s.a[0]);
        const e = entry(P.allocation);
        const w = memory.writable(e, MEMORY_FAULTS);
        const go = checks(live, [[P.failed, P.code], [ne(P.offset, ZERO), num(FAULT.outOfBounds)], [w.failed, w.code]]);
        memory.setSlot(go, e.slot, { live: ZERO, size: ZERO });
        return;
      }
      case "advance": {
        // Lane::advanceStep: a pointer or loose address moved by a signed step.
        const [, base, tyValue, delta] = s.a;
        const { missing, slot } = operand(operandOf(base));
        const D = wordOperand(operandOf(delta));
        const integer = ctorName(tyValue.c) === "integer";
        const kind = field(slot, "kind");
        const step = integer ? signedOf(Number(tyValue.a[0]), tyValue.a[1], D.word) : { negative: ZERO, magnitude: ZERO };
        const pointer = eq(kind, num(VALUE.pointer));
        const offset = field(slot, "offset");
        const address = field(slot, "word");
        const go = checks(live, [
          [missing, num(FAULT.noRegister)],
          [D.failed, D.code],
          [integer ? ZERO : ONE, num(FAULT.notAWord)],
          [eq(kind, num(VALUE.word)), num(FAULT.notAPointer)],
          [and(pointer, step.negative, lt(offset, step.magnitude)), num(FAULT.outOfBounds)],
        ]);
        const moved = (from) => select(step.negative, saturating(from, step.magnitude), add(from, step.magnitude));
        writeIf(go, dst, selectSlot(pointer, pointerSlot(field(slot, "allocation"), moved(offset)), looseSlot(moved(address))));
        return;
      }
      case "address": {
        // Lane::addressStep.
        const { missing, slot } = operand(operandOf(s.a[1]));
        const A = pointerAddress(slot);
        const go = checks(live, [[missing, num(FAULT.noRegister)], [kindIs(slot, "word"), num(FAULT.notAPointer)], [A.failed, A.code]]);
        writeIf(go, dst, wordSlot(A.address));
        return;
      }
      case "withAddress": {
        // Lane::withAddressStep: the same allocation at another address when it is not below the allocation's base.
        const [, given, address] = s.a;
        const { missing, slot } = operand(operandOf(given));
        const T = wordOperand(operandOf(address));
        const A = pointerAddress(slot);
        const go = checks(live, [[missing, num(FAULT.noRegister)], [T.failed, T.code], [kindIs(slot, "word"), num(FAULT.notAPointer)], [A.failed, A.code]]);
        const base = saturating(A.address, field(slot, "offset"));
        const inside = and(kindIs(slot, "pointer"), le(base, T.word));
        writeIf(go, dst, selectSlot(inside, pointerSlot(field(slot, "allocation"), saturating(T.word, base)), looseSlot(T.word)));
        return;
      }
      case "fromAddress": {
        const T = wordOperand(operandOf(s.a[1]));
        const go = checks(live, [[T.failed, T.code]]);
        writeIf(go, dst, resolve(T.word));
        return;
      }
      case "load": {
        // Lane::loadStep: read bytesFor(bitsOf ty) bytes, then decode them (Lane::decodeValue).
        const [, tyValue, address] = s.a;
        const P = pointerOperand(address);
        const e = entry(P.allocation);
        const count = bytesFor(bitsOf(tyValue));
        const bytes = Array.from({ length: count }, (_, j) => memory.byteAt(e, P.offset, num(j)));
        const word = wordFromBytes(bytes);
        const firstNotPlain = choose(bytes.map((b) => [not(isPlain(b)), notPlainCode(b)]), ZERO);
        const anyNotPlain = or(ZERO, ...bytes.map((b) => not(isPlain(b))));
        let decoded;
        let decodeChecks;
        if (ctorName(tyValue.c) !== "address") {
          decoded = wordSlot(word);
          decodeChecks = [[anyNotPlain, firstNotPlain]];
        } else if (count === 0) {
          decoded = PAD;
          decodeChecks = [[ONE, num(FAULT.notAPointer)]];
        } else {
          // A plain first byte reads a loose address; a piece reads the pointer every byte is a piece of, in order.
          const [opening] = bytes;
          const pieces = and(...bytes.map((b, j) => and(eq(b.kind, num(BYTE.piece)), eq(b.allocation, opening.allocation), eq(b.offset, opening.offset), eq(b.value, num(j)))));
          const piece = eq(opening.kind, num(BYTE.piece));
          decoded = selectSlot(piece, pointerSlot(opening.allocation, opening.offset), looseSlot(word));
          decodeChecks = [
            [eq(opening.kind, num(BYTE.uninit)), num(FAULT.uninitialized)],
            [and(piece, not(pieces)), num(FAULT.notAPointer)],
            [and(not(piece), anyNotPlain), firstNotPlain],
          ];
        }
        const go = checks(live, [[P.failed, P.code], ...readable(e, P.offset, num(count)), ...decodeChecks]);
        writeIf(go, dst, decoded);
        return;
      }
      case "store": {
        // Lane::storeStep: encode the value (Lane::encodeValue), then write it.
        const [tyValue, address, given] = s.a;
        const P = pointerOperand(address);
        const { missing, slot } = operand(operandOf(given));
        const kind = field(slot, "kind");
        const toAddress = ctorName(tyValue.c) === "address";
        const count = toAddress ? Number(tyValue.a[0]) : bytesFor(bitsOf(tyValue));
        // A word encodes as a word's bytes; an address type takes a loose address's bytes or a pointer's pieces.
        const encodes = toAddress ? ne(kind, num(VALUE.word)) : eq(kind, num(VALUE.word));
        const e = entry(P.allocation);
        const go = checks(live, [[P.failed, P.code], [missing, num(FAULT.noRegister)], [not(encodes), num(FAULT.notAWord)], ...writable(e, P.offset, num(count))]);
        const pointer = eq(kind, num(VALUE.pointer));
        memory.write(go, e, P.offset, num(count), (j, fromLane) => {
          const plain = Memory.plainByte(fromLane(field(slot, "word")), j);
          if (!toAddress) return plain;
          const isPiece = fromLane(pointer);
          // A piece's part: j, below `count` where the write lands, so as wide as count - 1 needs (j's own type is the
          // arena position's).
          return {
            kind: select(isPiece, num(BYTE.piece), num(BYTE.plain)),
            value: select(isPiece, wrap(j, widthFor(count - 1)), plain.value),
            allocation: select(isPiece, fromLane(field(slot, "allocation")), ZERO),
            offset: select(isPiece, fromLane(field(slot, "offset")), ZERO),
          };
        });
        return;
      }
      case "copy": {
        // Lane::copyStep: read `count` bytes from the source, then write them at the target.
        const [target, source, countOperand] = s.a;
        const T = pointerOperand(target);
        const S = pointerOperand(source);
        const N = wordOperand(operandOf(countOperand));
        const from = entry(S.allocation);
        const into = entry(T.allocation);
        const go = checks(live, [[T.failed, T.code], [S.failed, S.code], [N.failed, N.code], ...readable(from, S.offset, N.word), ...writable(into, T.offset, N.word)]);
        memory.write(go, into, T.offset, N.word, (j, fromLane) => memory.byteOnGrid(from, S.offset, j, fromLane));
        return;
      }
      case "fill": {
        // Lane::fillStep: `count` copies of the byte's low eight bits.
        const [target, byte, countOperand] = s.a;
        const T = pointerOperand(target);
        const B = wordOperand(operandOf(byte));
        const N = wordOperand(operandOf(countOperand));
        const into = entry(T.allocation);
        const go = checks(live, [[T.failed, T.code], [B.failed, B.code], [N.failed, N.code], ...writable(into, T.offset, N.word)]);
        memory.write(go, into, T.offset, N.word, (j, fromLane) => ({ kind: num(BYTE.plain), value: wrap(fromLane(B.word), BITS_PER_BYTE) }));
        return;
      }
      case "compare": {
        // Lane::compareStep: the first of `count` byte pairs that are not equal plain bytes decides (orderBytes).
        const [, tyValue, a, b, countOperand] = s.a;
        const L = pointerOperand(a);
        const R = pointerOperand(b);
        const N = wordOperand(operandOf(countOperand));
        const left = entry(L.allocation);
        const right = entry(R.allocation);
        const first = memory.firstDifference(left, L.offset, right, R.offset, N.word);
        const differs = lt(first, N.word);
        const x = memory.byteAt(left, L.offset, first);
        const y = memory.byteAt(right, R.offset, first);
        const go = checks(live, [
          [L.failed, L.code],
          [R.failed, R.code],
          [N.failed, N.code],
          ...readable(left, L.offset, N.word),
          ...readable(right, R.offset, N.word),
          [and(differs, not(isPlain(x))), notPlainCode(x)],
          [and(differs, not(isPlain(y))), notPlainCode(y)],
        ]);
        const order = select(differs, select(lt(x.value, y.value), num((1n << BigInt(bitsOf(tyValue))) - 1n), ONE), ZERO);
        writeIf(go, dst, wordSlot(order));
        return;
      }
    }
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
      case "call":
      case "dispatch": {
        const { selector, candidates, list, result, next, unwind } = callParts(t);
        const values = listItems(list).map((o) => operand(operandOf(o)));
        let go = live;
        let entry;
        if (t.kind === "call") entry = num(t.a[0]);
        else {
          // The selector names a candidate entry block (Lane's candidateAt): past the last is noCandidate.
          const S = wordOperand(operandOf(selector));
          const entries = candidates;
          const inRange = lt(S.word, num(entries.length));
          faultIf(and(live, S.failed), S.code);
          faultIf(and(live, not(S.failed), not(inRange)), num(FAULT.noCandidate));
          entry = choose(entries.map((target, j) => [eq(S.word, num(j)), num(target)]), ZERO);
          go = and(live, not(S.failed), inRange);
        }
        const missing = or(ZERO, ...values.map((v) => v.missing));
        faultIf(and(go, missing), num(FAULT.noRegister));
        const kind = ctorName(unwind.c);
        calls.push([and(go, not(missing)), {
          entry,
          values: values.map((v) => v.slot),
          count: num(values.length),
          result: num(result),
          next: num(next),
          unwind: num(UNWIND[kind]),
          cleanup: kind === "cleanup" ? num(unwind.a[0]) : ZERO,
        }]);
        return;
      }
      case "return":
      case "raise": {
        const { missing, slot } = operand(operandOf(t.a[0]));
        faultIf(and(live, missing), num(FAULT.noRegister));
        const when = and(live, not(missing));
        (t.kind === "return" ? leaves : unwinds).push([when, slot]);
        return;
      }
      case "resumeUnwind": {
        const unwinding = ne(get("raising"), ZERO);
        faultIf(and(live, not(unwinding)), num(FAULT.notUnwinding));
        unwinds.push([and(live, unwinding), slotOf(lanes, RAISING_SLOT)]);
        return;
      }
      case "unreachable":
        faultIf(live, num(FAULT.unreachable));
        return;
    }
    throw new NotLowered(`the terminator ${t.kind}`);
  };

  for (const [b, block] of blocks) {
    const here = p.let(and(on, eq(at, num(b))), length);
    if (isConstant(here) && here.value === 0n) continue;
    for (const s of block.statements) lowerStatement(s, p.let(and(here, running()), length));
    lowerTerminator(block.terminator, p.let(and(here, running()), length));
  }
  // The requests, each lane's own chosen by the flag it holds, left in the lane's request fields (every other lane's
  // kept: the lanes of the functions run before this one in the sweep hold theirs).
  const anyOf = (requests) => or(ZERO, ...requests.map(([when]) => when));
  const leaveRequest = (name, when, term) => put(name, select(when, term, get(name)));
  const slotFrom = (requests) => new Map(SLOT_FIELDS.map((f) => [f, choose(requests.map(([when, slot]) => [when, field(slot, f)]), ZERO)]));
  if (calls.length > 0) {
    const when = p.let(anyOf(calls), length);
    leaveRequest(CALL_ON, when, ONE);
    for (const name of CALL_FIELDS) leaveRequest(callField(name), when, choose(calls.map(([w, call]) => [w, call[name]]), ZERO));
    const arity = Math.max(...calls.map(([, call]) => call.values.length));
    for (let i = 0; i < arity; i += 1) {
      const slot = slotFrom(calls.map(([w, call]) => [w, call.values[i] ?? PAD]));
      for (const f of SLOT_FIELDS) leaveRequest(slotField(callField(registerSlot(i)), f), when, field(slot, f));
    }
  }
  for (const [request, list] of [[LEAVE, leaves], [UNWINDING, unwinds]]) {
    if (list.length === 0) continue;
    const when = p.let(anyOf(list), length);
    leaveRequest(requestOn(request), when, ONE);
    const slot = slotFrom(list);
    for (const f of SLOT_FIELDS) leaveRequest(slotField(requestSlot(request), f), when, field(slot, f));
  }
  return { cell: lanes, memory: memory?.used ? memory : null };
}

/**
 * Run::finishAll over the lanes of `cell` after the sweep's function programs: a running lane that began the sweep
 * (`at`, its block then) past the last block faults noBlock; the calls, returns and unwinds the blocks left as requests
 * change the stacks (Lane::enter, leave, unwindFrames), and the requests are cleared. The frames are the stack columns
 * in `stack` (a cell of stackField names, changed in place).
 *
 * `context`: { length, at (a term), registers, frames (the stack levels laid out: more than any lane's depth can reach
 * in the sweep) }.
 */
export function compileStack(p, k, cell, stack, active, context) {
  const { length, at } = context;
  const lanes = cell;
  const frames = stackFrames(p, stack, { length, levels: context.frames });
  const { get, faultIf, enterIf, leaveIf, unwindIf } = laneEditor(p, lanes, { ...context, stack: frames });
  const isSet = (name) => p.let(ne(get(name), ZERO), length);
  const call = Object.fromEntries(CALL_FIELDS.map((name) => [name, get(callField(name))]));
  call.values = Array.from({ length: context.registers }, (_, i) => slotOf(lanes, callField(registerSlot(i))));
  const calling = isSet(CALL_ON);
  const leaving = isSet(requestOn(LEAVE));
  const unwinding = isSet(requestOn(UNWINDING));
  const leaveSlot = slotOf(lanes, requestSlot(LEAVE));
  const unwindSlot = slotOf(lanes, requestSlot(UNWINDING));
  // Run::finishOne: a running lane whose block is past the last faults noBlock (no function program ran it).
  faultIf(and(active, isLane(lanes), eq(get("status"), num(STATUS.running)), le(num(k.total), at)), num(FAULT.noBlock));
  enterIf(calling, call);
  leaveIf(leaving, leaveSlot);
  unwindIf(unwinding, unwindSlot);
  for (const name of [...lanes.keys()]) if (isRequestField(name)) lanes.set(name, ZERO);
  return { cell: lanes, stack };
}
/** Whether a lane field is a request's (compileBlocks leaves it for compileStack). */
export const isRequestField = (name) => [callField(""), `${LEAVE}.`, `${UNWINDING}.`].some((prefix) => name.startsWith(prefix));

/** A value slot chosen field by field. */
function selectSlot(condition, a, b) {
  const out = new Map();
  for (const f of SLOT_FIELDS) out.set(f, select(condition, field(a, f), field(b, f)));
  return out;
}
