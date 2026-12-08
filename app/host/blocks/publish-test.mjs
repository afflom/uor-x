#!/usr/bin/env node
// Publishing (docs/completeness.md T5): base32 and varints against their specs' vectors; raw BLAKE3 CIDs and CAR v1
// files read back by prism-code's car.mjs; contents and a channel set read a range at a time from an in-memory block
// map through the publish manifest, every block checked against its CID and κ's tree, and forged blocks or manifests
// refused; IPNS records whose room is derived from the spec, signed with Ed25519, read back field by field and
// verified; IPNS parts received in any order; a publish kept in prism-code's opfsStore over an in-memory origin
// file system; catalog pins; and publishing time linear in length. No network I/O.
//
//   node app/host/blocks/publish-test.mjs
import { generateKeyPairSync, sign as edSign, verify as edVerify } from "node:crypto";
import { blake3, blake3Hex, canonicalJson } from "prism-code";
import { journey } from "../prism.mjs";
import { CATALOG_SCHEMA } from "../kappa.mjs";
import { column } from "./content.mjs";
import { layout, receiver } from "./frame.mjs";
import {
  ED25519_SIGNATURE_LEN, IPNS_INLINE_ROOM, IPNS_RECORD_LIMIT, inlineValue, inlineValueLength, ipnsRecord, pointerValue,
  recordLength, signingInput, validityOf,
} from "./ipns.mjs";
import { BLAKE3, RAW, base32, rawCid, varint } from "./multiformats.mjs";
import { IPFS, IPNS, PUBLISHED_SCHEMA, ipnsParts, ipnsValue, keep, labelOf, openPublished, pin, publish, publishChannels } from "./publish.mjs";
import { CHUNK_LEN } from "./tree.mjs";
import { pattern, same, shuffled } from "./test-content.mjs";

const { cidHash, cidKey, fileAt, readCar } = await journey("car.mjs");
const { opfsStore } = await journey("kappa-opfs.mjs");

let failures = 0;
let checks = 0;
const check = (ok, what) => {
  checks++;
  if (!ok) {
    failures++;
    console.error(`FAIL ${what}`);
  }
};
const refuses = async (run, starts, what) => {
  try {
    await run();
    check(false, `${what}: refused`);
  } catch (e) {
    check(e.message.includes(starts), `${what}: refused as "${e.message}"`);
  }
};
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MIB = CHUNK_LEN * CHUNK_LEN;

// A structured reader for what this test reads back: CBOR (RFC 8949 §3) items and protobuf length-delimited fields.
// Maps keep their order, as [key, value] pairs, so key order can be checked.
const CBOR_DIRECT = 24;
const CBOR_FOLLOW = [1, 2, 4, 8];
function cborItem(bytes, at) {
  const major = bytes[at] >> 5;
  const info = bytes[at] & 31;
  let n = BigInt(info);
  let next = at + 1;
  if (info >= CBOR_DIRECT) {
    const width = CBOR_FOLLOW[info - CBOR_DIRECT];
    n = 0n;
    for (let i = 0; i < width; i++) n = (n << 8n) | BigInt(bytes[next + i]);
    next += width;
  }
  const count = Number(n);
  if (major === 0) return { value: n, end: next };
  if (major === 2) return { value: bytes.subarray(next, next + count), end: next + count };
  if (major === 3) return { value: decoder.decode(bytes.subarray(next, next + count)), end: next + count };
  if (major === 4 || major === 5) {
    const items = [];
    for (let i = 0; i < count; i++) {
      const key = cborItem(bytes, next);
      if (major === 4) {
        items.push(key.value);
        next = key.end;
      } else {
        const value = cborItem(bytes, key.end);
        items.push([key.value, value.value]);
        next = value.end;
      }
    }
    return { value: items, end: next };
  }
  if (major === 6) {
    const inner = cborItem(bytes, next);
    return { value: { tag: count, value: inner.value }, end: inner.end };
  }
  throw new Error(`no CBOR major type ${major} is read here`);
}
function varintAt(bytes, at) {
  let n = 0;
  for (let shift = 1; ; shift *= 128) {
    const b = bytes[at++];
    n += (b & 127) * shift;
    if (b < 128) return [n, at];
  }
}
function protobufFields(bytes) {
  const fields = [];
  for (let at = 0; at < bytes.length;) {
    let tag, length;
    [tag, at] = varintAt(bytes, at);
    [length, at] = varintAt(bytes, at);
    fields.push({ number: tag >> 3, wire: tag & 7, bytes: bytes.subarray(at, at + length) });
    at += length;
  }
  return fields;
}

// base32 (RFC 4648 §10's vectors, lower case as multibase writes them) and unsigned varints (the unsigned-varint
// spec's examples).
{
  const vectors = [["", ""], ["f", "my"], ["fo", "mzxq"], ["foo", "mzxw6"], ["foob", "mzxw6yq"], ["fooba", "mzxw6ytb"], ["foobar", "mzxw6ytboi"]];
  for (const [input, output] of vectors) check(base32(encoder.encode(input)) === output, `base32 "${input}" is "${output}"`);
  const varints = [[1, [1]], [127, [127]], [128, [128, 1]], [255, [255, 1]], [300, [172, 2]], [16384, [128, 128, 1]]];
  for (const [n, bytes] of varints) check(same(varint(n), Uint8Array.from(bytes)), `varint ${n}`);
}

// A raw block's CID, read by prism-code's car.mjs: BLAKE3, and its digest is the block's κ.
for (const length of [0, 1, CHUNK_LEN + 1]) {
  const block = pattern(length);
  const cid = rawCid(block);
  check(cidHash(cid) === "blake3", `the CID of ${length} bytes is named by BLAKE3`);
  check(cidKey(cid) === `${BLAKE3.toString(16)}:${blake3Hex(block)}`, `the CID of ${length} bytes has its κ as its digest`);
  check(labelOf(blake3(block)) === `blake3:${blake3Hex(block)}`, `labelOf writes prism-code's κ label for ${length} bytes`);
}

// Publishing for IPFS: lengths around Bitswap's 2 MiB frame, one content given twice.
const frameSize = IPFS.limit;
const lengths = [0, 1, CHUNK_LEN, frameSize - 1, frameSize, frameSize + 1, 2 * frameSize + CHUNK_LEN + 3];
const all = pattern(Math.max(...lengths));
const contents = lengths.map((n) => all.subarray(0, n));
const published = publish([...contents, contents[1]]);
{
  const manifest = JSON.parse(decoder.decode(published.manifest.bytes));
  check(manifest.schema === PUBLISHED_SCHEMA && manifest.transport === IPFS.name, "the manifest names its schema and Bitswap");
  check(canonicalJson(manifest) === decoder.decode(published.manifest.bytes), "the manifest is canonical JSON");
  check(manifest.contents.length === lengths.length, "a content given twice is published once");
  check(published.manifest.kappa === `blake3:${blake3Hex(published.manifest.bytes)}`, "the manifest's κ is its BLAKE3 label");
  check(cidKey(published.manifest.cid) === `${BLAKE3.toString(16)}:${blake3Hex(published.manifest.bytes)}`, "the manifest's CID digest is its κ");
  for (const block of published.blocks.values()) check(block.length <= IPFS.limit, `a block of ${block.length} bytes fits Bitswap's ${IPFS.limit}`);
  const big = manifest.contents.find((c) => c.length === 2 * frameSize + CHUNK_LEN + 3);
  check(big.frames.length === 3 && big.nodes.length === 1, "2 × 2 MiB + 1 KiB + 3 is three frames and one node block");
  const one = manifest.contents.find((c) => c.length === frameSize);
  check(one.frames.length === 1 && one.nodes.length === 0 && cidKey(one.frames[0]).endsWith(blake3Hex(contents[lengths.indexOf(frameSize)])), "a one-frame content's frame CID is its κ");
}

// The CAR, read by prism-code's car.mjs: every block checks against its CID, every published block is in it once, and
// the manifest is the file its root names. Its header is DAG-CBOR {roots: [the manifest's CID], version: 1}.
{
  const car = published.car();
  const read = await readCar(car);
  check(read.size === published.blocks.size, `the CAR holds ${read.size} blocks, the ${published.blocks.size} published`);
  for (const [cid, bytes] of published.blocks) {
    const got = read.get(cidKey(cid));
    check(got && got.codec === RAW && same(got.block, bytes), `the CAR holds block ${cid}, raw`);
  }
  check(same(fileAt(read, cidKey(published.manifest.cid), ""), published.manifest.bytes), "the CAR's root is the manifest");
  const [headerLength, at] = varintAt(car, 0);
  const header = cborItem(car, at);
  check(header.end === at + headerLength, "the CAR header is one CBOR item of its stated length");
  const [[rootsKey, roots], [versionKey, version]] = header.value;
  check(rootsKey === "roots" && versionKey === "version" && version === 1n, "the CAR header is {roots, version: 1}, keys in DAG-CBOR order");
  check(roots.length === 1 && roots[0].tag === 42 && roots[0].value[0] === 0 && rawCid(published.manifest.bytes) === `b${base32(roots[0].value.subarray(1))}`, "the CAR root is a CID link to the manifest");
}

// Reads by κ through the manifest over an in-memory block map: every range around frame edges, and a small read of a
// large content fetches little.
const getBlock = (map) => (cid) => map.get(cid) ?? null;
for (const content of contents) {
  const reader = await openPublished(blake3(content), published.manifest.cid, getBlock(published.blocks));
  const edges = [0, 1, CHUNK_LEN, frameSize - 1, frameSize, frameSize + 1, content.length - 1, content.length].filter((x) => x >= 0 && x <= content.length);
  let ok = true;
  for (const start of edges) for (const end of edges) if (end >= start) ok &&= same(await reader.read(start, end), content.subarray(start, end));
  check(ok, `every range of ${content.length} bytes reads back through the manifest`);
}
{
  const content = contents[contents.length - 1];
  const asked = [];
  const reader = await openPublished(blake3(content), published.manifest.cid, (cid) => {
    asked.push(cid);
    return published.blocks.get(cid);
  });
  await reader.read(frameSize + 5, frameSize + 6);
  const entry = JSON.parse(decoder.decode(published.manifest.bytes)).contents.find((c) => c.length === content.length);
  check(asked.join() === [published.manifest.cid, entry.nodes[0], entry.frames[1]].join(), `one byte fetches the manifest, the node block and its frame: ${asked.length} blocks`);
  await reader.read(frameSize + 7, frameSize + 9);
  check(asked.length === 3, "a second read in the same frame fetches nothing");
}

// Many node blocks, on the other addressed transport: content laid for IPNS records, 4 KiB frames, a node block per
// 98 nodes.
{
  const content = pattern(250 * IPNS_INLINE_ROOM);
  const laid = publish([content], IPNS);
  const entry = JSON.parse(decoder.decode(laid.manifest.bytes)).contents[0];
  check(entry.nodes.length > 1, `${entry.frames.length} frames need ${entry.nodes.length} node blocks`);
  const reader = await openPublished(blake3(content), laid.manifest.cid, getBlock(laid.blocks));
  check(same(await reader.read(0, content.length), content), "content laid in IPNS-sized blocks reads back whole");
}

// Forgeries: a block that is not its CID's bytes; a manifest that lists another content's blocks (each block its own
// CID's, so only κ's tree catches it); a κ the manifest does not name; a manifest that miscounts.
{
  const content = contents[contents.length - 1];
  const kappa = blake3(content);
  const manifest = JSON.parse(decoder.decode(published.manifest.bytes));
  const entry = manifest.contents.find((c) => c.kappa === labelOf(kappa));
  const forged = new Map(published.blocks);
  const victim = forged.get(entry.frames[1]).slice();
  victim[7] ^= 1;
  forged.set(entry.frames[1], victim);
  const reader = await openPublished(kappa, published.manifest.cid, getBlock(forged));
  await refuses(() => reader.read(frameSize, frameSize + 1), "is not the bytes its CID names", "a flipped byte in a frame block");

  const other = publish([pattern(content.length).map((b) => b ^ 1)]);
  const otherEntry = JSON.parse(decoder.decode(other.manifest.bytes)).contents[0];
  const swap = (fields) => {
    const bytes = encoder.encode(canonicalJson({ ...manifest, contents: manifest.contents.map((c) => (c === entry ? { ...c, ...fields } : c)) }));
    const blocks = new Map([...published.blocks, ...other.blocks, [rawCid(bytes), bytes]]);
    return { cid: rawCid(bytes), blocks };
  };
  const frames = swap({ frames: [entry.frames[0], otherEntry.frames[1], entry.frames[2]] });
  const swapped = await openPublished(kappa, frames.cid, getBlock(frames.blocks));
  check(same(await swapped.read(0, 1), content.subarray(0, 1)), "a frame the forgery left alone still reads");
  await refuses(() => swapped.read(frameSize, frameSize + 1), "does not match the chaining value", "another content's frame under this κ");
  const nodes = swap({ nodes: otherEntry.nodes });
  await refuses(async () => (await openPublished(kappa, nodes.cid, getBlock(nodes.blocks))).read(0, 1), "does not hash to κ", "another content's nodes under this κ");
  const short = swap({ frames: entry.frames.slice(1) });
  await refuses(() => openPublished(kappa, short.cid, getBlock(short.blocks)), "frames and", "a manifest that miscounts frames");
  await refuses(() => openPublished(blake3(encoder.encode("not published")), published.manifest.cid, getBlock(published.blocks)), "names no content", "a κ the manifest does not name");
  await refuses(() => openPublished(kappa, other.manifest.cid, getBlock(published.blocks)), "no block", "a manifest the blocks do not hold");
}

// A channel set (content.mjs): its manifest and columns, published together and read back by κ.
const columns = {
  id: column({ bits: 32 }, Uint32Array.from({ length: 70_000 }, (_, i) => i * 7)),
  name: column({ variable: true }, Array.from({ length: 300 }, (_, i) => `row ${i}`)),
  flag: column({ bits: 1 }, Array.from({ length: 9 }, (_, i) => i % 2)),
};
const channelPublish = publishChannels(columns);
{
  const manifestBytes = encoder.encode(canonicalJson(JSON.parse(decoder.decode(fileAt(await readCar(channelPublish.car()), cidKey(channelPublish.manifest.cid), "")))));
  check(manifestBytes.length > 0, "the channel publish's CAR holds its manifest");
  const parts = [columns.id.content, columns.name.ends.content, columns.name.data.content, columns.flag.content];
  for (const part of parts) {
    const reader = await openPublished(blake3(part), channelPublish.manifest.cid, getBlock(channelPublish.blocks));
    check(same(await reader.read(0, part.length), part), `channel column of ${part.length} bytes reads back by κ`);
  }
  const channels = channelPublish.entries.get(channelPublish.channels).content;
  const reader = await openPublished(blake3(channels), channelPublish.manifest.cid, getBlock(channelPublish.blocks));
  const read = JSON.parse(decoder.decode(await reader.read(0, channels.length)));
  check(read.schema === "uor-x/channels/1" && read.columns.id.kappa === `blake3:${blake3Hex(columns.id.content)}`, "the channel manifest reads back and names its columns by κ");
}

// IPNS: the room is the largest payload whose record fits 10 KiB with every chosen field at its largest.
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const sign = (bytes) => new Uint8Array(edSign(null, bytes, privateKey));
const UINT64_MAX = 2n ** 64n - 1n;
// verdant-x's literal part size (model/runtime-parameters.json `ipnsPartBytes`), only to report what it costs.
const VERDANT_PART_BYTES = 4600;
const LATEST = new Date(Date.UTC(9999, 11, 31, 23, 59, 59, 999));
/** A record for `value` with every chosen field at its largest, read back and its signature verified. */
function sealed(value, what) {
  const record = ipnsRecord({ value, validity: validityOf(LATEST), sequence: UINT64_MAX, ttl: UINT64_MAX, sign });
  const fields = protobufFields(record);
  check(fields.map((f) => `${f.number}/${f.wire}`).join() === "8/2,9/2", `${what}: the record is signatureV2 then data, both bytes`);
  const [signature, data] = fields.map((f) => f.bytes);
  check(signature.length === ED25519_SIGNATURE_LEN && edVerify(null, signingInput(data), publicKey, signature), `${what}: the signature verifies`);
  const map = cborItem(data, 0).value;
  check(map.map(([k]) => k).join() === "TTL,Value,Sequence,Validity,ValidityType", `${what}: the data's keys are in DAG-CBOR order`);
  const field = Object.fromEntries(map);
  check(same(field.Value, value) && field.Sequence === UINT64_MAX && field.TTL === UINT64_MAX && field.ValidityType === 0n, `${what}: the fields read back`);
  check(decoder.decode(field.Validity) === "9999-12-31T23:59:59.999000000Z", `${what}: Validity is RFC 3339 to nanoseconds`);
  return record;
}
{
  check(recordLength(inlineValueLength(IPNS_INLINE_ROOM)) <= IPNS_RECORD_LIMIT, `a ${IPNS_INLINE_ROOM}-byte payload fits a ${IPNS_RECORD_LIMIT}-byte record`);
  check(recordLength(inlineValueLength(IPNS_INLINE_ROOM + 1)) > IPNS_RECORD_LIMIT, `a ${IPNS_INLINE_ROOM + 1}-byte payload does not`);
  const payload = pattern(IPNS_INLINE_ROOM);
  check(inlineValue(payload).length === inlineValueLength(IPNS_INLINE_ROOM), "inlineValueLength is inlineValue's length");
  const record = sealed(inlineValue(payload), "a full record");
  check(record.length === recordLength(inlineValueLength(IPNS_INLINE_ROOM)), `the full record is ${record.length} bytes, as derived`);
  let error = null;
  try { sealed(inlineValue(pattern(IPNS_INLINE_ROOM + 1)), "an overfull record"); } catch (e) { error = e; }
  check(error && error.message.includes("passes"), "a record over 10 KiB is refused when sealed");
  console.log(`ipns: ${IPNS_INLINE_ROOM} payload bytes per ${IPNS_RECORD_LIMIT}-byte record (verdant-x's ${VERDANT_PART_BYTES}-byte part makes a ${recordLength(inlineValueLength(VERDANT_PART_BYTES))}-byte one); ipns-record frames of ${layout(Number.MAX_SAFE_INTEGER, IPNS).frameSize} bytes`);
}
// The head value: content inline when it fits, else a pointer to the manifest, which fits whatever the content.
{
  const small = contents[lengths.indexOf(CHUNK_LEN)];
  check(same(ipnsValue(published, labelOf(blake3(small))), inlineValue(small)), "a content within the room goes inline");
  const large = contents[contents.length - 1];
  const value = ipnsValue(published, labelOf(blake3(large)));
  check(same(value, pointerValue(published.manifest.cid)) && same(value, encoder.encode(`/ipfs/${published.manifest.cid}`)), "a larger content's record points at the manifest");
  sealed(value, "a pointer record");
}
// IPNS parts: each frame inline in its own record, received in any order, each under its place.
{
  const content = pattern(37 * 4 * CHUNK_LEN + 11);
  const parts = ipnsParts(content);
  check(parts.values.length === parts.plan.count && parts.plan.indexBytes === 0, `${parts.values.length} parts carry no index`);
  for (const [i, value] of parts.values.entries()) {
    check(value.length <= inlineValueLength(IPNS_INLINE_ROOM) && same(value, inlineValue(parts.frames(i))), `part ${i} fits a record`);
  }
  sealed(parts.values[0], "a part record");
  const destination = new Uint8Array(content.length);
  const receive = receiver(blake3(content), content.length, IPNS, destination);
  for (const i of shuffled([...parts.values.keys()], content.length)) receive.accept(parts.frames(i), i);
  check(receive.done && same(destination, content), "IPNS parts in any order rebuild the content, checked against κ");
  check(parts.kappa === labelOf(blake3(content)), "the parts name the content by κ");
}

// OPFS: prism-code's opfsStore over an in-memory origin file system, as a page has it. Each content is kept as
// blake3/<two hex digits>/<the rest> and read back by κ.
class MemoryFile {
  constructor() { this.bytes = new Uint8Array(0); }
  async getFile() { const bytes = this.bytes; return { arrayBuffer: async () => bytes.slice().buffer }; }
  async createWritable() {
    const chunks = [];
    return { write: async (b) => { chunks.push(Uint8Array.from(b)); }, close: async () => { this.bytes = Uint8Array.from(chunks.flatMap((c) => [...c])); } };
  }
}
class MemoryDirectory {
  constructor() { this.dirs = new Map(); this.files = new Map(); }
  async getDirectoryHandle(name, { create = false } = {}) {
    if (!this.dirs.has(name)) { if (!create) throw new Error(`no directory ${name}`); this.dirs.set(name, new MemoryDirectory()); }
    return this.dirs.get(name);
  }
  async getFileHandle(name, { create = false } = {}) {
    if (!this.files.has(name)) { if (!create) throw new Error(`no file ${name}`); this.files.set(name, new MemoryFile()); }
    return this.files.get(name);
  }
  async removeEntry(name) { if (!this.dirs.delete(name) && !this.files.delete(name)) throw new Error(`no entry ${name}`); }
}
{
  const root = new MemoryDirectory();
  const store = await opfsStore({ root });
  const small = publish([contents[1], contents[2], encoder.encode("a page's own content")]);
  const kept = await keep(store, small);
  check(kept.length === small.entries.size + 1, `the manifest and ${small.entries.size} contents are kept`);
  const kept3 = new Set();
  for (const [dir, handle] of root.dirs.get("blake3").dirs) for (const file of handle.files.keys()) kept3.add(dir + file);
  for (const entry of small.entries.values()) {
    check(kept3.has(blake3Hex(entry.content)), `${entry.length} bytes are kept at blake3/ under their κ`);
    check(same(await store.get(entry.label), entry.content), `${entry.length} bytes are read back by κ`);
  }
  check(same(await store.get(small.manifest.kappa), small.manifest.bytes), "the manifest is read back by κ");
}

// Catalog pins: a new catalog, and one host/roots.mjs wrote, keep what they had.
{
  const fresh = pin(null, "columns", channelPublish, channelPublish.channels);
  check(fresh.schema === CATALOG_SCHEMA && fresh.published.columns.kappa === channelPublish.channels && fresh.published.columns.manifest === channelPublish.manifest.cid, "a new catalog pins the channel set by κ and manifest CID");
  const written = { schema: CATALOG_SCHEMA, roots: { rust: "blake3:00" }, libraries: {}, checkpoints: {}, refused: {} };
  const both = pin(pin(written, "columns", channelPublish, channelPublish.channels), "big", published, labelOf(blake3(contents[contents.length - 1])));
  check(both.roots.rust === "blake3:00" && Object.keys(both.published).join() === "columns,big", "pins add to a written catalog and keep its roots");
  const pinned = both.published.columns;
  const channels = channelPublish.entries.get(pinned.kappa).content;
  const reader = await openPublished(blake3(channels), pinned.manifest, getBlock(channelPublish.blocks));
  check(same(await reader.read(0, channels.length), channels), "a pin opens its content");
  let error = null;
  try { pin(null, "x", published, channelPublish.channels); } catch (e) { error = e; }
  check(error !== null, "a pin of a κ the publish does not hold is refused");
}

// Linear: eight times the content takes about eight times as long to publish.
{
  const time = (content) => {
    const start = performance.now();
    publish([content]).car();
    return performance.now() - start;
  };
  const small = pattern(4 * MIB);
  const large = pattern(8 * small.length);
  time(small);
  const tSmall = time(small);
  const tLarge = time(large);
  const ratio = (tLarge / large.length) / (tSmall / small.length);
  console.log(`publish: ${(large.length / MIB / (tLarge / 1000)).toFixed(0)} MiB/s for ${large.length} bytes; per-byte time ratio ${ratio.toFixed(2)}`);
  check(ratio < 3, "publishing time grows linearly with length");
}

console.log(failures === 0 ? `publish: all ${checks} checks pass` : `publish: ${failures} of ${checks} checks fail`);
process.exit(failures === 0 ? 0 : 1);

// A κ label read back to its digest, and a label that is not one refused.
{
  const { digestOf, labelOf: label } = await import("./publish.mjs");
  const digest = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
  if (label(digestOf(label(digest))) !== label(digest)) throw new Error("digestOf does not invert labelOf");
  for (const bad of ["blake3:zz", `blake3:${"A".repeat(64)}`, `sha256:${"0".repeat(64)}`]) {
    let refused = false;
    try { digestOf(bad); } catch { refused = true; }
    if (!refused) throw new Error(`digestOf read ${bad}`);
  }
  console.log("digestOf: ok");
}
