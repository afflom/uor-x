// Memory channels (docs/completeness.md B3): a channel is one typed column held contiguously in an arena, at an
// offset that is a multiple of the host's unit (host/blocks/host.mjs), its length rounded up to the unit. The padding
// is zero and lies outside κ, which is the κ of the content alone (host/blocks/content.mjs), so the same channel set
// has the same κ at every unit. Rules read and write a channel whole, through typed-array views of its content: there
// is no per-element object and no gather or scatter.
import { kappa } from "prism-code";
import { byteWidth, LITTLE_ENDIAN, unsignedView } from "./content.mjs";

// The WebAssembly core spec fixes a memory page at 64 KiB; a WebAssembly.Memory grows by whole pages.
const WASM_PAGE_BYTES = 64 * 1024;

const isVariable = (type) => type.variable === true;
const roundUp = (n, unit) => Math.ceil(n / unit) * unit;
function checkUnit(unit) {
  if (!Number.isInteger(unit) || unit <= 0) throw new Error(`an alignment unit is a whole number of bytes, not ${unit}`);
  return unit;
}

/** The content bytes of a fixed column of `type` holding `count` elements. */
const contentLength = (type, count) => count * byteWidth(type.bits);

/** One typed column in an arena: its content is the first `contentLength` bytes at `offset`; the rest is padding. */
export class Channel {
  constructor(arena, type, count, offset, byteLength) {
    this.arena = arena;
    this.type = type;
    this.count = count;
    this.offset = offset;
    this.byteLength = byteLength;
    this.contentLength = contentLength(type, count);
  }
  /** The content as bytes: a view into the arena, made afresh since a growing memory replaces its buffer. */
  bytes() {
    return new Uint8Array(this.arena.buffer, this.offset, this.contentLength);
  }
  /** The content, for content.mjs manifestOf, which reads a column's `content`. */
  get content() {
    return this.bytes();
  }
  /** The channel's κ: the κ of its content, never of its padding. */
  kappa() {
    return kappa(this.bytes());
  }
  /**
   * The content as a typed array whose elements are the channel's elements: by default the unsigned view of its
   * width (8, 16, 32 or 64 bits), or `View` (Float64Array, Int32Array and so on) when its element is exactly the
   * channel's width. Multi-byte views need a little-endian host, since content is little-endian, and an offset that
   * is a multiple of the element size, which an arena's unit gives whenever it is one.
   */
  view(View = unsignedView(this.type.bits)) {
    const width = byteWidth(this.type.bits);
    if (!View || View.BYTES_PER_ELEMENT !== width) throw new Error(`no typed array views ${this.type.bits}-bit elements; use bytes()`);
    if (width > 1 && !LITTLE_ENDIAN) throw new Error("a typed-array view of little-endian content needs a little-endian host");
    if (this.offset % width !== 0) throw new Error(`a channel at ${this.offset} is not aligned for ${width}-byte elements`);
    return new View(this.arena.buffer, this.offset, this.count);
  }
}

/**
 * Where each column of `columns` lies at `unit`, in name order from `start` (default 0): {byteLength, channels:
 * {name: {offset, byteLength, contentLength}}}, a variable column as {ends, data}, each part laid like a column.
 * A column is {type, count} for a fixed type; a variable one needs its parts (content.mjs `column`).
 */
export function layoutChannels(columns, unit, start = 0) {
  checkUnit(unit);
  let at = roundUp(start, unit);
  const lay = (type, count) => {
    const length = contentLength(type, count);
    const place = { offset: at, byteLength: roundUp(length, unit), contentLength: length };
    at += place.byteLength;
    return place;
  };
  const channels = {};
  // Name order is the manifest's (canonicalJson sorts keys by code unit, as Array.prototype.sort does).
  for (const name of Object.keys(columns).sort()) {
    const col = columns[name];
    channels[name] = isVariable(col.type)
      ? { ends: lay(col.ends.type, col.ends.count), data: lay(col.data.type, col.data.count) }
      : lay(col.type, col.count);
  }
  return { byteLength: at, channels };
}

/**
 * Storage for channels: an ArrayBuffer (its own, grown as needed, or one given, grown only if resizable) or a
 * WebAssembly.Memory, grown by whole pages. Offsets count from the start of the buffer, which an engine aligns at
 * least to its largest typed-array element, so a unit offset is aligned in memory too.
 */
export class Arena {
  constructor(unit, { memory = null, start = 0 } = {}) {
    this.unit = checkUnit(unit);
    this.memory = memory;
    this.own = memory === null ? new ArrayBuffer(0) : null;
    this.next = roundUp(start, unit);
  }
  get buffer() {
    if (this.own) return this.own;
    return this.memory instanceof ArrayBuffer ? this.memory : this.memory.buffer;
  }
  /** Make the buffer at least `end` bytes long. */
  ensure(end) {
    const have = this.buffer.byteLength;
    if (end <= have) return;
    if (this.own) {
      // Growing by at least what is held keeps the copying linear in the final size.
      const grown = new ArrayBuffer(Math.max(end, have + have));
      new Uint8Array(grown).set(new Uint8Array(this.own));
      this.own = grown;
    } else if (this.memory instanceof ArrayBuffer) {
      if (!this.memory.resizable || end > this.memory.maxByteLength) throw new Error(`the arena's buffer holds ${have} bytes and ${end} are needed`);
      this.memory.resize(end);
    } else this.memory.grow(Math.ceil((end - have) / WASM_PAGE_BYTES));
  }
  /** Reserve unit-aligned room for `length` content bytes, all zero. Gives the offset and the rounded length. */
  reserve(length) {
    const offset = this.next;
    const byteLength = roundUp(length, this.unit);
    this.ensure(offset + byteLength);
    // A given buffer may hold old bytes; the padding must be zero and fresh content starts zero.
    new Uint8Array(this.buffer, offset, byteLength).fill(0);
    this.next = offset + byteLength;
    return { offset, byteLength };
  }
  /** A zeroed channel for `count` elements of the fixed `type`. */
  allocate(type, count) {
    if (isVariable(type)) throw new Error("a variable column's length comes from its data: place it (content.mjs column)");
    const { offset, byteLength } = this.reserve(contentLength(type, count));
    return new Channel(this, { bits: type.bits }, count, offset, byteLength);
  }
  /**
   * A channel holding an encoded column (content.mjs `column`: {type, count, content}), its content copied once into
   * aligned storage. A variable column gives {type, count, ends, data}, two channels.
   */
  place(col) {
    if (isVariable(col.type)) return { type: col.type, count: col.count, ends: this.place(col.ends), data: this.place(col.data) };
    const channel = this.allocate(col.type, col.count);
    if (col.content.length !== channel.contentLength) throw new Error(`content of ${col.content.length} bytes for a channel of ${channel.contentLength}`);
    channel.bytes().set(col.content);
    return channel;
  }
  /**
   * An arena holding the channel set `columns` laid out at `unit` (layoutChannels), storage reserved once. Gives
   * {arena, channels} with channels by name, in the same form manifestOf reads.
   */
  static lay(columns, unit, options) {
    const arena = new Arena(unit, options);
    const layout = layoutChannels(columns, unit, arena.next);
    arena.ensure(layout.byteLength);
    const channels = {};
    // In layoutChannels' name order, not Object.keys' own: an object lists integer-like names ("1", a tuple field's)
    // before every other.
    for (const name of Object.keys(columns).sort()) channels[name] = arena.place(columns[name]);
    return { arena, channels };
  }
}
