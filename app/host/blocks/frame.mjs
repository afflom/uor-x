// Transport frames as whole BLAKE3 subtrees of κ (docs/completeness.md B5, docs/plan.md "Layout").
//
// A frame carries either content, one whole subtree of the content's BLAKE3 tree, or parent nodes of that tree. The
// receiver knows only κ (the root digest) and the content's length, and from those and the transport it works out the
// whole layout, so frames need no header of their own on an ordered transport:
//
//   1. the parent nodes above frame level, in pre-order, packed whole into frames up to the transport's limit; each
//      node is checked the moment it arrives, because its parent (already checked) holds its chaining value, or, for
//      the first node, κ is its digest;
//   2. the content frames in index order; each is hashed as it arrives and must give the chaining value its parent
//      node holds, and only then is it copied to its place in the receiver's destination.
//
// On an unordered transport each frame leads with the least index that numbers it. On an addressed one (content
// addressing, where a block is asked for by its CID, or a record by a name listed in order) the address a frame is
// fetched by already says which frame it is, so it carries no index and the whole limit is content.
//
// Every size is derived: a chunk and a node are fixed by the BLAKE3 spec (tree.mjs), a frame is the largest whole
// subtree that fits the transport's limit, and the limit is the transport's own spec value, cited in the table.

import {
  CHUNK_LEN, CV_WORDS, NODE_LEN, OUT_LEN, chunkCount, frameCVs, leftSize, loadWords, nodeOutput, nodesOver, rootOf,
  rootWords, sameCV, subtreeCV, wordsOf,
} from "./tree.mjs";
import { IPNS_INLINE_ROOM } from "./ipns.mjs";

// Units the limits are stated in.
const KIB = 1024;
const MIB = KIB * KIB;
// An unordered frame's index is written in whole bytes, little-endian; a byte holds eight bits.
const BYTE_VALUES = 2 ** 8;

// IPv6 and UDP sizes behind the datagram limit below.
const IPV6_MIN_MTU = 1280; // RFC 8200 §5: every link carries packets of 1280 bytes without fragmentation.
const IPV6_HEADER = 40; // RFC 8200 §3: the fixed IPv6 header.
const UDP_HEADER = 8; // RFC 768: source port, destination port, length and checksum, two bytes each.

/**
 * The transports, each with the largest message its own spec lets every implementation carry (`limit`, in bytes;
 * Infinity where the spec sets no bound below any content we could hold), whether it delivers messages in order, and
 * whether a message is fetched by an address that names its place (`addressed`). An ordered transport here is also
 * reliable: it neither loses nor repeats a message.
 */
export const TRANSPORTS = Object.freeze([
  Object.freeze({
    name: "webrtc-data-channel",
    // RFC 8831 §6.6: without message interleaving (RFC 8260) "the sender SHOULD limit the maximum message size to
    // 16 KB"; implementations treat this 16 KiB as the size every peer interoperates at. A data channel is
    // reliable and ordered by default (RFC 8831 §6.1).
    limit: 16 * KIB,
    ordered: true,
    addressed: false,
  }),
  Object.freeze({
    name: "webrtc-data-channel-unordered",
    // The same limit (RFC 8831 §6.6), on a channel opened with unordered delivery (RFC 8831 §6.1, RFC 8832 §5.1).
    limit: 16 * KIB,
    ordered: false,
    addressed: false,
  }),
  Object.freeze({
    name: "websocket",
    // RFC 6455 §5.2: a frame's payload length is up to 63 bits and a message may span any number of frames, so the
    // protocol sets no message limit; the whole content goes as one frame.
    limit: Infinity,
    ordered: true,
    addressed: false,
  }),
  Object.freeze({
    name: "udp-ipv6-unfragmented",
    // A UDP datagram that every IPv6 path carries whole: the minimum link MTU less the IPv6 and UDP headers.
    limit: IPV6_MIN_MTU - IPV6_HEADER - UDP_HEADER,
    ordered: false,
    addressed: false,
  }),
  Object.freeze({
    name: "bitswap-block",
    // Bitswap spec (specs.ipfs.tech/bitswap-protocol) §3 Block Sizes: implementations "MUST support sending and
    // receiving individual blocks of sizes less than or equal to 2MiB". Blocks are asked for and answered one by
    // one, in no order, each by its CID (a raw block whose CID's digest is BLAKE3 of the frame, host/blocks/
    // publish.mjs), and the publish manifest lists the CIDs in frame order, so the CID says which frame it is.
    limit: 2 * MIB,
    ordered: false,
    addressed: true,
  }),
  Object.freeze({
    name: "ipns-record",
    // IPNS Record spec (specs.ipfs.tech/ipns/ipns-record) §4.2.1 Record Size Limit: implementations "MUST support
    // sending and receiving a serialized IpnsEntry less than or equal to 10 KiB". That is the whole entry; a frame
    // rides in the record's value as verdant-x carries bytes there, an identity CID in base32, so the limit is the
    // payload a record holds with every other field at its largest encoding (host/blocks/ipns.mjs IPNS_INLINE_ROOM,
    // derived from the record spec). Each record sits under its own name and is read in no order, and a reference
    // lists the names in frame order, so the name says which frame it is.
    limit: IPNS_INLINE_ROOM,
    ordered: false,
    addressed: true,
  }),
]);

/** Whether frames on `transport` lead with an index: only where neither the order nor the address says which they are. */
const indexed = (transport) => !transport.ordered && !transport.addressed;

/** The transport named `name` in the table. */
export function transportNamed(name) {
  const transport = TRANSPORTS.find((t) => t.name === name);
  if (!transport) throw new Error(`no transport named ${name}`);
  return transport;
}

/**
 * The layout of content of `length` bytes on `transport`: the frame size, how many frames of each kind, the per-frame
 * index width, and how many parent nodes a frame holds. Sender and receiver both compute it, from the length alone.
 *
 * A content frame is CHUNK_LEN times the largest power of two that fits, since a chunk is the smallest subtree (its
 * blocks are chained, not a tree, §2.4) and an aligned power of two of chunks is always a whole subtree (§2.1).
 * A parent frame holds as many whole nodes as fit.
 *
 * An ordered transport needs no index: a frame's place in the stream says which it is, and an addressed one needs
 * none either: the address it is fetched by does. An unordered one needs the
 * least that identifies a frame. Because the receiver knows the length, it knows the whole layout, so the frame's
 * position in the stream above (parent frames, then content frames) is enough: no offset, no chaining value and no
 * length need travel. The index takes the fewest whole bytes that can number every frame; its width shrinks the room
 * left for content, which can raise the frame count, so the width is the least one for which the frames it leaves
 * can all be numbered. A content that is one frame needs no index at all.
 */
export function layout(length, transport) {
  if (!(length >= 0) || !Number.isInteger(length)) throw new Error(`content length ${length} is not a whole count of bytes`);
  const chunks = chunkCount(length);
  for (let indexBytes = 0; ; indexBytes++) {
    const room = transport.limit - indexBytes;
    if (room < CHUNK_LEN) {
      throw new Error(`${transport.name}: a message of ${transport.limit} bytes cannot carry a ${CHUNK_LEN}-byte chunk with a ${indexBytes}-byte index`);
    }
    // The largest power of two of chunks that fits (leftSize(n + 1) is the largest power of two at or below n), but
    // no larger than the least power of two that covers the content (twice the largest one strictly below it).
    const fit = room === Infinity ? Infinity : leftSize(Math.floor(room / CHUNK_LEN) + 1);
    const frameChunks = Math.min(fit, chunks === 1 ? 1 : 2 * leftSize(chunks));
    const frameSize = frameChunks * CHUNK_LEN;
    const contentFrames = Math.ceil(chunks / frameChunks);
    const nodeCount = contentFrames - 1;
    const nodesPerFrame = room === Infinity ? Math.max(1, nodeCount) : Math.floor(room / NODE_LEN);
    const parentFrames = Math.ceil(nodeCount / nodesPerFrame);
    const count = parentFrames + contentFrames;
    if (!indexed(transport) || count <= BYTE_VALUES ** indexBytes) {
      return Object.freeze({
        transport, length, chunks, frameSize, frameChunks, contentFrames, nodeCount, nodesPerFrame, parentFrames,
        count, indexBytes: indexed(transport) ? indexBytes : 0,
      });
    }
  }
}

/** What frame `index` of a layout carries: parent nodes [first, first + nodes), or content bytes [start, end). */
export function frameAt(plan, index) {
  if (!(index >= 0 && index < plan.count) || !Number.isInteger(index)) throw new Error(`no frame ${index} of ${plan.count}`);
  if (index < plan.parentFrames) {
    const first = index * plan.nodesPerFrame;
    return { kind: "parent", index, first, nodes: Math.min(plan.nodesPerFrame, plan.nodeCount - first) };
  }
  const leaf = index - plan.parentFrames;
  const start = leaf * plan.frameSize;
  return { kind: "content", index, leaf, start, end: Math.min(plan.length, start + plan.frameSize) };
}

/** Names a frame in an error: its index, its kind and what it covers. */
function describe(frame) {
  return frame.kind === "parent"
    ? `frame ${frame.index} (parent nodes ${frame.first}..${frame.first + frame.nodes - 1})`
    : `frame ${frame.index} (content bytes ${frame.start}..${frame.end})`;
}

/**
 * The sender of `content` on `transport`. It hashes the content once (one pass over the frames, then the parent nodes
 * over their chaining values) and then serves any frame by index, so a lost frame can be sent again. On an ordered
 * transport a frame is a view into the content or into the packed parent nodes, so nothing is copied; on an unordered
 * one the index is written in front, which takes the one copy into the outgoing message.
 */
export function sender(content, transport) {
  const plan = layout(content.length, transport);
  let nodes;
  let kappa;
  if (plan.contentFrames === 1) {
    nodes = new Uint8Array(0);
    kappa = rootOf(content);
  } else {
    ({ nodes, root: kappa } = nodesOver(frameCVs(content, plan.frameSize), plan.contentFrames));
  }
  const payload = (frame) => frame.kind === "parent"
    ? nodes.subarray(frame.first * NODE_LEN, (frame.first + frame.nodes) * NODE_LEN)
    : content.subarray(frame.start, frame.end);
  const frame = (index) => {
    const bytes = payload(frameAt(plan, index));
    if (plan.indexBytes === 0) return bytes;
    const message = new Uint8Array(plan.indexBytes + bytes.length);
    for (let b = 0, v = index; b < plan.indexBytes; b++, v = Math.floor(v / BYTE_VALUES)) message[b] = v % BYTE_VALUES;
    message.set(bytes, plan.indexBytes);
    return message;
  };
  return {
    plan,
    kappa,
    frame,
    *[Symbol.iterator]() {
      for (let i = 0; i < plan.count; i++) yield frame(i);
    },
  };
}

/**
 * The receiver of content named by `kappa` (its 32-byte digest) and `length` bytes on `transport`, writing into
 * `destination` at `at`. `accept(message)` takes one frame, checks it at once and, for content, copies its bytes to
 * their offset: that copy is the only one, and the destination may be laid out to any larger alignment the receiving
 * host uses. A frame that does not check is refused with an error naming it, and nothing of it is written.
 *
 * On an unordered transport a frame can come before the node that names it. It is then held, as the message it came
 * in, and checked the moment that node is checked; until then nothing of it is written. Repeats are ignored, and
 * `missing()` lists the frames not yet received, for asking again. On an addressed transport the caller, who fetched
 * the frame by its address, says which frame it is: `accept(message, index)`.
 */
export function receiver(kappa, length, transport, destination, at = 0) {
  const plan = layout(length, transport);
  if (!(destination instanceof Uint8Array)) throw new Error("the destination is a Uint8Array");
  if (at + length > destination.length) throw new Error(`a destination of ${destination.length} bytes cannot hold ${length} at ${at}`);
  const leaves = plan.contentFrames;
  const nodeCount = plan.nodeCount;
  // What each node and leaf must hash to, once known. Node 0's is κ, compared with its root output.
  const nodeExpected = new Uint32Array(Math.max(1, nodeCount) * CV_WORDS);
  const nodeKnown = new Uint8Array(nodeCount);
  // The leaf range of each node, learnt when the node is named by its parent: what tells its children apart.
  const nodeLo = new Float64Array(nodeCount);
  const nodeSpan = new Float64Array(nodeCount);
  const leafExpected = new Uint32Array(leaves * CV_WORDS);
  const leafKnown = new Uint8Array(leaves);
  // Frames held until they can be checked: a node by its message and offset, a leaf by its payload.
  const heldNode = new Array(nodeCount);
  const heldNodeAt = new Float64Array(nodeCount);
  const heldNodeFrame = new Float64Array(nodeCount);
  const heldLeaf = new Array(leaves);
  const received = new Uint8Array(plan.count);
  const scratch = new Uint32Array(CV_WORDS);
  const root = wordsOf(kappa);
  let arrivals = 0;
  let written = 0;

  if (nodeCount > 0) {
    nodeExpected.set(root, 0);
    nodeKnown[0] = 1;
    nodeLo[0] = 0;
    nodeSpan[0] = leaves;
  }

  // A frame that fails is unmarked, so it can be received again, and named among this arrival's failures. A held
  // frame can fail while another frame is being accepted (the one that names it), so failures are gathered and
  // thrown once that frame is done with, and a good frame is never left half processed by another's failure.
  let failures = [];
  const refuse = (index, why) => {
    received[index] = 0;
    failures.push(`${describe(frameAt(plan, index))} ${why}`);
    return false;
  };

  // Learns a child's chaining value from a checked node: a child with one leaf is a content frame, any other a node.
  const name = (position, lo, span, bytes, cvAt) => {
    if (span === 1) {
      loadWords(leafExpected, lo * CV_WORDS, bytes, cvAt, CV_WORDS);
      leafKnown[lo] = 1;
      if (heldLeaf[lo]) {
        const payload = heldLeaf[lo];
        heldLeaf[lo] = undefined;
        checkLeaf(lo, payload);
      }
      return;
    }
    loadWords(nodeExpected, position * CV_WORDS, bytes, cvAt, CV_WORDS);
    nodeKnown[position] = 1;
    nodeLo[position] = lo;
    nodeSpan[position] = span;
    if (heldNode[position]) {
      const message = heldNode[position];
      heldNode[position] = undefined;
      checkNode(position, message, heldNodeAt[position], heldNodeFrame[position]);
    }
  };

  const checkNode = (position, bytes, nodeAt, index) => {
    nodeOutput(bytes, nodeAt, position === 0, scratch);
    if (!sameCV(scratch, 0, nodeExpected, position * CV_WORDS)) {
      return refuse(index, position === 0 ? "does not hash to κ at its first node" : `does not match the chaining value its parent holds for node ${position}`);
    }
    const lo = nodeLo[position];
    const span = nodeSpan[position];
    const left = leftSize(span);
    name(position + 1, lo, left, bytes, nodeAt);
    name(position + left, lo + left, span - left, bytes, nodeAt + OUT_LEN);
    return true;
  };

  const checkLeaf = (leaf, payload) => {
    const index = plan.parentFrames + leaf;
    if (leaves === 1) {
      rootWords(payload, 0, payload.length, scratch);
      if (!sameCV(scratch, 0, root, 0)) return refuse(index, "does not hash to κ");
    } else {
      subtreeCV(payload, 0, payload.length, leaf * plan.frameChunks, scratch);
      if (!sameCV(scratch, 0, leafExpected, leaf * CV_WORDS)) return refuse(index, "does not match the chaining value its parent holds");
    }
    destination.set(payload, at + leaf * plan.frameSize);
    written++;
    return true;
  };

  const accept = (input, addressedIndex) => {
    const message = input instanceof Uint8Array ? input : new Uint8Array(input);
    let index;
    if (transport.ordered) {
      // On an ordered transport a frame's place in the stream is its index.
      if (arrivals >= plan.count) throw new Error(`frame ${arrivals} is past the last of ${plan.count}`);
      index = arrivals;
    } else if (transport.addressed) {
      // On an addressed one the address it was fetched by is its index.
      index = addressedIndex;
      if (!Number.isInteger(index) || index < 0 || index >= plan.count) throw new Error(`frame ${index} is not one of ${plan.count}`);
      if (received[index]) return null;
    } else {
      // On an unordered one the index leads the frame; a content that is one frame needs none, and its index is 0.
      if (message.length < plan.indexBytes) throw new Error(`a frame of ${message.length} bytes has no ${plan.indexBytes}-byte index`);
      index = 0;
      for (let b = plan.indexBytes - 1; b >= 0; b--) index = index * BYTE_VALUES + message[b];
      if (index >= plan.count) throw new Error(`frame ${index} is past the last of ${plan.count}`);
      // A repeat of a frame already taken changes nothing.
      if (received[index]) return null;
    }
    const frame = frameAt(plan, index);
    const payload = message.subarray(plan.indexBytes);
    const size = frame.kind === "parent" ? frame.nodes * NODE_LEN : frame.end - frame.start;
    if (payload.length !== size) throw new Error(`${describe(frame)} is ${payload.length} bytes, not ${size}`);
    received[index] = 1;
    failures = [];
    if (frame.kind === "parent") {
      for (let k = 0; k < frame.nodes; k++) {
        const position = frame.first + k;
        const nodeAt = k * NODE_LEN;
        if (nodeKnown[position]) {
          if (!checkNode(position, payload, nodeAt, index)) break;
        } else if (transport.ordered) {
          refuse(index, `holds node ${position} before the node that names it`);
          break;
        } else {
          heldNode[position] = payload;
          heldNodeAt[position] = nodeAt;
          heldNodeFrame[position] = index;
        }
      }
    } else if (leafKnown[frame.leaf] || leaves === 1) {
      checkLeaf(frame.leaf, payload);
    } else if (transport.ordered) {
      refuse(index, "arrived before the node that names it");
    } else {
      heldLeaf[frame.leaf] = payload;
    }
    if (failures.length > 0) throw new Error(failures.join("; "));
    // Counted only once it checks, so on an ordered transport a refused frame can be sent again in its place.
    arrivals++;
    return frame;
  };

  return {
    plan,
    accept,
    /** Whether every content frame has been checked and written. */
    get done() {
      return written === leaves;
    },
    /** The indices of frames not yet received. */
    missing() {
      const out = [];
      for (let i = 0; i < plan.count; i++) if (!received[i]) out.push(i);
      return out;
    },
  };
}
