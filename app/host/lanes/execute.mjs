// The host executor: a lane rule (UorXLanes.Rule::Rule) run on a SIMD backend at the backend's own width.
//
// `execute(backend, rule, channels)` gives what `Run::run 0 rule channels` gives (lanes/src/Run.lex.tex), as the same
// model-eval value, so a result compares byte for byte with the reference (reference.mjs). The host converts the
// channels to columns (one per field of a cell, kernel.mjs), and every per-element step, from a kernel's sweep to a
// tree level, is a block program (rule.mjs) the backend runs at its width with the caller's `take`. The host itself
// only routes channels, slices or pads columns to a length, reads back a count or a flag that decides what runs next,
// and converts values in and out.
//
// What a host channel is: { length, columns: Map field -> {type, bytes}, registers, args, replies, frames, extras,
// operations, plain }. `registers` and `args` bound the register and argument slots a cell can use, `replies` the
// register a waiting lane's answer goes to, `frames` the levels of stack a lane can have (its stack is columns too);
// `extras` is the table of lanes' memories (entry 0: none) and
// `operations` the table of effect names the `extra` and `operation` columns index; `plain` says every cell is known to
// be `ok (word w)`, so a tree or a scan may use the IR's own reduce and scan.
//
// Every construct the rule language has is executed here. Within a foldN, lane memory is laid out as arenas
// (memory.mjs) and read back after the sweeps; a construct the executor did not know would throw kernel.mjs's
// NotLowered rather than give different bytes.
import { BYTE_FIELDS, BYTES, TABLE_FIELDS, growProgram, layMemory, powerAtLeast, readMemory } from "./memory.mjs";
import { BITS_PER_BYTE, columnBytes, columnValues, elementBits, elementBytes, typeKey } from "./rule.mjs";
import { ctor, items, list, record } from "./value.mjs";
import { canonicalText } from "./walk.mjs";
import {
  CALL_FIELDS, CALL_ON, CELL, CELLS, FAULT, FAULTS, InputCell, LEAVE, NotLowered, ONE, OUTCOME, OUTCOMES, PAD, Program, RAISING_SLOT, stackField,
  SLOT_FIELDS, STATUS, STATUSES, UNWINDING, callField, isRequestField, requestOn, requestSlot,
  UNWIND, UNWINDS, VALUE, VALUES, VALUE_SLOT, ZERO, frameField, laneEditor, add, affineCell, and, argumentSlot, combine, compileBlocks, compileStack, ctorName, eq, faultCell,
  field, fit, gatherCell, irType, isConstant, isFailure, isLane, isOkWord, isOutcome, kernelFacts, laneIndex, le, letCell,
  lt, not, num, or, outcomeCell, readCell, readKernel, registerSlot, select, selectCell, shiftRight, slotField, slotOf, slotsWritten,
  unsigned, widthFor, widthOf, withoutLanes, wordOrFailure, wordSlot,
} from "./kernel.mjs";

export { NotLowered } from "./kernel.mjs";

const FLAG = unsigned(1);

// ---------------------------------------------------------------------------------------------------------------------
// Host channels.

const emptyTables = () => ({ extras: [null], operations: [] });
/** A channel of `length` pads. */
const padChannel = (length) => ({ length, columns: new Map(), registers: 0, args: 0, replies: 0, frames: 0, ...emptyTables(), plain: true });
/** The channel cut or padded to `length` cells (the cells past its end are pads): bytes only, nothing computed. */
function resize(channel, length) {
  if (channel.length === length) return channel;
  const columns = new Map();
  for (const [name, column] of channel.columns) {
    const size = column.bytes.length / channel.length;
    const bytes = new Uint8Array(length * size);
    bytes.set(column.bytes.subarray(0, Math.min(length, channel.length) * size));
    columns.set(name, { type: column.type, bytes });
  }
  return { ...channel, length, columns };
}
const column = (channels, at) => channels[Number(at)] ?? padChannel(0);
const laneCount = (channels) => channels[0]?.length ?? 0;

// Masks: { length, column }, `column` a column of flags, or null when every lane is active.
const allActive = (length) => ({ length, column: null });
const maskTerm = (p, mask) => (mask.column ? p.input(mask.column, mask.length) : ONE);
/** The mask as Run::laneWorks reads it against `length` cells: cut, or false past its end. */
function maskOver(mask, length) {
  if (mask.length === length) return mask;
  if (!mask.column) return { length, column: { type: FLAG, bytes: Uint8Array.from({ length }, (_, i) => (i < mask.length ? 1 : 0)) } };
  return { length, column: resize({ length: mask.length, columns: new Map([["m", mask.column]]) }, length).columns.get("m") };
}

// ---------------------------------------------------------------------------------------------------------------------
// Programs over cells.

/** Run `p` and give each kept cell (Map field -> kept) as a Map field -> column; `also` reads other kept outputs. */
async function runCells(context, p, cells, also) {
  const read = await p.run(context.backend, context.take);
  if (also) await also(read);
  return cells.map((kept) => {
    const columns = new Map();
    for (const [name, k] of kept) {
      const c = read(k);
      if (c) columns.set(name, c);
    }
    return columns;
  });
}
const keepCell = (p, cell, length) => new Map([...cell].map(([name, term]) => [name, p.keep(term, length)]));
/** A one-element column's value, read back. */
const valueOf = (column) => (column ? columnValues(column.type, column.bytes)[0] : 0n);

/** `cell` where `on`, else a pad: an outcome `ok (word 0)` (only the fields a pad is read by are written). */
function padUnless(on, cell) {
  if (isConstant(on) && on.value !== 0n) return cell;
  const out = new Map(cell);
  for (const name of ["kind", "outcome", slotField(VALUE_SLOT, "kind"), slotField(VALUE_SLOT, "word")]) {
    const term = select(on, field(cell, name), ZERO);
    if (isConstant(term) && term.value === 0n) out.delete(name);
    else out.set(name, term);
  }
  return out;
}
const okWord = (word) => outcomeCell(OUTCOME.ok, { value: wordSlot(word) });
/** Only the outcome fields of a cell. */
const outcomePart = (cell) => new Map([...cell].filter(([name]) => name === "outcome" || name === "fault" || name.startsWith(`${VALUE_SLOT}.`)));

/** The tables of channels merged: each channel's `extra` and `operation` indices moved past the ones before it. */
function adopt(tables, channel, cell) {
  const extraShift = tables.extras.length - 1;
  const operationShift = tables.operations.length;
  tables.extras.push(...channel.extras.slice(1));
  tables.operations.push(...channel.operations);
  const out = new Map(cell);
  if (extraShift > 0 && cell.has("extra")) out.set("extra", select(eq(cell.get("extra"), ZERO), ZERO, add(cell.get("extra"), num(extraShift))));
  if (operationShift > 0 && cell.has("operation")) out.set("operation", add(cell.get("operation"), num(operationShift)));
  return out;
}
const merged = (channels, extra = {}) => ({
  registers: Math.max(0, ...channels.map((c) => c.registers)),
  args: Math.max(0, ...channels.map((c) => c.args)),
  replies: Math.max(0, ...channels.map((c) => c.replies)),
  frames: Math.max(0, ...channels.map((c) => c.frames)),
  plain: false,
  ...extra,
});

// ---------------------------------------------------------------------------------------------------------------------
// The rule's constructors (Run::eval), each on host channels.
//
// A rule nests as deep as the program it came from, so its evaluation keeps its own stack: each constructor is an
// async generator that yields the rule parts it needs evaluated ([rule, mask, channels]) and is resumed with their
// channels, and `evaluate` drives the generators in one loop.

async function evaluate(context, rule, mask, channels) {
  const stack = [steps(context, rule, mask, channels)];
  let given;
  for (;;) {
    const { value, done } = await stack[stack.length - 1].next(given);
    if (!done) {
      stack.push(steps(context, ...value));
      given = undefined;
      continue;
    }
    stack.pop();
    if (stack.length === 0) return value;
    given = value;
  }
}

async function* steps(context, rule, mask, channels) {
  const a = rule.a;
  switch (ctorName(rule.c)) {
    case "columns":
      return items(a[0]).map((at) => column(channels, at));
    case "start":
      return [await start(context, a[0], items(a[1]), mask, channels)];
    case "foldN":
      return [await foldN(context, a[0], a[1], column(channels, a[2]), mask, channels)];
    case "settle":
      return [await settle(context, column(channels, a[0]), mask)];
    case "resume":
      return [await resume(context, column(channels, a[0]), column(channels, a[1]), mask)];
    case "permute":
      return [await permute(context, a[0], a[1], mask, channels)];
    case "scan":
      return [await scan(context, ctorName(a[0].c), a[1], column(channels, a[2]), mask)];
    case "treeFold":
      return [await treeFold(context, ctorName(a[0].c), a[1], column(channels, a[2]), mask)];
    case "firstAdmit": {
      const verdicts = yield [a[0], mask, channels];
      return [await firstAdmit(context, verdicts, mask)];
    }
    case "compose": {
      const middle = yield [a[0], mask, channels];
      const count = laneCount(middle);
      return yield [a[1], count === mask.length ? mask : allActive(count), middle];
    }
    case "parallel": {
      const split = Number(a[0]);
      // Each side runs under the mask Run::maskFor gives its own channels.
      const sides = [channels.slice(0, split), channels.slice(split)];
      const masks = sides.map((side) => (laneCount(side) === mask.length ? mask : allActive(laneCount(side))));
      const left = yield [a[1], masks[0], sides[0]];
      const right = yield [a[2], masks[1], sides[1]];
      return [...left, ...right];
    }
    case "product": {
      const left = yield [a[0], mask, channels];
      const right = yield [a[1], mask, channels];
      return [...left, ...right];
    }
    case "coproduct":
      return yield* coproduct(context, column(channels, a[0]), a[1], a[2], mask, channels);
  }
  throw new Error(`not a Rule::Rule: ${rule.c}`);
}

// Run::startLanes: a lane per active element, its registers the argument channels' values at its index.
async function start(context, kernelValue, args, mask, channels) {
  const k = await readKernel(kernelValue);
  const m = mask.length;
  if (m === 0) return padChannel(0);
  const p = new Program(context);
  const lane = new Map([
    ["kind", num(CELL.lane)],
    ["index", laneIndex(m)],
    ["block", num(k.entry)],
    ["top", num(k.top)],
    ["status", num(STATUS.running)],
    ["count", num(args.length)],
  ]);
  const cells = args.map((at) => {
    const source = channels[Number(at)];
    if (!source) return faultCell("noChannel");
    if (source.length === 0) return faultCell("outOfBounds");
    return source.length === m ? readCell(p, source) : affineCell(p, source, 1, 0);
  });
  cells.forEach((cell, i) => {
    for (const f of SLOT_FIELDS) lane.set(slotField(registerSlot(i), f), field(cell, slotField(VALUE_SLOT, f)));
  });
  // Run::argValues: the first argument that is not an ok value decides; a lane there is notAWord.
  const result = cells.reduceRight((rest, cell) => selectCell(or(isLane(cell), isFailure(cell)), selectCell(isLane(cell), faultCell("notAWord"), outcomePart(cell)), rest), lane);
  const [columns] = await runCells(context, p, [keepCell(p, padUnless(maskTerm(p, mask), result), m)]);
  return { length: m, columns, registers: args.length, args: 0, replies: 0, frames: 0, ...emptyTables(), plain: false };
}

// ---------------------------------------------------------------------------------------------------------------------
// Stable sweep programs. A sweep's block programs depend on their input columns' names and types, so a foldN gives every
// lane field (and every field of its arenas) a column of a fixed width: the width of the field's class, from the
// kernel's own types and bounds, raised to a power of two at least what any value given or made needs, and never
// lowered. A lane field that the kernel does not write and no lane has held anything but zero in is absent: no column is
// passed, so a program has it as the constant zero; the fields present (kept with the kernel) only grow. A function's
// program then repeats until a class or a field it reads or writes changes (a class widens, a field the kernel was not
// seen to write first holds a value, an arena grows); the stack program also changes when the stacks outgrow the
// levels laid out. Levels and arenas grow geometrically.

// A lane field's class, by its last part: a value slot's fields (a register, an argument, a frame's saved register, the
// outcome's value, the raising value), then a lane's or a frame's own (the layout of a cell in kernel.mjs). A slot's word
// has its own slot's class (a frame's saved register its register's): as wide as the kernel can write there (slotsWritten).
const SLOT_CLASSES = { kind: "valueKind", allocation: "address", offset: "address" };
const LANE_CLASSES = {
  kind: "cellKind", outcome: "outcome", fault: "fault", status: "status", raising: "flag", unwind: "unwind", block: "block", next: "block",
  cleanup: "block", count: "register", reply: "register", result: "register", argCount: "argument", depth: "depth", operation: "operation",
  extra: "extra", index: "index", top: "address", allocs: "slots", used: "capacity", entry: "block", on: "flag",
};
const ARENA_CLASSES = { kind: "byteKind", value: "byteValue", allocation: "address", offset: "address" };
const TABLE_CLASSES = { base: "address", size: "address", start: "address", live: "flag" };
// A frame's own fields, before its saved registers.
const FRAME_FIELDS = ["count", "result", "next", "unwind", "cleanup"];
const WORD_FIELD = "word";
const wordClass = (slot) => `${WORD_FIELD} ${slot}`;
const laneClass = (name) => {
  const parts = name.split(".");
  const last = parts[parts.length - 1];
  if (parts.length === 1) return LANE_CLASSES[last] ?? WORD_FIELD;
  if (last === WORD_FIELD) return wordClass(parts[parts.length - 2]);
  return SLOT_CLASSES[last] ?? LANE_CLASSES[last] ?? WORD_FIELD;
};
const enumBits = (names) => widthFor(names.length - 1);
const largestOf = (column) => columnValues(column.type, column.bytes).reduce((a, b) => (a > b ? a : b), 0n);
const holdsAny = (column) => column.bytes.some((b) => b !== 0);
// A value slot's fields that only a pointer (or a loose address) gives anything but zero.
const POINTER_FIELDS = SLOT_FIELDS.filter((f) => f !== WORD_FIELD);

const slotFields = (name) => SLOT_FIELDS.map((f) => slotField(name, f));
const savedFields = (registers, prefix) => Array.from({ length: registers }, (_, i) => slotFields(prefix(registerSlot(i)))).flat();
/** The frame fields a sweep's stack columns can hold, in order: a frame's own, then `registers` saved registers. */
const frameFields = (registers) => [...FRAME_FIELDS, ...savedFields(registers, (r) => r)].map(stackField);
const isStackField = (name) => name.startsWith(stackField(""));
// A frame field of a lane (frameField), as its level and its name, or null for any other field.
const FRAME_PREFIX = frameField("", "").slice(0, -".".length);
const frameOf = (name) => {
  const dot = name.indexOf(".");
  if (!name.startsWith(FRAME_PREFIX) || dot <= FRAME_PREFIX.length) return null;
  const level = Number(name.slice(FRAME_PREFIX.length, dot));
  return Number.isInteger(level) && frameField(level, name.slice(dot + 1)) === name ? { level, name: name.slice(dot + 1) } : null;
};

/** The lane fields a sweep's columns can hold, in order: `registers` registers, `args` arguments (no frames). */
function laneFields({ registers, args }) {
  const slot = slotFields;
  const saved = (prefix) => savedFields(registers, prefix);
  const waiting = ["operation", "reply", "next", "argCount", ...Array.from({ length: args }, (_, j) => slot(argumentSlot(j))).flat()];
  return [
    "kind", "outcome", "fault", ...slot(VALUE_SLOT), "index", "block", "top", "status", "count", ...saved((r) => r), "raising", ...slot(RAISING_SLOT),
    "depth", ...waiting, "extra", "allocs", "used",
    // The requests a sweep's function programs leave for its stack program (kernel.mjs compileBlocks).
    CALL_ON, ...CALL_FIELDS.map(callField), ...saved(callField),
    ...[LEAVE, UNWINDING].flatMap((request) => [requestOn(request), ...slot(requestSlot(request))]),
  ];
}

// Run::foldSweeps: `count` masked sweeps; once no lane runs, the rest change nothing (Run::settledStays). A sweep is a
// program for each function a running lane is in (read from the lanes' columns before it), then the stack program
// (kernel.mjs compileBlocks, compileStack); each program is the same for as long as its function's blocks and the
// fields it reads and writes are, so a function loaded adds its own program and a lane that has finished runs none. A
// stored kernel is read as the lanes reach it: a function is loaded before the sweep that first finds a lane in it. A
// sweep whose arena overflowed runs again from the same lanes, as one does that made a value wider than its field's
// class.
async function foldN(context, countValue, kernelValue, source, mask, channels) {
  const n = source.length;
  if (n === 0 || countValue === 0n) return source;
  const k = await readKernel(kernelValue);
  const operations = [...source.operations];
  const extras = source.extras.slice(1);
  const lanes = { ...source, operations, plain: false };
  // The levels, class widths and fields present a sweep of this kernel has used (kept with the kernel, so later runs
  // start from them).
  const used = (k.sweeps ??= { levels: 0, widths: new Map(), present: new Set() });
  const { widths, present } = used;
  // The classes' widths, raised (never lowered) to powers of two.
  const raise = (c, bits) => {
    const wanted = powerAtLeast(Math.max(bits, widths.get(c) ?? 0));
    if (wanted <= (widths.get(c) ?? 0)) return false;
    widths.set(c, wanted);
    return true;
  };
  const widthOfClass = (c) => {
    raise(c, 1);
    return widths.get(c);
  };
  // A pick writes what its channel holds: a word as wide as the channel's, a pointer if the channel has any.
  const channel = (at) => {
    const columns = channels[at]?.columns ?? new Map();
    const column = columns.get(slotField(VALUE_SLOT, WORD_FIELD));
    return { word: column ? elementBits(column.type) : 0, pointer: POINTER_FIELDS.some((f) => columns.has(slotField(VALUE_SLOT, f))) };
  };
  // The facts of the blocks loaded so far, the lanes' bounds widened to them, and what each value slot can be written
  // with.
  let facts;
  let written;
  const learn = () => {
    facts = kernelFacts(k);
    written = slotsWritten(k, { laneBits: widthFor(n), addressBits: Math.max(widths.get("address") ?? 0, widthFor(k.top)), channel });
    for (const name of facts.operations) if (!operations.includes(name)) operations.push(name);
    lanes.registers = Math.max(lanes.registers, facts.registers);
    lanes.args = Math.max(lanes.args, facts.args);
    lanes.replies = Math.max(lanes.replies, facts.replies);
  };
  const active = maskOver(mask, n);
  // Lane memory, once a lane can have any: laid out as arenas for the sweeps (memory.mjs), read back after them.
  let layout = null;
  const layOut = () => {
    if (layout || !(facts.memory || k.statics.count > 0 || extras.some((e) => items(e.memory).length > 0))) return;
    const extra = lanes.columns.get("extra");
    const at = extra ? columnValues(extra.type, extra.bytes) : new Array(n).fill(0n);
    layout = layMemory(at.map((x) => source.extras[Number(x)]?.memory ?? null), { capacity: k.statics.largest });
    lanes.columns = new Map(lanes.columns);
    for (const name of ["allocs", "used"]) lanes.columns.set(name, layout[name]);
  };
  learn();
  layOut();
  // A sweep runs one block of each lane, so a call deepens a stack by one frame at most: a sweep lays out at least one
  // level more than the deepest stack before it (a power of two of them), and reads the deepest after it.
  let deepest = lanes.frames;
  let levels = used.levels;
  // The lanes' frames as stack columns (kernel.mjs stackFrames), `levels` of them a lane: the frame fields the lanes
  // came with move there once the levels are laid out, and back when the sweeps are done.
  let stack = new Map();
  const given = new Map();
  for (const [name, column] of lanes.columns) {
    const frame = frameOf(name);
    if (!frame) continue;
    if (!given.has(frame.name)) given.set(frame.name, new Map());
    given.get(frame.name).set(frame.level, column);
  }
  lanes.columns = new Map([...lanes.columns].filter(([name]) => !frameOf(name)));

  const zeros = new Map();
  const zeroColumn = (key, type, length) => {
    const at = `${key} ${elementBits(type)} ${length}`;
    if (!zeros.has(at)) zeros.set(at, { type, bytes: new Uint8Array(length * elementBytes(type)) });
    return zeros.get(at);
  };
  const parts = () => [
    { key: "lane", get: () => lanes.columns, set: (c) => (lanes.columns = c), classOf: laneClass, length: n, names: laneFields({ registers: lanes.registers, args: lanes.args }), sparse: true, owns: (name) => !isStackField(name) },
    { key: "stack", get: () => stack, set: (c) => (stack = c), classOf: laneClass, length: n * levels, names: frameFields(lanes.registers), sparse: true, owns: isStackField },
    ...(layout
      ? [
          { key: "table", get: () => layout.table, set: (c) => (layout.table = c), classOf: (f) => TABLE_CLASSES[f], length: n * layout.slots, names: TABLE_FIELDS },
          { key: "arena", get: () => layout.arena, set: (c) => (layout.arena = c), classOf: (f) => ARENA_CLASSES[f], length: n * layout.capacity, names: BYTE_FIELDS },
        ]
      : []),
  ];
  // Every part's columns as its fields at their classes' widths: a column typed wider than its class is read back to
  // widen the class if a value needs it, then each column is written at its class's width (a missing one is zeros). A
  // lane field absent (expect below) has no column.
  const shape = () => {
    raise("cellKind", enumBits(CELLS));
    raise("outcome", enumBits(OUTCOMES));
    raise("fault", enumBits(FAULTS));
    raise("status", enumBits(STATUSES));
    raise("valueKind", enumBits(VALUES));
    raise("unwind", enumBits(UNWINDS));
    raise("byteKind", enumBits(BYTES));
    raise("byteValue", BITS_PER_BYTE);
    for (const c of ["flag", "extra", "index"]) raise(c, 1);
    raise("block", widthFor(k.total));
    raise("register", widthFor(lanes.registers));
    raise("argument", widthFor(lanes.args));
    raise("depth", widthFor(levels));
    raise("operation", widthFor(operations.length));
    raise(WORD_FIELD, facts.wordBits);
    raise("address", widthFor(k.top));
    for (const [slot, bits] of written.bits) raise(wordClass(slot), bits);
    raise("slots", widthFor(layout?.slots ?? 0));
    raise("capacity", widthFor(layout?.capacity ?? 0));
    for (const part of parts())
      for (const [name, column] of part.get()) {
        const c = part.classOf(name) ?? WORD_FIELD;
        if (elementBits(column.type) > widthOfClass(c)) raise(c, widthFor(largestOf(column)));
      }
    for (const part of parts()) {
      const columns = part.get();
      const out = new Map();
      const named = new Set(part.names);
      const others = part.sparse ? [...present].filter(part.owns) : [...columns.keys()];
      const names = [...(part.sparse ? part.names.filter((name) => present.has(name)) : part.names), ...others.filter((name) => !named.has(name))];
      for (const name of names) {
        const type = unsigned(widthOfClass(part.classOf(name) ?? WORD_FIELD));
        const column = columns.get(name);
        if (!column) out.set(name, zeroColumn(`${part.key} ${name}`, type, part.length));
        else if (elementBits(column.type) === elementBits(type) && column.bytes.length === part.length * elementBytes(type)) out.set(name, column);
        else {
          // At the class's width, and as long as the part (the stack grows by levels, each one more lane's length).
          const values = columnValues(column.type, column.bytes);
          out.set(name, { type, bytes: columnBytes(type, [...values, ...new Array(part.length - values.length).fill(0n)]) });
        }
      }
      part.set(out);
    }
  };
  // The lane fields present: those a column has held a value in, and those the kernel is expected to write (the lane's
  // own, a frame's for every level laid out, a slot's word where the kernel writes one, a pointer's fields where it can
  // write a pointer). A register's fields come with the frames' saved copies of them, and a pointer's fields together.
  const expect = () => {
    for (const [name, column] of [...lanes.columns, ...stack]) if (!present.has(name) && holdsAny(column)) present.add(name);
    const calls = facts.calls || lanes.frames > 0;
    const own = ["kind", "outcome", "fault", "index", "block", "top", "status", "count", ...(calls ? ["depth"] : []), ...(layout ? ["extra", "allocs", "used"] : [])];
    if (facts.operations.length > 0) own.push("operation", "reply", "next", "argCount");
    if (written.bits.has(RAISING_SLOT) || written.pointers.has(RAISING_SLOT)) own.push("raising", requestOn(UNWINDING));
    own.push(requestOn(LEAVE));
    if (calls) own.push(CALL_ON, ...CALL_FIELDS.map(callField));
    for (const name of own) present.add(name);
    const fields = new Map();
    const mark = (slot, names) => fields.set(slot, new Set([...(fields.get(slot) ?? []), ...names]));
    for (const [slot, bits] of written.bits) if (bits > 0) mark(slot, [WORD_FIELD]);
    for (const slot of written.pointers) mark(slot, POINTER_FIELDS);
    for (const name of present) {
      const parts = name.split(".");
      const last = parts[parts.length - 1];
      if (parts.length > 1 && SLOT_FIELDS.includes(last)) mark(parts[parts.length - 2], last === WORD_FIELD ? [WORD_FIELD] : POINTER_FIELDS);
    }
    const registers = new Set(Array.from({ length: lanes.registers }, (_, i) => registerSlot(i)));
    for (const [slot, names] of fields)
      for (const f of names) {
        present.add(slotField(slot, f));
        // A return's value and an unwind's travel as requests; so do a call's arguments, to the callee's registers.
        if (slot === VALUE_SLOT) present.add(slotField(requestSlot(LEAVE), f));
        if (slot === RAISING_SLOT) present.add(slotField(requestSlot(UNWINDING), f));
        if (calls && registers.has(slot)) present.add(slotField(callField(slot), f));
        if (calls && registers.has(slot)) present.add(stackField(slotField(slot, f)));
      }
    if (calls) for (const f of FRAME_FIELDS) present.add(stackField(f));
  };
  const lay = () => {
    const needed = deepest + (facts.calls ? 1 : 0);
    if (needed > levels) levels = powerAtLeast(needed);
    used.levels = levels;
    // The frames the lanes came with, as stack columns: level L's at L lanes' length on.
    for (const [name, byLevel] of given) {
      const values = Array.from({ length: levels }, (_, L) => (byLevel.has(L) ? columnValues(byLevel.get(L).type, byLevel.get(L).bytes) : new Array(n).fill(0n))).flat();
      const type = unsigned(Math.max(...[...byLevel.values()].map((column) => elementBits(column.type))));
      stack.set(stackField(name), { type, bytes: columnBytes(type, values) });
    }
    given.clear();
    expect();
    shape();
  };
  lay();

  // Which function each lane that runs this sweep began in (by its block), read from the lanes' columns: the sweep runs
  // the program of each such function, then the stack program if a lane made a request or stands at no block.
  const ranges = () => [...k.loaded].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const rangeOf = (sorted, block) => {
    let low = 0;
    let high = sorted.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const [first, end] = sorted[middle];
      if (block < first) high = middle - 1;
      else if (block >= end) low = middle + 1;
      else return sorted[middle];
    }
    return null;
  };
  const valuesOf = (name) => {
    const column = lanes.columns.get(name);
    return column ? columnValues(column.type, column.bytes) : new Array(n).fill(0n);
  };
  const activeAt = active.column ? columnValues(active.column.type, active.column.bytes) : new Array(n).fill(1n);
  const anyHeld = (names) => names.some((name) => lanes.columns.has(name) && holdsAny(lanes.columns.get(name)));
  const REQUESTS = [CALL_ON, requestOn(LEAVE), requestOn(UNWINDING)];

  // The sweep's programs, kept with the kernel, each with what it was built from: the sweep's bounds, the fields it read
  // (and their types, or that they had no column), the channels it picks from, the arenas if it reads them, and the
  // classes' widths it wrote at. One is run again while all of that is still so: a sweep then builds, prints and
  // hashes no program.
  const programs = (used.programs ??= new Map());
  const STACK = "stack";
  const typed = (columns) => [...columns].map(([name, column]) => `${name}:${typeKey(column.type)}`).join(",");
  const typeOrNone = (column) => (column ? typeKey(column.type) : null);
  const boundsOf = (kind, at) =>
    canonicalText({
      n,
      registers: lanes.registers,
      // Only the stack program lays out the levels.
      levels: kind === STACK ? levels : null,
      operations: operations.length,
      at: typeKey(at.type),
      mask: Boolean(active.column),
      memory: Boolean(layout),
    });
  const channelOf = (c) => (c ? `${c.length} ${typed(c.columns)}` : null);
  const arenasOf = () => `${layout.slots} ${layout.capacity} ${typed(layout.table)} ${typed(layout.arena)}`;
  const holds = (entry, kind, at) =>
    entry.bounds === boundsOf(kind, at) &&
    [...entry.fields].every(([name, type]) => typeOrNone(lanes.columns.get(name)) === type) &&
    [...entry.frames].every(([name, type]) => typeOrNone(stack.get(name)) === type) &&
    [...entry.channels].every(([i, channel]) => channelOf(channels[i]) === channel) &&
    (entry.arenas === null || entry.arenas === arenasOf()) &&
    [...entry.widths].every(([c, bits]) => widths.get(c) === bits);
  // The sweep's columns now as a program is built from them, each a column object of its own (one column held under
  // two names is two), and where each comes from: a program run again reads the same field of the columns then.
  const viewOf = (at) => {
    const sources = new Map();
    const own = (column, source) => {
      const copy = { type: column.type, bytes: column.bytes };
      sources.set(copy, source);
      return copy;
    };
    const named = (columns, source) => new Map([...columns].map(([name, column]) => [name, own(column, source(name))]));
    for (const part of ["table", "arena"]) k.statics[part]?.forEach((column) => sources.set(column, { fixed: column }));
    return {
      sources,
      at: own(at, { at: true }),
      active: active.column ? { ...active, column: own(active.column, { mask: true }) } : active,
      lanes: named(lanes.columns, (name) => ({ lane: name })),
      stack: named(stack, (name) => ({ frame: name })),
      layout: layout && { ...layout, table: named(layout.table, (name) => ({ part: "table", name })), arena: named(layout.arena, (name) => ({ part: "arena", name })) },
      // The channels, each one a pick reads noted.
      picked: new Set(),
      channels: channels.map((c, i) => c && { ...c, columns: named(c.columns, (name) => ({ channel: i, name })) }),
    };
  };
  const columnOf = (source, at) => {
    if (source.fixed) return source.fixed;
    if (source.at) return at;
    if (source.mask) return active.column;
    if (source.lane) return lanes.columns.get(source.lane);
    if (source.frame) return stack.get(source.frame);
    if (source.part) return layout[source.part].get(source.name);
    return channels[source.channel].columns.get(source.name);
  };

  // A program of the sweep, built: its lane outputs (and the arenas', if it has memory) at their classes' widths;
  // null when an output is a constant wider than its class (`widened`: the sweep runs again from its first lanes).
  let widened = false;
  const build = (p, { cell, memory, frames }, view, kind, at) => {
    const wide = [];
    const written = new Map();
    const most = (term, length) => (isConstant(term) ? { constant: term.value } : p.keep(p.reduce("max", term.type, term, length), 1));
    const fitted = (terms, classOf, length) =>
      new Map(
        [...terms].map(([name, term]) => {
          const c = classOf(name) ?? WORD_FIELD;
          const bits = widthOfClass(c);
          written.set(c, bits);
          if (isConstant(term)) widened = raise(c, widthFor(term.value)) || widened;
          else if (widthOf(term) > bits) wide.push([c, most(term, length)]);
          return [name, fit(term, bits)];
        }),
      );
    const lane = keepCell(p, fitted(cell, laneClass, n), n);
    const kept = frames && keepCell(p, fitted(frames, laneClass, n * levels), n * levels);
    const tables = memory
      ? {
          table: keepCell(p, fitted(memory.table, (f) => TABLE_CLASSES[f], n * layout.slots), n * layout.slots),
          arena: keepCell(p, fitted(memory.arena, (f) => ARENA_CLASSES[f], n * layout.capacity), n * layout.capacity),
        }
      : null;
    if (widened) return null;
    // A kept column passed through is the input it reads, named by where that comes from.
    const { sources } = view;
    const sourceOf = (column) => {
      if (!sources.has(column)) throw new Error("a sweep program reads a column the sweep does not hold");
      return sources.get(column);
    };
    const named = (kept) => new Map([...kept].map(([name, k]) => [name, k.column ? { source: sourceOf(k.column) } : k]));
    const inputs = new Map([...p.sources].filter(([, column]) => !p.own.has(column)).map(([name, column]) => [name, sourceOf(column)]));
    return {
      p,
      lane: named(lane),
      stack: kept ? named(kept) : null,
      tables: tables && { table: named(tables.table), arena: named(tables.arena) },
      wide,
      inputs,
      bounds: boundsOf(kind, at),
      fields: new Map([...cell.asked].map(([name, column]) => [name, typeOrNone(column)])),
      frames: new Map(frames ? [...frames.asked].map(([name, column]) => [name, typeOrNone(column)]) : []),
      channels: new Map([...view.picked].map((i) => [i, channelOf(channels[i])])),
      arenas: memory ? arenasOf() : null,
      widths: written,
    };
  };
  // Run a built program on the sweep's columns now, its outputs merged into the lanes (and arenas).
  const runBuilt = async (entry, at) => {
    const { p, lane, stack: stackKept, tables, wide, inputs } = entry;
    p.reuse(new Map([...inputs].map(([name, source]) => [name, columnOf(source, at)])));
    const read = await p.run(context.backend, context.take);
    p.operands = new Map();
    const value = (k) => (k.source ? columnOf(k.source, at) : read(k));
    for (const [c, k] of wide) widened = raise(c, widthFor(k.constant !== undefined ? k.constant : valueOf(value(k)))) || widened;
    const merged = (columns, kept) => {
      const out = new Map(columns);
      for (const [name, k] of kept) {
        const column = value(k);
        if (column) out.set(name, column);
        else out.delete(name);
      }
      return out;
    };
    lanes.columns = merged(lanes.columns, lane);
    if (stackKept) stack = merged(stack, stackKept);
    if (tables) layout = { ...layout, table: merged(layout.table, tables.table), arena: merged(layout.arena, tables.arena) };
  };
  // A program of the sweep, from the kept ones or built by `make(p, view)` (which gives { cell, memory, frames }: the
  // lane cell, the memory if it reads any, the stack cell if it has one), then run.
  const runProgram = async (kind, at, make) => {
    if (!programs.has(kind)) programs.set(kind, []);
    let entry = programs.get(kind).find((kept) => holds(kept, kind, at));
    if (!entry) {
      const p = new Program(context);
      const view = viewOf(at);
      entry = build(p, make(p, view), view, kind, at);
      if (!entry) return;
      programs.get(kind).push(entry);
    }
    await runBuilt(entry, at);
  };

  for (let sweep = 0n; sweep < countValue; sweep += 1n) {
    const before = { columns: lanes.columns, stack, layout };
    const again = () => {
      lanes.columns = before.columns;
      stack = before.stack;
      layout = before.layout;
      sweep -= 1n;
    };
    // The functions the running lanes began the sweep in; one not loaded yet is loaded first.
    const [kinds, statuses, blocks] = ["kind", "status", "block"].map(valuesOf);
    const sorted = ranges();
    const occupied = new Map();
    let running = false;
    let noBlock = false;
    let unloaded = null;
    for (let i = 0; i < n; i += 1) {
      if (activeAt[i] === 0n || kinds[i] !== BigInt(CELL.lane) || statuses[i] !== BigInt(STATUS.running)) continue;
      running = true;
      if (blocks[i] >= k.total) noBlock = true;
      else {
        const range = rangeOf(sorted, blocks[i]);
        if (range) occupied.set(range[0], range);
        else unloaded ??= blocks[i];
      }
    }
    if (!running) break;
    if (unloaded !== null) {
      await k.reach(unloaded);
      learn();
      layOut();
      lay();
      sweep -= 1n;
      continue;
    }
    // Each program reads the block every lane began the sweep at, whatever the programs before it changed.
    const block = lanes.columns.get("block") ?? zeroColumn("lane block", unsigned(widthOfClass(laneClass("block"))), n);
    const at = { type: block.type, bytes: block.bytes };
    widened = false;
    for (const range of [...occupied.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      await runProgram(`blocks ${range[0]}`, at, (p, view) =>
        compileBlocks(p, k, new InputCell(p, view.lanes, n), maskTerm(p, view.active), {
          length: n,
          range,
          at: p.input(view.at, n),
          channel: (i) => (view.picked.add(i), view.channels[i]),
          registers: lanes.registers,
          operationIndex: (name) => operations.indexOf(name),
          memory: layout ? { layout: view.layout, statics: k.statics } : null,
        }),
      );
      if (widened) break;
    }
    if (!widened && (noBlock || anyHeld(REQUESTS))) {
      await runProgram(STACK, at, (p, view) => {
        const bounds = { length: n, at: p.input(view.at, n), registers: lanes.registers, frames: levels };
        const { cell, stack: frames } = compileStack(p, k, new InputCell(p, view.lanes, n), new InputCell(p, view.stack, n * levels), maskTerm(p, view.active), bounds);
        return { cell, memory: null, frames };
      });
    }
    if (widened) {
      // A value wider than its class: widen it and run the sweep again from the same lanes.
      again();
      shape();
      continue;
    }
    const largest = (name) => valuesOf(name).reduce((a, b) => (a > b ? a : b), 0n);
    if (layout && (largest("allocs") > BigInt(layout.slots) || largest("used") > BigInt(layout.capacity))) {
      // An arena overflowed: lay it out larger and run the sweep again from the same lanes.
      const [allocs, used] = [largest("allocs"), largest("used")];
      again();
      layout = await grow(context, layout, n, powerAtLeast(Number(allocs)), powerAtLeast(Number(used)));
      shape();
      continue;
    }
    deepest = Math.max(deepest, Number(largest("depth")));
    lanes.frames = deepest;
    lay();
  }
  // The requests are the sweep's own; the frames go back to the lanes' frame fields, a level each.
  lanes.columns = new Map([...lanes.columns].filter(([name]) => !isRequestField(name)));
  for (const [name, column] of stack) {
    const bytes = n * elementBytes(column.type);
    for (let level = 0; level < deepest; level += 1) {
      const part = { type: column.type, bytes: column.bytes.subarray(level * bytes, (level + 1) * bytes) };
      if (holdsAny(part)) lanes.columns.set(frameField(level, name.slice(stackField("").length)), part);
    }
  }
  if (layout) {
    // The memories back to the model's lists, a lane with any holding its index in the table of extras.
    const allocs = lanes.columns.get("allocs");
    const q = context.qualifier;
    const memories = readMemory(layout, allocs, n, {
      byte: (kind, b) => (kind === "plain" ? ctor(`${q}Byte.plain`, b.value) : kind === "piece" ? ctor(`${q}Byte.piece`, b.allocation, b.offset, b.value) : ctor(`${q}Byte.uninit`)),
      allocation: (base, bytes, live) => record({ base, bytes: list(bytes), live }),
    });
    lanes.extras = [null];
    const extraAt = memories.map((m) => {
      if (m.length === 0) return 0n;
      lanes.extras.push({ memory: list(m) });
      return BigInt(lanes.extras.length - 1);
    });
    lanes.columns = new Map(lanes.columns);
    lanes.columns.delete("allocs");
    lanes.columns.delete("used");
    const type = unsigned(widthFor(BigInt(lanes.extras.length)));
    lanes.columns.set("extra", { type, bytes: columnBytes(type, extraAt) });
  }
  return lanes;
}

/** The arenas laid out at `slots` and `capacity`, their contents moved on the backend. */
async function grow(context, layout, n, slots, capacity) {
  slots = Math.max(slots, layout.slots);
  capacity = Math.max(capacity, layout.capacity);
  const p = new Program(context);
  const kept = growProgram(p, layout, n, slots, capacity);
  const read = await p.run(context.backend, context.take);
  const columns = (m, old) => (m ? new Map([...m].map(([f, k]) => [f, read(k)]).filter(([, c]) => c)) : old);
  return { ...layout, slots, capacity, table: columns(kept.table, layout.table), arena: columns(kept.arena, layout.arena) };
}

// Run::settleColumn: a finished lane becomes its outcome.
async function settle(context, source, mask) {
  const m = mask.length;
  if (m === 0) return padChannel(0);
  const p = new Program(context);
  const c = readCell(p, resize(source, m));
  const done = and(isLane(c), eq(field(c, "status"), num(STATUS.done)));
  const cell = new Map(c);
  cell.set("kind", select(done, num(CELL.outcome), field(c, "kind")));
  const [columns] = await runCells(context, p, [keepCell(p, padUnless(maskTerm(p, mask), cell), m)]);
  return { ...source, length: m, columns, plain: false };
}

// Run::resumeColumn: answer each waiting lane with its reply (Lane::answer, answerRaised, answerFaulted); every
// other cell stays as it is.
async function resume(context, source, replies, mask) {
  const m = mask.length;
  if (m === 0) return padChannel(0);
  const p = new Program(context);
  const c = readCell(p, resize(source, m));
  const y = readCell(p, resize(replies, m));
  const on = maskTerm(p, mask);
  const waiting = p.let(and(on, isLane(c), lt(laneIndex(m), num(replies.length)), isOutcome(y), eq(field(c, "status"), num(STATUS.waiting))), m);
  const outcome = field(y, "outcome");
  const registers = Math.max(source.registers, source.replies);
  const cell = new Map(c);
  const lane = laneEditor(p, cell, { length: m, registers, frames: source.frames });
  const reply = slotOf(y, VALUE_SLOT);
  // Lane::answer: resume at `next`, the reply in register `reply`.
  const answer = p.let(and(waiting, eq(outcome, num(OUTCOME.ok))), m);
  const at = field(c, "reply");
  lane.put("block", select(answer, field(c, "next"), field(c, "block")));
  lane.put("status", select(answer, num(STATUS.running), field(c, "status")));
  for (let r = 0; r < registers; r += 1) lane.writeIf(and(answer, eq(at, num(r))), r, reply);
  // Lane::answerRaised: running again, the lane unwinds its frames with the reply.
  const raised = p.let(and(waiting, eq(outcome, num(OUTCOME.raised))), m);
  lane.put("status", select(raised, num(STATUS.running), lane.get("status")));
  lane.unwindIf(raised, reply);
  // Lane::answerFaulted.
  lane.faultIf(and(waiting, eq(outcome, num(OUTCOME.faulted))), field(y, "fault"));
  const [columns] = await runCells(context, p, [keepCell(p, padUnless(on, cell), m)]);
  return { ...source, length: m, columns, registers, plain: false };
}

// Run::pickWorks: element i reads the source at an affine index, or at the word another channel holds at i.
async function permute(context, sourceAt, map, mask, channels) {
  const m = mask.length;
  const source = channels[Number(sourceAt)];
  if (m === 0) return padChannel(0);
  const p = new Program(context);
  const from = (index) => {
    if (!source) return faultCell("noChannel");
    if (source.length === 0) return faultCell("outOfBounds");
    return index();
  };
  let cell;
  if (ctorName(map.c) === "affine") {
    const [scale, shift] = map.a;
    cell = from(() => affineCell(p, source, scale, shift));
  } else {
    const indices = channels[Number(map.a[0])];
    if (!indices) cell = faultCell("noChannel");
    else if (indices.length === 0) cell = faultCell("outOfBounds");
    else {
      const { word, failed, failure } = wordOrFailure(indices.length === m ? readCell(p, indices) : affineCell(p, indices, 1, 0));
      cell = selectCell(failed, failure, from(() => gatherCell(p, source, p.let(word, m))));
    }
  }
  const [columns] = await runCells(context, p, [keepCell(p, padUnless(maskTerm(p, mask), cell), m)]);
  const tables = source ? { extras: source.extras, operations: source.operations } : emptyTables();
  return { length: m, columns, ...merged(source ? [source] : []), ...tables };
}

// The value word of a plain channel, if the IR's own reduce and scan may combine it by `op` on `ty`.
function plainWord(p, channel, ty) {
  const type = irType(ty);
  if (!channel.plain || !type) return null;
  const word = readCell(p, channel).get(slotField(VALUE_SLOT, "word")) ?? ZERO;
  return widthOf(word) <= elementBits(type) ? { word, type } : null;
}
/** Run::height: the levels of the tree over `count` elements. */
const height = (count) => {
  let h = 0;
  while (2 ** h < count) h += 1;
  return h;
};
const affineTerms = (p, cell, scale, offset) => new Map([...cell].map(([name, term]) => [name, p.affine(term, scale, offset)]));
const gatherTerms = (p, cell, index) => new Map([...cell].map(([name, term]) => [name, p.gathered(term, index)]));

// Run::scanColumn: element i (active) is the fold from the right of the perfect runs that make up 0..i.
async function scan(context, op, ty, source, mask) {
  const m = mask.length;
  const n = source.length;
  if (m === 0) return padChannel(0);
  const p = new Program(context);
  const on = maskTerm(p, mask);
  const plain = m === n ? plainWord(p, source, ty) : null;
  if (plain) {
    const word = p.scan(op, plain.type, plain.word, n);
    const [columns] = await runCells(context, p, [keepCell(p, padUnless(on, okWord(word)), m)]);
    return { ...padChannel(m), columns };
  }
  // The levels of Run::levelsUp: level j holds floor(n / 2^j) nodes, each two nodes of the level below.
  const levels = [letCell(p, withoutLanes(readCell(p, source)), n)];
  const sizes = [n];
  const h = height(n);
  for (let j = 1; j <= h; j += 1) {
    sizes.push(Math.floor(sizes[j - 1] / 2));
    if (sizes[j] === 0) break;
    const below = levels[j - 1];
    levels.push(letCell(p, combine(affineTerms(p, below, 2, 0), affineTerms(p, below, 2, 1), op, ty), sizes[j]));
  }
  // Run::runNodes: from the top level down, take a node wherever its span still fits in i + 1 elements.
  const count = p.let(add(laneIndex(m), ONE), m);
  let begin = ZERO;
  const taken = [];
  for (let j = h; j >= 0; j -= 1) {
    const span = num(2n ** BigInt(j));
    const take = p.let(le(add(begin, span), count), m);
    const node = p.let(shiftRight(begin, j), m);
    taken[j] = { take, node };
    begin = p.let(select(take, add(begin, span), begin), m);
  }
  // Run::foldRight over the taken nodes, smallest last: fold from the bottom level up.
  let acc = PAD;
  let started = ZERO;
  for (let j = 0; j <= h; j += 1) {
    const { take, node } = taken[j];
    const size = sizes[j] ?? 0;
    const at = size === 0 ? faultCell("outOfBounds") : selectCell(lt(node, num(size)), gatherTerms(p, levels[j], node), faultCell("outOfBounds"));
    acc = letCell(p, selectCell(take, selectCell(started, combine(at, acc, op, ty), at), acc), m);
    started = p.let(or(started, take), m);
  }
  // Element 0 is the first cell itself, lane or not.
  const first = n > 0 && source.columns.has("kind") ? selectCell(eq(laneIndex(m), ZERO), affineCell(p, source, 0, 0), acc) : acc;
  const [columns] = await runCells(context, p, [keepCell(p, padUnless(on, first), m)]);
  return { ...source, length: m, columns, plain: false };
}

// Run::activeCells: the active cells in order, gathered by a binary search of the mask's running count.
async function activeCells(context, source, mask) {
  const k = Math.min(mask.length, source.length);
  if (!mask.column) return resize(source, k);
  if (k === 0) return padChannel(0);
  const flags = maskOver(mask, k);
  const counting = unsigned(widthFor(k));
  const a = new Program(context);
  const flag = a.input(flags.column, k);
  const prefix = a.keep(a.scan("add", counting, flag, k), k);
  const total = a.keep(a.reduce("add", counting, flag, k), 1);
  const readA = await a.run(context.backend, context.take);
  const c = Number(valueOf(readA(total)));
  if (c === 0) return { ...padChannel(0), extras: source.extras, operations: source.operations };
  const b = new Program(context);
  const running = b.input(readA(prefix), k);
  const wanted = b.let(add(laneIndex(c), ONE), c);
  let low = ZERO;
  let high = num(k - 1);
  for (let step = 0; step < widthFor(k); step += 1) {
    const middle = b.let(shiftRight(add(low, high), 1), c);
    const enough = b.let(le(wanted, b.gathered(running, middle)), c);
    high = b.let(select(enough, middle, high), c);
    low = b.let(select(enough, low, add(middle, ONE)), c);
  }
  const [columns] = await runCells(context, b, [keepCell(b, gatherCell(b, source, low), c)]);
  return { ...source, length: c, columns };
}

// Run::treeColumn over Run::activeCells: the left-balanced tree, level by level, the odd last node carried up.
async function treeFold(context, op, ty, source, mask) {
  const cells = await activeCells(context, source, mask);
  const c = cells.length;
  if (c <= 1) return cells;
  const p = new Program(context);
  const plain = plainWord(p, cells, ty);
  if (plain) {
    const [columns] = await runCells(context, p, [keepCell(p, okWord(p.reduce(op, plain.type, plain.word, c)), 1)]);
    return { ...padChannel(1), columns };
  }
  let level = letCell(p, withoutLanes(readCell(p, cells)), c);
  for (let size = c; size > 1; ) {
    const next = Math.ceil(size / 2);
    const left = affineTerms(p, level, 2, 0);
    const pair = combine(left, affineTerms(p, level, 2, 1), op, ty);
    const node = size % 2 === 0 ? pair : selectCell(eq(laneIndex(next), num(next - 1)), left, pair);
    level = letCell(p, node, next);
    size = next;
  }
  const [columns] = await runCells(context, p, [keepCell(p, level, 1)]);
  return { ...padChannel(1), columns, plain: false };
}

// Run::firstAdmit: the earliest admitted index, or the lane count. The earliest-combine is associative (it keeps the
// first cell that is not `ok count`), so every tree over the admissions gives the minimum position of one, which the
// backend's reduce finds.
async function firstAdmit(context, verdicts, mask) {
  const m = mask.length;
  if (m === 0) return padChannel(1);
  const first = verdicts[0] ?? padChannel(0);
  const p = new Program(context);
  const lane = laneIndex(m);
  const v = readCell(p, resize(first, m));
  const { word, failed, failure } = wordOrFailure(v);
  const counted = and(maskTerm(p, mask), lt(lane, num(first.length)));
  const admitted = letCell(p, selectCell(counted, selectCell(failed, failure, okWord(select(eq(word, ZERO), num(m), lane))), okWord(num(m))), m);
  const exhausted = and(isOkWord(admitted), eq(field(admitted, slotField(VALUE_SLOT, "word")), num(m)));
  const position = p.reduce("min", unsigned(widthFor(m)), select(exhausted, num(m), lane), m);
  const cell = selectCell(eq(position, num(m)), okWord(num(m)), gatherTerms(p, admitted, position));
  const [columns] = await runCells(context, p, [keepCell(p, cell, 1)]);
  return { ...padChannel(1), columns, plain: false };
}

// Run::eval's coproduct: each arm masked by the tag, the outputs chosen lane by lane (Run::chooseChannels). The arms
// are yielded to `evaluate`, as `steps` yields a rule's parts.
async function* coproduct(context, tags, leftRule, rightRule, mask, channels) {
  const m = mask.length;
  const t = tags.length;
  let masks = [allActive(0), allActive(0)].map(() => ({ length: m, column: { type: FLAG, bytes: new Uint8Array(m) } }));
  if (m > 0) {
    const p = new Program(context);
    const tag = readCell(p, resize(tags, m));
    const usable = and(maskTerm(p, mask), lt(laneIndex(m), num(t)), isOkWord(tag));
    const zero = eq(field(tag, slotField(VALUE_SLOT, "word")), ZERO);
    const kept = [and(usable, zero), and(usable, not(zero))].map((flag) => p.keep(flag, m));
    const read = await p.run(context.backend, context.take);
    masks = kept.map((k, i) => ({ length: m, column: read(k) ?? masks[i].column }));
  }
  const left = yield [leftRule, masks[0], channels];
  const right = yield [rightRule, masks[1], channels];
  const out = [];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const l = resize(left[i] ?? padChannel(0), t);
    const r = resize(right[i] ?? padChannel(0), t);
    if (t === 0) {
      out.push(padChannel(0));
      continue;
    }
    const p = new Program(context);
    const tables = emptyTables();
    const lc = adopt(tables, l, readCell(p, l));
    const rc = adopt(tables, r, readCell(p, r));
    const { word, failed, failure } = wordOrFailure(readCell(p, tags));
    const cell = selectCell(failed, failure, selectCell(eq(word, ZERO), lc, rc));
    const [columns] = await runCells(context, p, [keepCell(p, cell, t)]);
    out.push({ length: t, columns, ...merged([l, r]), ...tables });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Conversion between the model's channels (List (List Cell)) and host channels.

const optionNone = () => ctor("Option.none");
const optionSome = (v) => ctor("Option.some", v);

/** Module qualification of the rule's constructors (`Rule::` in `Rule::Rule.start`), for the values given back. */
const qualifierOf = (rule) => rule.c.slice(0, rule.c.lastIndexOf("::") + "::".length);

function toHost(channelValue) {
  const cells = items(channelValue);
  const values = new Map();
  const set = (name, i, v) => {
    if (v === 0n) return;
    if (!values.has(name)) values.set(name, new Array(cells.length).fill(0n));
    values.get(name)[i] = v;
  };
  const setSlot = (slot, i, value) => {
    const kind = ctorName(value.c);
    set(slotField(slot, "kind"), i, VALUE[kind]);
    if (kind === "word" || kind === "loose") set(slotField(slot, "word"), i, value.a[0]);
    else {
      set(slotField(slot, "allocation"), i, value.a[0]);
      set(slotField(slot, "offset"), i, value.a[1]);
    }
  };
  const setOutcome = (i, outcome) => {
    const kind = ctorName(outcome.c);
    set("outcome", i, OUTCOME[kind]);
    if (kind === "faulted") set("fault", i, FAULT[ctorName(outcome.a[0].c)]);
    else setSlot(VALUE_SLOT, i, outcome.a[0]);
  };
  const channel = { length: cells.length, registers: 0, args: 0, replies: 0, frames: 0, ...emptyTables(), plain: true };
  cells.forEach((cell, i) => {
    if (ctorName(cell.c) === "outcome") {
      const outcome = cell.a[0];
      if (ctorName(outcome.c) !== "ok" || ctorName(outcome.a[0].c) !== "word") channel.plain = false;
      setOutcome(i, outcome);
      return;
    }
    channel.plain = false;
    const state = cell.a[0].fields;
    set("kind", i, CELL.lane);
    set("index", i, state.index);
    set("block", i, state.block);
    set("top", i, state.top);
    const registers = items(state.registers);
    set("count", i, BigInt(registers.length));
    channel.registers = Math.max(channel.registers, registers.length);
    registers.forEach((r, j) => setSlot(registerSlot(j), i, r));
    // The stack, its top first, as levels counted from the bottom.
    const frames = items(state.stack);
    set("depth", i, BigInt(frames.length));
    channel.frames = Math.max(channel.frames, frames.length);
    frames.forEach((frame, j) => {
      const level = frames.length - 1 - j;
      const saved = items(frame.fields.registers);
      channel.registers = Math.max(channel.registers, saved.length);
      set(frameField(level, "count"), i, BigInt(saved.length));
      saved.forEach((r, s) => setSlot(frameField(level, registerSlot(s)), i, r));
      set(frameField(level, "result"), i, frame.fields.result);
      set(frameField(level, "next"), i, frame.fields.next);
      const unwind = ctorName(frame.fields.unwind.c);
      set(frameField(level, "unwind"), i, UNWIND[unwind]);
      if (unwind === "cleanup") set(frameField(level, "cleanup"), i, frame.fields.unwind.a[0]);
    });
    if (items(state.memory).length > 0) {
      set("extra", i, BigInt(channel.extras.length));
      channel.extras.push({ memory: state.memory });
    }
    if (ctorName(state.raising.c) === "some") {
      set("raising", i, 1n);
      setSlot(RAISING_SLOT, i, state.raising.a[0]);
    }
    const status = ctorName(state.status.c);
    set("status", i, STATUS[status]);
    if (status === "done") setOutcome(i, state.status.a[0]);
    if (status === "waiting") {
      const [operation, args, result, next] = state.status.a;
      if (!channel.operations.includes(operation)) channel.operations.push(operation);
      set("operation", i, BigInt(channel.operations.indexOf(operation)));
      const values = items(args);
      set("argCount", i, BigInt(values.length));
      channel.args = Math.max(channel.args, values.length);
      values.forEach((v, j) => setSlot(argumentSlot(j), i, v));
      set("reply", i, result);
      channel.replies = Math.max(channel.replies, Number(result) + 1);
      set("next", i, next);
    }
  });
  channel.columns = new Map();
  for (const [name, vs] of values) {
    const type = unsigned(widthFor(vs.reduce((a, b) => (a > b ? a : b), 0n)));
    channel.columns.set(name, { type, bytes: columnBytes(type, vs) });
  }
  return channel;
}

function fromHost(channel, q) {
  const n = channel.length;
  const columns = new Map([...channel.columns].map(([name, c]) => [name, columnValues(c.type, c.bytes)]));
  const at = (name, i) => columns.get(name)?.[i] ?? 0n;
  const named = (type, names, i, f) => ctor(`${q}${type}.${names[Number(at(f, i))]}`);
  const value = (slot, i) => {
    const kind = VALUES[Number(at(slotField(slot, "kind"), i))];
    if (kind === "pointer") return ctor(`${q}Value.pointer`, at(slotField(slot, "allocation"), i), at(slotField(slot, "offset"), i));
    return ctor(`${q}Value.${kind}`, at(slotField(slot, "word"), i));
  };
  const outcome = (i) => {
    const kind = OUTCOMES[Number(at("outcome", i))];
    return ctor(`${q}Outcome.${kind}`, kind === "faulted" ? named("Fault", FAULTS, i, "fault") : value(VALUE_SLOT, i));
  };
  const cells = [];
  for (let i = 0; i < n; i += 1) {
    if (CELLS[Number(at("kind", i))] === "outcome") {
      cells.push(ctor(`${q}Cell.outcome`, outcome(i)));
      continue;
    }
    const status = STATUSES[Number(at("status", i))];
    let statusValue;
    if (status === "running") statusValue = ctor(`${q}Status.running`);
    else if (status === "done") statusValue = ctor(`${q}Status.done`, outcome(i));
    else {
      const args = Array.from({ length: Number(at("argCount", i)) }, (_, j) => value(argumentSlot(j), i));
      statusValue = ctor(`${q}Status.waiting`, channel.operations[Number(at("operation", i))], list(args), at("reply", i), at("next", i));
    }
    const extra = channel.extras[Number(at("extra", i))];
    const frame = (level) => {
      const name = (part) => frameField(level, part);
      const saved = Array.from({ length: Number(at(name("count"), i)) }, (_, s) => value(name(registerSlot(s)), i));
      const unwind = UNWINDS[Number(at(name("unwind"), i))];
      const unwindValue = unwind === "cleanup" ? ctor(`${q}Unwind.cleanup`, at(name("cleanup"), i)) : ctor(`${q}Unwind.${unwind}`);
      return { fields: { registers: list(saved), result: at(name("result"), i), next: at(name("next"), i), unwind: unwindValue } };
    };
    const depth = Number(at("depth", i));
    cells.push(
      ctor(`${q}Cell.lane`, {
        fields: {
          index: at("index", i),
          block: at("block", i),
          registers: list(Array.from({ length: Number(at("count", i)) }, (_, j) => value(registerSlot(j), i))),
          stack: list(Array.from({ length: depth }, (_, j) => frame(depth - 1 - j))),
          memory: extra ? extra.memory : list([]),
          top: at("top", i),
          raising: at("raising", i) !== 0n ? optionSome(value(RAISING_SLOT, i)) : optionNone(),
          status: statusValue,
        },
      }),
    );
  }
  return list(cells);
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Run `rule` on `channels` (model-eval values: a Rule::Rule and a List (List Cell)) on `backend` at its width: the
 * value `Run::run 0 rule channels` is. `take` (n -> how many of n elements a strip takes) is passed to every block
 * program; by default the backend's own. A backend that runs the `gather` index map says so with `gather: true`.
 */
export async function execute(backend, rule, channels, { take } = {}) {
  const context = { backend, take, gather: backend.gather === true, qualifier: qualifierOf(rule) };
  const host = items(channels).map(toHost);
  const out = await evaluate(context, rule, allActive(laneCount(host)), host);
  return list(out.map((c) => fromHost(c, qualifierOf(rule))));
}
