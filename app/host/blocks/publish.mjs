// Publishing content named by κ (docs/completeness.md T5, with B5's frames): what IPFS, IPNS, a browser's OPFS and a κ
// catalog each need, every size from the target's own spec.
//
// IPFS. Content goes as the frames frame.mjs lays out for Bitswap, an addressed transport: whole BLAKE3 subtrees of κ
// of up to the 2 MiB every Bitswap implementation carries (frame.mjs TRANSPORTS), and the parent nodes above them,
// packed whole into blocks of the same limit. Each is a raw block named by a CIDv1 whose multihash is BLAKE3 of the
// block (multiformats.mjs), prism-code's convention, under which a raw block's CID digest is its κ. A frame carries no
// index: the CID it is fetched by says which frame it is, through the publish manifest, a κ object (canonical JSON,
// PUBLISHED_SCHEMA) that maps each content's κ and length to its frame CIDs and node-block CIDs, in frame order. The
// manifest is a raw block too, so its CID's digest is its κ. A reader that knows only κ and the manifest's CID checks
// every block twice over: against its CID as it is fetched, and against κ's tree (slice.mjs openContent) before a
// byte of it is used. A publish writes the manifest and the blocks as a CAR v1, the file `ipfs dag import` takes.
//
// IPNS. A record's room is derived in ipns.mjs from the IPNS Record spec and verdant-x's encoding of bytes in a value
// (an identity CID in base32, 8/5 of a character per byte): 6,287 bytes of payload in a 10 KiB record whatever its
// sequence, TTL and expiry. A head record points at the publish manifest (`/ipfs/<manifest CID>`) and carries no
// content, unless the whole content fits the room, when it carries the content inline: then the record is the whole
// publish and κ checks it directly. Where no IPFS node holds the blocks, content goes as IPNS parts: the frames
// frame.mjs lays out for the ipns-record transport (4 KiB subtrees, the largest power of two of chunks within the
// room), each inline in a record of its own, and checked against κ as it arrives (frame.mjs receiver).
//
// OPFS. A page keeps what it has fetched in prism-code's opfsStore (journey/kappa-opfs.mjs): `prism-kappa/blake3/`
// holds bytes under their BLAKE3 label, split as `<two hex digits>/<the other sixty-two>`, and `prism-kappa/sha256/`
// leads from the SHA-256 label to it. That BLAKE3 label is κ, so `keep` writes each published content and the
// manifest through that store, and a page finds them by κ. (verdant-x itself has no OPFS store: it keeps IPNS parts in
// IndexedDB, in an object store keyed by IPNS name, src/verdant/verdantStore.ts `ipns_parts`.)
//
// Catalog pins. A κ catalog (host/kappa.mjs CATALOG_SCHEMA, written by host/roots.mjs) names what a host opens by κ;
// `pin` adds a `published` map to it, each name giving the published content's κ and the manifest's CID.
//
// How this replaces verdant-x's 4,600-byte parts (verdant-x is not changed here). verdant-x
// (src/verdant/verdantWireCrypto.ts publishVerdantEnvelopeToIpns, model/runtime-parameters.json) carries a payload of
// up to 3,800 bytes (`ipnsInlineBytes`) inline in its head record and cuts a larger one into 4,600-byte slices
// (`ipnsPartBytes`), each in a record under a fresh Ed25519 key, the envelope listing each part's name, size and
// SHA-256, and the whole payload's SHA-256. Both numbers are literals: a record holds 6,287 payload bytes (ipns.mjs),
// and a 4,600-byte part is checked only once every part is in and joined. To adopt this, verdant-x would:
//   1. carry a payload inline while it fits IPNS_INLINE_ROOM, in place of `ipnsInlineBytes`;
//   2. cut a larger payload into the ipns-record transport's frames (frame.mjs sender, or `ipnsParts` here) in place
//      of `ipnsPartBytes` slices: parent-node frames first, then 4 KiB content subtrees, each a record of its own;
//   3. in `relayPayloadRef`, name the payload by κ and length and list the part names in frame order, in place of the
//      per-part and whole-payload SHA-256 (the names' order gives each frame its place, so frames carry no index);
//   4. on reading, hand each part to frame.mjs's receiver with its place, which checks it against κ at once and
//      refuses a forged part by name, so parts can be fetched in any order and a bad one fetched again alone;
//   5. where an IPFS node or pinning service is at hand, put the CAR (`car`) there and point the head record at the
//      manifest (`ipnsValue`), so a payload of any size costs one record and is read a range at a time
//      (`openPublished`); its readers then also take a `/ipfs/<CID>` value that is not an identity CID;
//   6. key its IndexedDB part cache by κ, or keep parts in prism-code's opfsStore by κ (`keep`), so the same frame
//      under two names is kept once.
import { canonicalJson, kappa as kappaOf } from "prism-code";
import { CATALOG_SCHEMA } from "../kappa.mjs";
import { manifestOf } from "./content.mjs";
import { frameAt, layout, sender, transportNamed } from "./frame.mjs";
import { IPNS_INLINE_ROOM, inlineValue, pointerValue } from "./ipns.mjs";
import { carOf, cidText, rawCid, rawCidBytes } from "./multiformats.mjs";
import { openContent } from "./slice.mjs";
import { NODE_LEN } from "./tree.mjs";

export const PUBLISHED_SCHEMA = "uor-x/published/1";
/** The transport IPFS blocks are laid out for: Bitswap, addressed by CID. */
export const IPFS = transportNamed("bitswap-block");
/** The transport IPNS parts are laid out for: one frame inline in each record, addressed by the record's name. */
export const IPNS = transportNamed("ipns-record");

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// prism-code's κ label (blake3.mjs `kappa`): the hash's name, a colon and the digest in lower-case hex.
const KAPPA_HASH = "blake3";
const HEX_RADIX = 16;
const HEX_DIGITS = 2;
/** The κ label of a 32-byte digest, as prism-code's `kappa` writes it. */
export const labelOf = (digest) => `${KAPPA_HASH}:${Array.from(digest, (b) => b.toString(HEX_RADIX).padStart(HEX_DIGITS, "0")).join("")}`;
/** The 32-byte digest a κ label names (the inverse of `labelOf`): node's own hex decoder, held to `labelOf` so a label
 * that is not exactly `blake3:` and 64 lower-case hex digits is refused rather than read in part. */
export function digestOf(label) {
  const digest = new Uint8Array(Buffer.from(label.slice(KAPPA_HASH.length + 1), "hex"));
  if (labelOf(digest) !== label) throw new Error(`${label} is not a κ label`);
  return digest;
}

/**
 * One content laid out for IPFS: its κ (label and digest), its length, and its blocks in frame order, parent-node blocks
 * first and then content frames, each with its CID. The frames are views of the content and of the nodes.
 */
function laidOut(content, transport) {
  const send = sender(content, transport);
  const blocks = [];
  for (let i = 0; i < send.plan.count; i++) {
    const bytes = send.frame(i);
    const cid = rawCidBytes(bytes);
    blocks.push({ kind: frameAt(send.plan, i).kind, cid, text: cidText(cid), bytes });
  }
  return { label: labelOf(send.kappa), digest: send.kappa, length: content.length, content, blocks };
}

/**
 * Publish `contents` (byte arrays) for IPFS. Gives the manifest ({bytes, kappa, cid}), the entries by κ label, and
 * every block (the manifest first, then each content's blocks) as a map of CID text to bytes; `car()` is them all as a
 * CAR v1 under the manifest's CID. A content given twice is published once. The blocks are laid out for Bitswap unless
 * another addressed `transport` is named (the IPNS record's, for blocks a record can also carry).
 */
export function publish(contents, transport = IPFS) {
  if (!transport.addressed) throw new Error(`blocks fetched by CID are laid out for an addressed transport, not ${transport.name}`);
  const byLabel = new Map();
  for (const content of contents) {
    const entry = laidOut(content, transport);
    if (!byLabel.has(entry.label)) byLabel.set(entry.label, entry);
  }
  const entries = [...byLabel.values()].sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const cidsOf = (entry, kind) => entry.blocks.filter((b) => b.kind === kind).map((b) => b.text);
  const bytes = encoder.encode(canonicalJson({
    schema: PUBLISHED_SCHEMA,
    transport: transport.name,
    contents: entries.map((e) => ({ kappa: e.label, length: e.length, nodes: cidsOf(e, "parent"), frames: cidsOf(e, "content") })),
  }));
  const manifestCid = rawCidBytes(bytes);
  const manifest = { bytes, cid: cidText(manifestCid), kappa: kappaOf(bytes) };
  // Each CID once, in first-seen order: two frames with the same bytes are one block.
  const blocks = new Map();
  for (const block of [{ cid: manifestCid, text: manifest.cid, bytes }, ...entries.flatMap((e) => e.blocks)]) {
    if (!blocks.has(block.text)) blocks.set(block.text, block);
  }
  return {
    manifest,
    entries: new Map(entries.map((e) => [e.label, e])),
    blocks: new Map([...blocks].map(([text, block]) => [text, block.bytes])),
    car: () => carOf([manifestCid], [...blocks.values()]),
  };
}

/**
 * Publish a channel set (content.mjs columns): its manifest (uor-x/channels/1) and every column's content, in one
 * publish manifest. Gives the publish, and `channels`, the channel manifest's κ, which names the set.
 */
export function publishChannels(columns) {
  const channels = manifestOf(columns);
  const contents = [channels.bytes];
  for (const col of Object.values(columns)) {
    if (col.type.variable) contents.push(col.ends.content, col.data.content);
    else contents.push(col.content);
  }
  return { ...publish(contents), channels: channels.kappa };
}

/**
 * Open the content named by the 32-byte digest `kappa` from a publish manifest named by the CID `manifestCid`, with
 * blocks from `getBlock(cid)` (bytes, or a promise of them; a gateway, a node, a CAR read into a map). Every block is
 * checked against the CID it was asked for, and then, by slice.mjs, against κ's tree: a reader that trusts nothing but
 * κ and the manifest's CID reads only what they name. Gives slice.mjs's reader (`read(start, end)`).
 */
export async function openPublished(kappa, manifestCid, getBlock) {
  const block = async (cid) => {
    const bytes = await getBlock(cid);
    if (!bytes) throw new Error(`no block ${cid}`);
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (rawCid(view) !== cid) throw new Error(`block ${cid} is not the bytes its CID names`);
    return view;
  };
  const manifest = JSON.parse(decoder.decode(await block(manifestCid)));
  if (manifest.schema !== PUBLISHED_SCHEMA) throw new Error(`a publish manifest of schema ${manifest.schema}, not ${PUBLISHED_SCHEMA}`);
  const transport = transportNamed(manifest.transport);
  if (!transport.addressed) throw new Error(`a publish manifest lays content out for ${transport.name}, which is not addressed`);
  const label = labelOf(kappa);
  const entry = manifest.contents.find((c) => c.kappa === label);
  if (!entry) throw new Error(`the publish manifest ${manifestCid} names no content ${label}`);
  const plan = layout(entry.length, transport);
  if (entry.frames.length !== plan.contentFrames || entry.nodes.length !== plan.parentFrames) {
    throw new Error(`${label}: ${entry.length} bytes are ${plan.contentFrames} frames and ${plan.parentFrames} node blocks, not ${entry.frames.length} and ${entry.nodes.length}`);
  }
  // A node block holds many nodes; each is fetched and checked once.
  const nodeBlocks = new Map();
  const nodeBlock = (b) => {
    if (!nodeBlocks.has(b)) nodeBlocks.set(b, block(entry.nodes[b]));
    return nodeBlocks.get(b);
  };
  return openContent(kappa, {
    length: entry.length,
    frameSize: plan.frameSize,
    node: async (position) => {
      const b = Math.floor(position / plan.nodesPerFrame);
      const at = (position - b * plan.nodesPerFrame) * NODE_LEN;
      return (await nodeBlock(b)).subarray(at, at + NODE_LEN);
    },
    frame: (index) => block(entry.frames[index]),
  });
}

/**
 * What an IPNS head record's value is for a published content (an entry of `publish`): the content itself, inline,
 * when it fits one record's room (ipns.mjs IPNS_INLINE_ROOM); else a pointer to the publish manifest, `/ipfs/<CID>`.
 */
export function ipnsValue(published, label) {
  const entry = published.entries.get(label);
  if (!entry) throw new Error(`nothing published as ${label}`);
  return entry.length <= IPNS_INLINE_ROOM ? inlineValue(entry.content) : pointerValue(published.manifest.cid);
}

/**
 * The IPNS parts of `content`, for a publisher with no IPFS node: frame.mjs's frames for the ipns-record transport,
 * parent-node frames first, each as the value of a record of its own. The reference names κ, the length and the
 * records' names in this order; a reader hands part i to frame.mjs's receiver as `accept(payload, i)`.
 */
export function ipnsParts(content) {
  const send = sender(content, IPNS);
  const values = [];
  for (let i = 0; i < send.plan.count; i++) values.push(inlineValue(send.frame(i)));
  return { kappa: labelOf(send.kappa), length: content.length, plan: send.plan, frames: (i) => send.frame(i), values };
}

/**
 * Keep a publish in a page's κ store, prism-code's opfsStore (journey/kappa-opfs.mjs) or any store with its
 * `put(bytes)` and `address(name)`: the manifest and every content, each under its BLAKE3 label, which is its κ.
 * Resolves the labels kept, checked against the store's own address for each.
 */
export async function keep(store, published) {
  const kept = [];
  const put = async (bytes, label) => {
    const at = await store.address(await store.put(bytes));
    if (at !== label) throw new Error(`the store keeps ${label} under ${at}`);
    kept.push(label);
  };
  await put(published.manifest.bytes, published.manifest.kappa);
  for (const entry of published.entries.values()) await put(entry.content, entry.label);
  return kept;
}

/**
 * `catalog` (a κ catalog, CATALOG_SCHEMA; a new one when null) with `name` pinned to a publish: the published content's
 * κ (`kappa`, a label; for a channel set, its channel manifest's) and the publish manifest's CID. Gives a new catalog.
 */
export function pin(catalog, name, published, kappa) {
  if (!published.entries.has(kappa)) throw new Error(`nothing published as ${kappa}`);
  const base = catalog ?? { schema: CATALOG_SCHEMA };
  if (base.schema !== CATALOG_SCHEMA) throw new Error(`a catalog of schema ${base.schema}, not ${CATALOG_SCHEMA}`);
  return { ...base, published: { ...base.published, [name]: { kappa, manifest: published.manifest.cid } } };
}
