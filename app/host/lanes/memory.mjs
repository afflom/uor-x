// Lane memory as columns: the arenas a kernel's sweep reads and writes on the backend.
//
// The model keeps a lane's memory as a list of `Allocation {base, bytes, live}` (lanes/src/Lane.lex.tex), after the
// kernel's read-only statics. Here, for the n lanes of a sweep:
//   * the allocation table, n*S entries (S slots a lane, a power of two): slot s of lane l at l*S + s, with its base
//     address, its size in bytes, whether it is live, and where its bytes start in the lane's region;
//   * the byte arena, n*C bytes (C a power of two): lane l's region at l*C, its allocations' bytes one after another;
//     each byte is a kind (BYTES), its value (a plain byte, or a pointer piece's part) and a piece's allocation and
//     offset;
//   * per lane, in the cell: `allocs` (allocations made) and `used` (bytes of the region taken);
//   * the statics: their own table and arena, the same for every lane.
// A statement that writes bytes is a new arena: every byte position reads its lane's write (a gather by the position's
// lane) and keeps its old value unless the write covers it, so the backend runs it at its width like any other column.
// A search over a lane's slots or bytes (the first allocation holding an address, the first byte two ranges differ in)
// is a minimum over the lane's aligned block, a tree of pairwise minima.
//
// Between rules a lane's memory is the model's own list (execute.mjs keeps it in the channel's table of extras); a
// foldN lays it out here (`layMemory`) and reads it back (`readMemory`).
import { BITS_PER_BYTE, columnBytes, columnValues } from "./rule.mjs";
import {
  ONE, ZERO, add, and, bitLength, bitOr, choose, eq, isConstant, laneIndex, le, lt, ne, not, num, or, saturating,
  select, shiftRight, times, unsigned, widthFor, widthOf, wrap,
} from "./words.mjs";

// Byte kinds, uninitialized first so a region of zeros is uninitialized (Lane::uninitBytes).
export const BYTES = Object.freeze(["uninit", "plain", "piece"]);
export const BYTE = Object.fromEntries(BYTES.map((name, at) => [name, BigInt(at)]));
export const BYTE_FIELDS = Object.freeze(["kind", "value", "allocation", "offset"]);
export const TABLE_FIELDS = Object.freeze(["base", "size", "live", "start"]);
// Lane::nullAddress and Lane::firstAddress.
const NULL_ADDRESS = 0n;
const FIRST_ADDRESS = NULL_ADDRESS + 1n;

const ctorName = (c) => c.slice(c.lastIndexOf(".") + 1);
const listItems = (v) => {
  const out = [];
  for (let at = v; ctorName(at.c) === "cons"; at = at.a[1]) out.push(at.a[0]);
  return out;
};
/** The smallest power of two at least `n` (and at least 1). */
export const powerAtLeast = (n) => {
  let p = 1;
  while (p < n) p *= 2;
  return p;
};
const log2 = (power) => bitLength(power) - 1;
const alignUp = (at, align) => (align === 0n ? at : ((at + align - 1n) / align) * align);

/** A byte's fields: { kind, value, allocation, offset } as bigints. */
function byteFields(byte) {
  switch (ctorName(byte.c)) {
    case "plain":
      return { kind: BYTE.plain, value: byte.a[0], allocation: 0n, offset: 0n };
    case "piece":
      return { kind: BYTE.piece, value: byte.a[2], allocation: byte.a[0], offset: byte.a[1] };
    case "uninit":
      return { kind: BYTE.uninit, value: 0n, allocation: 0n, offset: 0n };
  }
  throw new Error(`not a Rule::Byte: ${byte.c}`);
}
const columnOf = (values) => {
  const type = unsigned(widthFor(values.reduce((a, b) => (a > b ? a : b), 0n)));
  return { type, bytes: columnBytes(type, values) };
};

/** Lane::placeStatics: the kernel's statics, laid out from the first address; their table and arena. */
export function placeStatics(statics) {
  const entries = [];
  const bytes = [];
  let top = FIRST_ADDRESS;
  for (const s of statics) {
    const base = alignUp(top, s.fields.align);
    const content = listItems(s.fields.bytes);
    entries.push({ base, size: BigInt(content.length), start: BigInt(bytes.length) });
    bytes.push(...content.map(byteFields));
    top = base + BigInt(content.length);
  }
  return {
    count: entries.length,
    top,
    entries,
    largest: Math.max(0, ...entries.map((e) => Number(e.size))),
    table: new Map(TABLE_FIELDS.filter((f) => f !== "live").map((f) => [f, columnOf(entries.map((e) => e[f]))])),
    arena: new Map(BYTE_FIELDS.map((f) => [f, columnOf(bytes.map((b) => b[f]))])),
    length: { table: entries.length, arena: bytes.length },
  };
}

/**
 * The lanes' memories (an array, per lane, of model Allocation lists or null) as arenas of `slots` and `capacity`
 * (each a power of two, at least what the memories need). Gives { slots, capacity, table, arena, allocs, used }:
 * columns, the last two a lane each.
 */
export function layMemory(memories, { slots = 1, capacity = 1 } = {}) {
  const lanes = memories.map((m) => (m ? listItems(m) : []));
  const used = lanes.map((allocations) => allocations.reduce((sum, a) => sum + listItems(a.fields.bytes).length, 0));
  slots = powerAtLeast(Math.max(slots, ...lanes.map((a) => a.length)));
  capacity = powerAtLeast(Math.max(capacity, ...used));
  const n = lanes.length;
  const table = Object.fromEntries(TABLE_FIELDS.map((f) => [f, new Array(n * slots).fill(0n)]));
  const arena = Object.fromEntries(BYTE_FIELDS.map((f) => [f, new Array(n * capacity).fill(0n)]));
  lanes.forEach((allocations, l) => {
    let start = 0;
    allocations.forEach((a, s) => {
      const content = listItems(a.fields.bytes);
      const at = l * slots + s;
      table.base[at] = a.fields.base;
      table.size[at] = BigInt(content.length);
      table.live[at] = a.fields.live ? 1n : 0n;
      table.start[at] = BigInt(start);
      content.forEach((byte, j) => {
        const fields = byteFields(byte);
        for (const f of BYTE_FIELDS) arena[f][l * capacity + start + j] = fields[f];
      });
      start += content.length;
    });
  });
  return {
    slots,
    capacity,
    table: new Map(TABLE_FIELDS.map((f) => [f, columnOf(table[f])])),
    arena: new Map(BYTE_FIELDS.map((f) => [f, columnOf(arena[f])])),
    allocs: columnOf(lanes.map((a) => BigInt(a.length))),
    used: columnOf(used.map(BigInt)),
  };
}

/** The lanes' memories read back from arenas: per lane, the model's Allocation list (as `make` builds values). */
export function readMemory(layout, allocsColumn, n, make) {
  const values = (column, count) => (column ? columnValues(column.type, column.bytes) : new Array(count).fill(0n));
  const table = Object.fromEntries(TABLE_FIELDS.map((f) => [f, values(layout.table.get(f), n * layout.slots)]));
  const arena = Object.fromEntries(BYTE_FIELDS.map((f) => [f, values(layout.arena.get(f), n * layout.capacity)]));
  const allocs = values(allocsColumn, n);
  return Array.from({ length: n }, (_, l) =>
    Array.from({ length: Number(allocs[l]) }, (_, s) => {
      const at = l * layout.slots + s;
      const start = l * layout.capacity + Number(table.start[at]);
      const bytes = Array.from({ length: Number(table.size[at]) }, (_, j) => {
        const b = Object.fromEntries(BYTE_FIELDS.map((f) => [f, arena[f][start + j]]));
        return make.byte(BYTES[Number(b.kind)], b);
      });
      return make.allocation(table.base[at], bytes, table.live[at] !== 0n);
    }),
  );
}

/** The same arenas at a larger slot count or capacity: a gather program (the host runs it on the backend). */
export function growProgram(p, layout, n, slots, capacity) {
  const regrow = (columns, from, to, fields) => {
    const out = new Map();
    const length = n * to;
    const position = laneIndex(length);
    const owner = p.let(shiftRight(position, log2(to)), length);
    const within = wrap(position, log2(to));
    const index = p.let(add(times(owner, num(from)), within), length);
    for (const f of fields) {
      const column = columns.get(f);
      if (!column) continue;
      const old = p.input(column, n * from);
      out.set(f, p.keep(select(lt(within, num(from)), p.gathered(old, index), ZERO), length));
    }
    return out;
  };
  return {
    table: slots === layout.slots ? null : regrow(layout.table, layout.slots, slots, TABLE_FIELDS),
    arena: capacity === layout.capacity ? null : regrow(layout.arena, layout.capacity, capacity, BYTE_FIELDS),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Memory in a sweep.

/**
 * The lanes' memory inside one sweep program. `get` reads the lane fields as the sweep has them; `layout` the
 * arenas' host columns; `statics` from placeStatics.
 */
export class Memory {
  constructor(p, { n, layout, statics, get }) {
    Object.assign(this, { p, n, statics, get });
    this.slots = layout.slots;
    this.capacity = layout.capacity;
    this.lane = laneIndex(n);
    // The tables and arenas are a program's inputs once read (a program that never reads the memory has none of them).
    const input = (columns, f, length) => (columns.get(f) && length > 0 ? p.input(columns.get(f), length) : ZERO);
    this.made = {};
    this.parts = {
      table: () => new Map(TABLE_FIELDS.map((f) => [f, layout.table.get(f) ? p.input(layout.table.get(f), n * this.slots) : ZERO])),
      arena: () => new Map(BYTE_FIELDS.map((f) => [f, layout.arena.get(f) ? p.input(layout.arena.get(f), n * this.capacity) : ZERO])),
      staticTable: () => new Map(["base", "size", "start"].map((f) => [f, input(statics.table, f, statics.length.table)])),
      staticArena: () => new Map(BYTE_FIELDS.map((f) => [f, input(statics.arena, f, statics.length.arena)])),
    };
  }
  part(name) {
    this.made[name] ??= this.parts[name]();
    return this.made[name];
  }
  get table() {
    return this.part("table");
  }
  get arena() {
    return this.part("arena");
  }
  get staticTable() {
    return this.part("staticTable");
  }
  get staticArena() {
    return this.part("staticArena");
  }
  /** Whether the program reads (or writes) the lanes' tables or arenas. */
  get used() {
    return this.made.table !== undefined || this.made.arena !== undefined;
  }
  get staticCount() {
    return num(this.statics.count);
  }
  /** A per-lane term as a column of the lanes, for gathers. */
  laneColumn(term) {
    return this.p.let(term, this.n);
  }
  /** The table entry of allocation index `a`: Lane::allocationIn and allocationAt in fields. */
  entry(a) {
    const { p, n } = this;
    const isStatic = lt(a, this.staticCount);
    const slot = saturating(a, this.staticCount);
    const exists = lt(slot, this.get("allocs"));
    const laneAt = this.laneColumn(add(times(this.lane, num(this.slots)), wrap(slot, widthFor(this.slots * n))));
    const staticAt = this.statics.count > 0 ? this.laneColumn(wrap(a, widthFor(this.statics.count))) : ZERO;
    const field = (f) => select(isStatic, f === "live" ? ONE : p.gathered(this.staticTable.get(f), staticAt), p.gathered(this.table.get(f), laneAt));
    const fields = Object.fromEntries(TABLE_FIELDS.map((f) => [f, p.let(field(f), n)]));
    return { isStatic, slot, present: or(isStatic, exists), ...fields };
  }
  /** Lane::allocationAt's fault as { failed, code } (codes from `faults`). */
  reachable(e, faults) {
    return { failed: or(not(e.present), eq(e.live, ZERO)), code: select(e.present, faults.freed, faults.noAllocation) };
  }
  /** Lane::writable then allocationAt: a static is read-only. */
  writable(e, faults) {
    const r = this.reachable(e, faults);
    return { failed: or(e.isStatic, r.failed), code: select(e.isStatic, faults.readOnly, r.code) };
  }
  /** Lane::readBytes's bounds: `count` bytes from `offset` lie in the allocation (no bytes always do). */
  outside(e, offset, count) {
    return and(ne(count, ZERO), lt(e.size, add(offset, count)));
  }
  /** The byte `j` bytes past `offset` in entry `e` (per lane). */
  byteAt(e, offset, j) {
    const { p } = this;
    const at = add(add(e.start, offset), j);
    const laneAt = this.laneColumn(add(times(this.lane, num(this.capacity)), wrap(at, widthFor(this.capacity * this.n))));
    const staticAt = this.statics.length.arena > 0 ? this.laneColumn(wrap(at, widthFor(this.statics.length.arena))) : ZERO;
    return Object.fromEntries(BYTE_FIELDS.map((f) => [f, select(e.isStatic, p.gathered(this.staticArena.get(f), staticAt), p.gathered(this.arena.get(f), laneAt))]));
  }

  /**
   * Write bytes: in each lane where `when` holds, the `count` bytes from `offset` in entry `e` become `byte(j, fromLane)`
   * for j = 0, 1, ...; `fromLane(term)` reads a per-lane term at the byte's lane, and `byte` gives { kind, value,
   * allocation, offset } terms over the arena.
   */
  write(when, e, offset, count, byte) {
    if (isConstant(when) && when.value === 0n) return;
    const { p, capacity } = this;
    const { length, within, fromLane } = this.grid(capacity);
    const low = fromLane(add(e.start, offset));
    const hit = p.let(and(fromLane(when), le(low, within), lt(within, add(low, fromLane(count)))), length);
    const written = byte(p.let(saturating(within, low), length), fromLane);
    for (const f of BYTE_FIELDS) this.arena.set(f, p.let(select(hit, written[f] ?? ZERO, this.arena.get(f)), length));
  }
  /** Set table fields of slot `slot` in lanes where `when` holds: { field: term }. */
  setSlot(when, slot, fields) {
    if (isConstant(when) && when.value === 0n) return;
    const { p, slots } = this;
    const { length, within, fromLane } = this.grid(slots);
    const hit = p.let(and(fromLane(when), eq(within, fromLane(slot))), length);
    for (const [f, term] of Object.entries(fields)) this.table.set(f, p.let(select(hit, fromLane(term), this.table.get(f)), length));
  }
  /**
   * The first position in each lane's aligned block of `block` positions (of `length` = n*block) whose flag holds:
   * a tree of pairwise minima over the block. Gives a per-lane term, `block` where none does.
   */
  firstIn(flag, block, length) {
    const { p } = this;
    const within = wrap(laneIndex(length), log2(block));
    let level = p.let(select(flag, within, num(block)), length);
    for (let size = length; size > this.n; size /= 2) {
      const left = p.affine(level, 2, 0);
      const right = p.affine(level, 2, 1);
      level = p.let(select(lt(right, left), right, left), size / 2);
    }
    return level;
  }
  /**
   * On a grid of the lane's arena (`fromLane` its per-lane reader), the byte `j` (a grid term) bytes past `offset` in
   * entry `e`: a static's from the statics' arena, else from the lane's region.
   */
  byteOnGrid(e, offset, j, fromLane) {
    const { p, capacity } = this;
    const { length, owner } = this.grid(capacity);
    const at = add(fromLane(add(e.start, offset)), j);
    const laneAt = p.let(add(times(owner, num(capacity)), wrap(at, log2(capacity))), length);
    const staticLength = this.statics.length.arena;
    const staticAt = staticLength > 0 ? p.let(wrap(at, widthFor(staticLength)), length) : ZERO;
    const isStatic = fromLane(e.isStatic);
    return Object.fromEntries(BYTE_FIELDS.map((f) => [f, select(isStatic, p.gathered(this.staticArena.get(f), staticAt), p.gathered(this.arena.get(f), laneAt))]));
  }
  /**
   * Lane::orderBytes's position: per lane, the first j below `count` where the bytes of `left` and `right` (entries,
   * from their offsets) are not the same plain byte; the capacity where there is none.
   */
  firstDifference(left, leftOffset, right, rightOffset, count) {
    const { p, capacity } = this;
    const { length, within, fromLane } = this.grid(capacity);
    const x = this.byteOnGrid(left, leftOffset, within, fromLane);
    const y = this.byteOnGrid(right, rightOffset, within, fromLane);
    const plain = num(BYTE.plain);
    const same = and(eq(x.kind, plain), eq(y.kind, plain), eq(x.value, y.value));
    return this.firstIn(p.let(and(lt(within, fromLane(count)), not(same)), length), capacity, length);
  }
  /** Per-lane terms at each byte position of the arena grid: { owner, within, fromLane }. */
  grid(block) {
    const { p, n } = this;
    const length = n * block;
    const position = laneIndex(length);
    const owner = p.let(shiftRight(position, log2(block)), length);
    return { length, owner, within: wrap(position, log2(block)), fromLane: (term) => (isConstant(term) ? term : p.gathered(this.laneColumn(term), owner)) };
  }

  /**
   * Lane::containing over the statics then the lane's allocations: the first live allocation holding `address`
   * (inside: below its end; else: at its end). Gives { found, allocation, offset }.
   */
  containing(address, inside) {
    const holds = (base, size) => and(le(base, address), inside ? lt(address, add(base, size)) : eq(address, add(base, size)));
    // The statics, in order: constants, so a chain of selects.
    const staticCases = this.statics.entries.map((s, i) => [holds(num(s.base), num(s.size)), i]);
    const staticFound = or(...staticCases.map(([h]) => h));
    const staticIndex = choose(staticCases.map(([h, i]) => [h, num(i)]), ZERO);
    const staticBase = choose(this.statics.entries.map((s, i) => [eq(staticIndex, num(i)), num(s.base)]), ZERO);
    // The lane's allocations: the first slot of its block that holds the address.
    const { p, n, slots } = this;
    const { length, within, fromLane } = this.grid(slots);
    const base = this.table.get("base");
    const end = add(base, this.table.get("size"));
    const at = fromLane(address);
    const flag = p.let(and(lt(within, fromLane(this.get("allocs"))), ne(this.table.get("live"), ZERO), le(base, at), inside ? lt(at, end) : eq(at, end)), length);
    const first = this.firstIn(flag, slots, length);
    const laneFound = lt(first, num(slots));
    const laneAt = this.laneColumn(add(times(this.lane, num(slots)), wrap(first, widthFor(slots * n))));
    const laneBase = p.gathered(this.table.get("base"), laneAt);
    return {
      found: or(staticFound, laneFound),
      allocation: select(staticFound, staticIndex, add(first, this.staticCount)),
      offset: saturating(address, select(staticFound, staticBase, laneBase)),
    };
  }
  /** Lane::resolve: an address as a value slot (a pointer into the allocation holding it, else a loose address). */
  resolve(address, VALUE) {
    const inside = this.containing(address, true);
    const end = this.containing(address, false);
    const pointer = (c) => new Map([["kind", num(VALUE.pointer)], ["allocation", c.allocation], ["offset", c.offset]]);
    const loose = new Map([["kind", num(VALUE.loose)], ["word", address]]);
    const pick = (c, rest) => new Map([...new Set([...rest.keys(), "kind", "allocation", "offset", "word"])].map((f) => [f, select(c.found, pointer(c).get(f) ?? ZERO, rest.get(f) ?? ZERO)]));
    // The statics then the lane inside, then the statics then the lane at the end.
    return pick(inside, pick(end, loose));
  }

  /** The bytes of a word (Lane::wordBytes): byte j of `word` as a plain byte. */
  static plainByte(word, j) {
    return { kind: num(BYTE.plain), value: wrap(shiftRightBy(word, times(j, num(BITS_PER_BYTE))), BITS_PER_BYTE) };
  }
}

/** word >> k at the word's width (k a term). */
function shiftRightBy(word, k) {
  if (isConstant(k) && k.value === 0n) return word;
  const bits = Math.max(widthOf(word), widthOf(k));
  const type = unsigned(bits);
  // A shift by the word's width or more leaves nothing; the backend takes shift amounts modulo the width.
  const shifted = { type, expr: { binary: { op: "shr", type, left: word.expr, right: k.expr } } };
  return select(lt(k, num(widthOf(word))), shifted, ZERO);
}

/** The word bytes j = 0..count-1 make, little-endian (Lane::wordOf, without its faults). */
export function wordFromBytes(bytes) {
  return bytes.reduce((word, b, j) => (j === 0 ? b.value : bitOr(word, placed(b.value, j))), ZERO);
}
// Byte j's value moved to its place, exactly: as wide as the value's own type plus the shift, since a byte read from an
// arena column may be typed wider than a byte.
function placed(value, j) {
  const type = unsigned(widthOf(value) + j * BITS_PER_BYTE);
  if (isConstant(value)) return num(value.value << BigInt(j * BITS_PER_BYTE));
  return { type, expr: { binary: { op: "shl", type, left: value.expr, right: num(j * BITS_PER_BYTE).expr } } };
}
