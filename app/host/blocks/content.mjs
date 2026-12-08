// The canonical content form (docs/completeness.md B1, docs/plan.md "Layout: κ, memory channels and transport, each
// derived"). A column is an element type and its elements in index order. A fixed column's content is each element
// as exactly w little-endian bytes, w the fewest bytes that hold its bits, with no padding and no width or block size
// anywhere, so its κ is the same on every host. A variable column (byte strings, text) is two fixed columns: the
// exclusive end of each element in the data, and the data itself. A set of named columns is one κ object, a
// manifest that names each column's bit count, length and κ.
import { canonicalJson, kappa } from "prism-code";

export const CHANNELS_SCHEMA = "uor-x/channels/1";

// An octet: the byte of every host this runs on and of the BLAKE3 spec, whose input is a sequence of octets.
const BYTE_BITS = 8;
// A byte's values as a number, for the arithmetic that splits a number into bytes.
const BYTE_VALUES = 2 ** BYTE_BITS;
// A JS number holds an integer exactly up to Number.MAX_SAFE_INTEGER, which is 2^53 - 1 (IEEE 754 binary64 has a
// 53-bit significand). Elements of up to this many bits are given back as numbers, wider ones as BigInt.
const SAFE_BITS = Math.log2(Number.MAX_SAFE_INTEGER + 1);
// A BigInt is split into bytes through 32-bit words, the widest a number holds exactly with bitwise operations
// (ECMA-262 ToUint32), so that a wide element costs one BigInt operation per word, not per byte.
const WORD_BITS = 32;
const WORD_BYTES = WORD_BITS / BYTE_BITS;
const BIG_WORD = BigInt(WORD_BITS);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Whether this platform stores typed-array elements little-endian: checked, since ECMA-262 leaves it to the host. */
export const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

// The unsigned typed arrays by element bytes: the views whose elements are exactly one content element when the
// platform is little-endian.
const UNSIGNED = new Map([Uint8Array, Uint16Array, Uint32Array, BigUint64Array].map((C) => [C.BYTES_PER_ELEMENT, C]));

/** The bytes an element of `bits` bits takes in content: the fewest whole bytes that hold it. */
export const byteWidth = (bits) => Math.ceil(bits / BYTE_BITS);

/** The bits it takes to write the non-negative integer `n`: 0 for 0. */
export function bitLength(n) {
  let bits = 0;
  for (let left = n; left > 0; left = Math.floor(left / 2)) bits++;
  return bits;
}

/** The unsigned typed array whose elements are exactly `bits`-bit content elements, or null where none is. */
export function unsignedView(bits) {
  const C = UNSIGNED.get(byteWidth(bits));
  return LITTLE_ENDIAN && C && C.BYTES_PER_ELEMENT * BYTE_BITS === bits ? C : null;
}

const isVariable = (type) => type.variable === true;
function checkBits(type) {
  if (!Number.isInteger(type.bits) || type.bits < 0) throw new Error(`a fixed column's bits must be a whole number, not ${type.bits}`);
  return type.bits;
}

/**
 * A typed array whose bytes are already the content: any typed array whose element is exactly `bits` bits, since
 * its bytes are then each element's bit pattern, little-endian on a little-endian host (signed ints and IEEE floats
 * included, as bit patterns). Every pattern of exactly `bits` bits fits, so no element needs checking.
 */
function rawBytes(bits, elements) {
  if (!LITTLE_ENDIAN || !ArrayBuffer.isView(elements) || elements instanceof DataView) return null;
  if (elements.BYTES_PER_ELEMENT * BYTE_BITS !== bits) return null;
  return new Uint8Array(elements.buffer, elements.byteOffset, elements.byteLength);
}

/** Write the number `value`, a whole number below 2^bits, as `width` little-endian bytes of `out` at `at`. */
function writeNumber(out, at, width, value) {
  let left = value;
  for (let i = 0; i < width; i++) {
    out[at + i] = left % BYTE_VALUES;
    left = Math.floor(left / BYTE_VALUES);
  }
}

/** Write the BigInt `value`, below 2^bits, as `width` little-endian bytes of `out` at `at`, a word at a time. */
function writeBig(out, at, width, value) {
  let left = value;
  for (let i = 0; i < width; i += WORD_BYTES) {
    let word = Number(BigInt.asUintN(WORD_BITS, left));
    left >>= BIG_WORD;
    for (let j = i; j < Math.min(i + WORD_BYTES, width); j++) {
      out[at + j] = word & (BYTE_VALUES - 1);
      word >>>= BYTE_BITS;
    }
  }
}

/** The content of a fixed column of `bits` bits: each element as exactly byteWidth(bits) little-endian bytes. */
function encodeFixed(bits, elements) {
  const raw = rawBytes(bits, elements);
  if (raw) return raw.slice();
  const width = byteWidth(bits);
  const out = new Uint8Array(elements.length * width);
  // The bound is computed once: 2^bits as a number is exact for every bit count a safe integer can reach, and a
  // larger one is above every safe integer, which is all a number element may be.
  const numberBound = 2 ** bits;
  const bigBits = BigInt(bits);
  for (let i = 0; i < elements.length; i++) {
    const value = elements[i];
    if (typeof value === "bigint") {
      if (value < 0n || value >> bigBits !== 0n) throw new RangeError(`element ${i} (${value}) does not fit in ${bits} unsigned bits`);
      writeBig(out, i * width, width, value);
    } else {
      if (!Number.isSafeInteger(value) || value < 0 || value >= numberBound) throw new RangeError(`element ${i} (${value}) does not fit in ${bits} unsigned bits`);
      writeNumber(out, i * width, width, value);
    }
  }
  return out;
}

/** The elements of a fixed column of `bits` bits and `count` elements from its content `bytes`. */
function decodeFixed(bits, count, bytes) {
  const width = byteWidth(bits);
  if (bytes.length !== count * width) throw new Error(`a column of ${count} ${bits}-bit elements is ${count * width} bytes, not ${bytes.length}`);
  const View = unsignedView(bits);
  if (View) {
    // A view straight onto the bytes where they are aligned for it, else one copy into a fresh buffer that is.
    const aligned = bytes.byteOffset % View.BYTES_PER_ELEMENT === 0 ? bytes : bytes.slice();
    return new View(aligned.buffer, aligned.byteOffset, count);
  }
  // Elements of up to SAFE_BITS bits come back as numbers, wider ones as BigInt; either way a value at or above
  // 2^bits means the content has bits set that the type has not, so it is not canonical.
  const out = new Array(count);
  if (bits <= SAFE_BITS) {
    const bound = 2 ** bits;
    for (let i = 0; i < count; i++) {
      let value = 0;
      for (let j = width - 1; j >= 0; j--) value = value * BYTE_VALUES + bytes[i * width + j];
      if (value >= bound) throw new RangeError(`element ${i} has bits set at or above ${bits}`);
      out[i] = value;
    }
  } else {
    const bigBits = BigInt(bits);
    const shift = BigInt(BYTE_BITS);
    for (let i = 0; i < count; i++) {
      let value = 0n;
      for (let j = width - 1; j >= 0; j--) value = (value << shift) | BigInt(bytes[i * width + j]);
      if (value >> bigBits !== 0n) throw new RangeError(`element ${i} has bits set at or above ${bits}`);
      out[i] = value;
    }
  }
  return out;
}

/** A fixed column part: its type, element count and content. */
const part = (bits, count, content) => ({ type: { bits }, count, content });

/** The two fixed columns of a variable column: the exclusive end of each element in the data, and the data. */
function encodeVariable(elements) {
  const pieces = Array.from(elements, (e) => (typeof e === "string" ? encoder.encode(e) : e));
  let total = 0;
  for (const piece of pieces) total += piece.length;
  const data = new Uint8Array(total);
  const ends = new Array(pieces.length);
  let at = 0;
  pieces.forEach((piece, i) => {
    data.set(piece, at);
    at += piece.length;
    ends[i] = at;
  });
  // The ends' bits are derived from the data: the bit length of the total, so an empty total takes 0 bits.
  const endBits = bitLength(total);
  return { ends: part(endBits, pieces.length, encodeFixed(endBits, ends)), data: part(BYTE_BITS, total, data) };
}

/**
 * The content of a column of `type` holding `elements`. For a fixed type {bits} it is a Uint8Array; elements are
 * BigInt or whole numbers below 2^bits, or a typed array whose element is exactly `bits` bits. For {variable: true} it
 * is {ends, data}, each a fixed part {type, count, content}; elements are Uint8Arrays or strings (UTF-8).
 */
export function encodeColumn(type, elements) {
  return isVariable(type) ? encodeVariable(elements) : encodeFixed(checkBits(type), elements);
}

/**
 * The elements of a column of `type` and `count` elements from its content (as encodeColumn gives it). A fixed
 * column of 8, 16, 32 or 64 bits on a little-endian host gives the unsigned typed array; other fixed columns give
 * numbers up to 53 bits and BigInt above. A variable column gives each element's bytes as a view of the data.
 */
export function decodeColumn(type, count, content) {
  if (!isVariable(type)) return decodeFixed(checkBits(type), count, content);
  const { ends, data } = content;
  if (ends.count !== count) throw new Error(`a variable column of ${count} elements has ${ends.count} ends`);
  const at = decodeFixed(ends.type.bits, count, ends.content);
  const out = new Array(count);
  let start = 0;
  for (let i = 0; i < count; i++) {
    const end = Number(at[i]);
    if (end < start || end > data.content.length) throw new Error(`element ${i} ends at ${end}, outside ${start}..${data.content.length}`);
    out[i] = data.content.subarray(start, end);
    start = end;
  }
  if (start !== data.content.length) throw new Error(`a variable column's data is ${data.content.length} bytes and its ends reach ${start}`);
  return out;
}

/** Text from a variable column's element bytes. */
export const textOf = (bytes) => decoder.decode(bytes);

/** A column's κ: the κ of its content bytes only, so no type, width or block size enters it. */
export const columnKappa = (content) => kappa(content);

/**
 * An encoded column: {type, count, content} for a fixed type, {type, count, ends, data} for a variable one. A set of
 * these by name is a channel set (manifestOf).
 */
export function column(type, elements) {
  const count = elements.length;
  return isVariable(type) ? { type: { variable: true }, count, ...encodeVariable(elements) } : { type: { bits: checkBits(type) }, count, content: encodeFixed(type.bits, elements) };
}

/** The elements of an encoded column. */
export const elementsOf = (col) => decodeColumn(col.type, col.count, isVariable(col.type) ? col : col.content);

const entryOf = (p) => ({ bits: p.type.bits, count: p.count, kappa: columnKappa(p.content) });

/**
 * The manifest of a channel set: canonicalJson of {schema, columns: {name: {bits, count, kappa} | {variable: {ends,
 * data}}}}, as bytes, with its κ. Column objects may be encoded columns or placed channels (host/blocks/channel.mjs),
 * since both give `content`.
 */
export function manifestOf(columns) {
  const entries = {};
  for (const [name, col] of Object.entries(columns)) {
    entries[name] = isVariable(col.type) ? { variable: { ends: entryOf(col.ends), data: entryOf(col.data) } } : entryOf(col);
  }
  const bytes = encoder.encode(canonicalJson({ schema: CHANNELS_SCHEMA, columns: entries }));
  return { bytes, kappa: kappa(bytes) };
}

/** The bytes `store` holds as `label`, checked against it (host/kappa.mjs `held`). */
function held(store, label, what) {
  const bytes = store.get(label);
  if (!bytes) throw new Error(`the κ store holds no ${what} ${label}`);
  if (kappa(bytes) !== label) throw new Error(`the κ store's ${what} ${label} hashes to ${kappa(bytes)}`);
  return bytes;
}

function putPart(store, p) {
  const label = store.put(p.content);
  if (label !== columnKappa(p.content)) throw new Error(`the κ store put a column as ${label}, not its κ`);
}

/** Put a channel set's columns and its manifest in `store` (put(bytes) -> label). Gives the manifest's κ. */
export function putChannels(store, columns) {
  for (const col of Object.values(columns)) {
    if (isVariable(col.type)) {
      putPart(store, col.ends);
      putPart(store, col.data);
    } else putPart(store, col);
  }
  const manifest = manifestOf(columns);
  if (store.put(manifest.bytes) !== manifest.kappa) throw new Error("the κ store put a manifest under another label");
  return manifest.kappa;
}

function getPart(store, entry, name) {
  const content = held(store, entry.kappa, `column ${name}`);
  if (content.length !== entry.count * byteWidth(entry.bits)) throw new Error(`column ${name} is ${content.length} bytes, not ${entry.count} of ${entry.bits} bits`);
  return part(entry.bits, entry.count, content);
}

/** The channel set whose manifest `store` holds as `manifestKappa`, each column checked against its κ. */
export function getChannels(store, manifestKappa) {
  const manifest = JSON.parse(decoder.decode(held(store, manifestKappa, "channel manifest")));
  if (manifest.schema !== CHANNELS_SCHEMA) throw new Error(`a channel manifest of schema ${manifest.schema}, not ${CHANNELS_SCHEMA}`);
  const columns = {};
  for (const [name, entry] of Object.entries(manifest.columns)) {
    if (entry.variable) {
      const ends = getPart(store, entry.variable.ends, `${name}.ends`);
      const data = getPart(store, entry.variable.data, `${name}.data`);
      columns[name] = { type: { variable: true }, count: ends.count, ends, data };
    } else columns[name] = getPart(store, entry, name);
  }
  return columns;
}
