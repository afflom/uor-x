// The byte formats publishing writes, each from its own spec: unsigned varints, base32 multibase, CIDv1, the CBOR
// heads that DAG-CBOR and IPNS records are made of, protobuf length-delimited fields, and CAR v1. Writers only: every
// reader used against them is someone else's (prism-code's car.mjs reads the CIDs and the CARs), so a test of these
// is a test against an independent implementation.
import { rootOf } from "./tree.mjs";

const encoder = new TextEncoder();

// unsigned-varint (github.com/multiformats/unsigned-varint): seven bits per byte, least significant group first, the
// high bit set on every byte but the last.
const VARINT_BITS = 7;
const VARINT_GROUP = 2 ** VARINT_BITS;

/** The bytes of `n` (a whole number) as an unsigned varint. */
export function varint(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`a varint holds a whole number, not ${n}`);
  const out = [];
  let left = n;
  for (; left >= VARINT_GROUP; left = Math.floor(left / VARINT_GROUP)) out.push((left % VARINT_GROUP) + VARINT_GROUP);
  out.push(left);
  return Uint8Array.from(out);
}

/** How many bytes `varint(n)` takes. */
export function varintLength(n) {
  let bytes = 1;
  for (let left = n; left >= VARINT_GROUP; left = Math.floor(left / VARINT_GROUP)) bytes++;
  return bytes;
}

// Multibase (github.com/multiformats/multibase, multibase.csv): "b" is base32 in RFC 4648 §6's alphabet, lower case,
// without padding. RFC 4648 §6: each 5-bit group of the input, most significant first, is one character.
export const BASE32_PREFIX = "b";
const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const BASE32_BITS = 5;
const BASE32_MASK = 2 ** BASE32_BITS - 1;
const BYTE_BITS = 8;
// A base32 encoder holds fewer than five bits over between bytes, so a byte and what is held fit this many bits.
const HELD_MASK = 2 ** (BASE32_BITS + BYTE_BITS) - 1;

/** `bytes` in RFC 4648 base32, lower case, unpadded. */
export function base32(bytes) {
  let out = "";
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = ((value << BYTE_BITS) | byte) & HELD_MASK;
    bits += BYTE_BITS;
    for (; bits >= BASE32_BITS; bits -= BASE32_BITS) out += BASE32_ALPHABET[(value >>> (bits - BASE32_BITS)) & BASE32_MASK];
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (BASE32_BITS - bits)) & BASE32_MASK];
  return out;
}

/** How many characters `base32` gives for `length` bytes: one per started 5-bit group. */
export const base32Length = (length) => Math.ceil((length * BYTE_BITS) / BASE32_BITS);

// CIDv1 (github.com/multiformats/cid): varint version, varint codec, then the multihash: varint hash code, varint
// digest length, digest. The codes are the multicodec table's (github.com/multiformats/multicodec, table.csv).
export const CID_VERSION = 1;
export const RAW = 0x55; // "raw": the block is bytes, with no links.
export const IDENTITY = 0x00; // "identity": the digest is the bytes themselves.
export const BLAKE3 = 0x1e; // "blake3": the 32-byte default output (BLAKE3 spec §2.6), tree.mjs OUT_LEN.

/** The binary CIDv1 of codec `codec` whose multihash is `hash` over `digest`. */
export function cidBytes(codec, hash, digest) {
  const head = [varint(CID_VERSION), varint(codec), varint(hash), varint(digest.length)];
  const out = new Uint8Array(head.reduce((n, h) => n + h.length, 0) + digest.length);
  let at = 0;
  for (const h of head) {
    out.set(h, at);
    at += h.length;
  }
  out.set(digest, at);
  return out;
}

/** How many bytes `cidBytes(codec, hash, digest)` takes for a digest of `length` bytes. */
export const cidLength = (codec, hash, length) =>
  varintLength(CID_VERSION) + varintLength(codec) + varintLength(hash) + varintLength(length) + length;

/** A binary CID as text: multibase base32. */
export const cidText = (bytes) => BASE32_PREFIX + base32(bytes);

/** The binary CIDv1 of a raw block named by BLAKE3: its digest is the block's κ (prism-code's convention). */
export const rawCidBytes = (block) => cidBytes(RAW, BLAKE3, rootOf(block));
/** The same as text. */
export const rawCid = (block) => cidText(rawCidBytes(block));
/** The binary identity CIDv1 of a raw block: the CID holds the block itself. */
export const identityCidBytes = (block) => cidBytes(RAW, IDENTITY, block);

// CBOR (RFC 8949 §3.1): a data item's head is its major type in the top three bits and an argument; arguments below 24
// sit in the low five bits, larger ones follow in 1, 2, 4 or 8 bytes, big-endian, flagged by 24, 25, 26 or 27.
export const CBOR_UINT = 0;
export const CBOR_BYTES = 2;
export const CBOR_TEXT = 3;
export const CBOR_ARRAY = 4;
export const CBOR_MAP = 5;
export const CBOR_TAG = 6;
const CBOR_MAJOR_SHIFT = 5n;
const CBOR_DIRECT = 24n;
const CBOR_FOLLOW = [1, 2, 4, 8];
const BYTE_SHIFT = BigInt(BYTE_BITS);
const BYTE_MASK = (1n << BYTE_SHIFT) - 1n;

/** The head of a CBOR item of major type `major` and argument `value` (a whole number or BigInt below 2^64). */
export function cborHead(major, value) {
  const n = BigInt(value);
  const type = BigInt(major) << CBOR_MAJOR_SHIFT;
  if (n < 0n) throw new Error(`a CBOR argument is unsigned, not ${value}`);
  if (n < CBOR_DIRECT) return Uint8Array.of(Number(type | n));
  for (let k = 0; k < CBOR_FOLLOW.length; k++) {
    const bytes = CBOR_FOLLOW[k];
    if (n >> (BigInt(bytes) * BYTE_SHIFT) !== 0n) continue;
    const out = new Uint8Array(1 + bytes);
    out[0] = Number(type | (CBOR_DIRECT + BigInt(k)));
    for (let i = 0; i < bytes; i++) out[bytes - i] = Number((n >> (BigInt(i) * BYTE_SHIFT)) & BYTE_MASK);
    return out;
  }
  throw new Error(`a CBOR argument is below 2^64, not ${value}`);
}

/** CBOR bytes (major type 2) or text (3): the head and the bytes. */
export function cborString(major, bytes) {
  return concat([cborHead(major, bytes.length), bytes]);
}
export const cborText = (text) => cborString(CBOR_TEXT, encoder.encode(text));

// DAG-CBOR (ipld.io/specs/codecs/dag-cbor/spec): a link is tag 42 on a byte string of the binary CID behind a 0x00
// byte (the multibase prefix for raw binary), and a map's keys are sorted by length first, then bytewise.
export const DAG_CBOR_LINK = 42;
const MULTIBASE_BINARY = 0x00;
export const dagCborLink = (cid) => concat([cborHead(CBOR_TAG, DAG_CBOR_LINK), cborString(CBOR_BYTES, concat([Uint8Array.of(MULTIBASE_BINARY), cid]))]);

/** The order of two byte strings of one length: by the first byte that differs. */
function bytewise(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** A DAG-CBOR map of text keys to already-encoded values, the keys in DAG-CBOR's order. */
export function dagCborMap(entries) {
  const keyed = Object.entries(entries).map(([key, value]) => [encoder.encode(key), value]);
  keyed.sort(([a], [b]) => a.length - b.length || bytewise(a, b));
  return concat([cborHead(CBOR_MAP, keyed.length), ...keyed.flatMap(([key, value]) => [cborString(CBOR_TEXT, key), value])]);
}

// Protocol Buffers encoding (protobuf.dev/programming-guides/encoding): a field's tag is a varint of its number shifted
// past the three wire-type bits, and a length-delimited field (wire type 2, LEN) is the tag, a varint length and the
// bytes.
const PROTOBUF_WIRE_BITS = 3;
const PROTOBUF_LEN = 2;

/** A protobuf length-delimited field `number` holding `bytes`. */
export const protobufBytes = (number, bytes) =>
  concat([varint(number * 2 ** PROTOBUF_WIRE_BITS + PROTOBUF_LEN), varint(bytes.length), bytes]);
/** How many bytes `protobufBytes(number, bytes)` takes for `length` bytes. */
export const protobufBytesLength = (number, length) =>
  varintLength(number * 2 ** PROTOBUF_WIRE_BITS + PROTOBUF_LEN) + varintLength(length) + length;

// CAR v1 (ipld.io/specs/transport/car/carv1): a varint length and a DAG-CBOR header {roots: [CID], version: 1}, then
// one section per block: a varint of the CID's and the block's lengths together, the binary CID, the block.
export const CAR_VERSION = 1;

/** The CAR v1 of `blocks` ({cid, bytes}, the CID binary, in the order given) under the binary CIDs `roots`. */
export function carOf(roots, blocks) {
  const header = dagCborMap({
    roots: concat([cborHead(CBOR_ARRAY, roots.length), ...roots.map(dagCborLink)]),
    version: cborHead(CBOR_UINT, CAR_VERSION),
  });
  const parts = [varint(header.length), header];
  for (const { cid, bytes } of blocks) parts.push(varint(cid.length + bytes.length), cid, bytes);
  return concat(parts);
}

/** The byte arrays `parts` end to end, in one new array. */
export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

