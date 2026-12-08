// Subtrees loaded on demand by κ (docs/completeness.md B7).
//
// Content named by κ is read a range at a time. Only the frames that cover the range are fetched, with the parent
// nodes on the paths from the root down to them; each node is checked against the chaining value its parent holds
// (the first against κ itself) and each frame against the chaining value its node holds, before any byte of it is
// used. What has been checked is kept, so a later read fetches only what it has not seen.
//
// A source is where the content lies: a κ store, a peer, a cache. It is described by
//   { length, frameSize, node(position), frame(index) }
// where `frameSize` is CHUNK_LEN times a power of two (a frame is a whole subtree, frame.mjs), `node(position)`
// returns the NODE_LEN bytes of the parent node at that pre-order position above the frames, and `frame(index)` the
// bytes of that content frame. Either may answer with a promise.

import {
  CHUNK_LEN, CV_WORDS, NODE_LEN, chunkCount, frameCVs, leftSize, loadWords, nodeOutput, nodesOver, rootOf, rootWords,
  sameCV, subtreeCV, wordsOf,
} from "./tree.mjs";
import { layout } from "./frame.mjs";

/**
 * A source over `content` held in memory, laid out in the frames `transport` would carry (frame.mjs layout) with the
 * parent nodes above them in pre-order. It hands out views, so serving copies nothing. Also gives κ.
 */
export function sourceOf(content, transport) {
  const plan = layout(content.length, transport);
  const single = plan.contentFrames === 1;
  const { nodes, root } = single
    ? { nodes: new Uint8Array(0), root: rootOf(content) }
    : nodesOver(frameCVs(content, plan.frameSize), plan.contentFrames);
  return {
    kappa: root,
    length: content.length,
    frameSize: plan.frameSize,
    node: (position) => nodes.subarray(position * NODE_LEN, (position + 1) * NODE_LEN),
    frame: (index) => {
      const start = index * plan.frameSize;
      return content.subarray(start, Math.min(content.length, start + plan.frameSize));
    },
  };
}

/**
 * Opens the content named by `kappa` (its 32-byte digest) in `source`. `read(start, end)` resolves to a new array of
 * bytes [start, end), every one of them checked against κ. `fetched` counts the bytes taken from the source, nodes
 * and frames together, and `fetches` the number of fetches, so a caller can see how little a small read costs.
 */
export function openContent(kappa, source) {
  const { length, frameSize } = source;
  const frameChunks = frameSize / CHUNK_LEN;
  if (!(frameChunks >= 1) || leftSize(frameChunks + 1) !== frameChunks) {
    throw new Error(`a frame of ${frameSize} bytes is not ${CHUNK_LEN} bytes times a power of two`);
  }
  const leaves = Math.ceil(chunkCount(length) / frameChunks);
  const root = wordsOf(kappa);
  // Checked nodes, by pre-order position: the chaining values of their two children, sixteen words.
  const nodes = new Map();
  // Checked frames, by index: their bytes as the source gave them.
  const frames = new Map();
  const scratch = new Uint32Array(CV_WORDS);
  const counts = { fetched: 0, fetches: 0 };

  const take = async (bytes) => {
    const got = await bytes;
    const view = got instanceof Uint8Array ? got : new Uint8Array(got);
    counts.fetched += view.length;
    counts.fetches++;
    return view;
  };

  // The children's chaining values of the node at `position`, fetched and checked against `expected` the first time.
  const node = async (position, expected, expectedAt) => {
    const known = nodes.get(position);
    if (known) return known;
    const bytes = await take(source.node(position));
    if (bytes.length !== NODE_LEN) throw new Error(`node ${position} is ${bytes.length} bytes, not ${NODE_LEN}`);
    nodeOutput(bytes, 0, position === 0, scratch);
    if (!sameCV(scratch, 0, expected, expectedAt)) {
      throw new Error(position === 0 ? "node 0 does not hash to κ" : `node ${position} does not match the chaining value its parent holds`);
    }
    const children = new Uint32Array(2 * CV_WORDS);
    loadWords(children, 0, bytes, 0, 2 * CV_WORDS);
    nodes.set(position, children);
    return children;
  };

  // Frame `index`, fetched and checked the first time: the walk from the root to it finds its chaining value.
  const frame = async (index) => {
    const known = frames.get(index);
    if (known) return known;
    const start = index * frameSize;
    const size = Math.min(frameSize, length - start);
    let expected = root;
    let expectedAt = 0;
    for (let position = 0, lo = 0, span = leaves; span > 1;) {
      const children = await node(position, expected, expectedAt);
      const left = leftSize(span);
      expected = children;
      if (index < lo + left) {
        expectedAt = 0;
        position += 1;
        span = left;
      } else {
        expectedAt = CV_WORDS;
        position += left;
        lo += left;
        span -= left;
      }
    }
    const bytes = await take(source.frame(index));
    if (bytes.length !== Math.max(0, size)) throw new Error(`frame ${index} is ${bytes.length} bytes, not ${size}`);
    if (leaves === 1) {
      rootWords(bytes, 0, bytes.length, scratch);
      if (!sameCV(scratch, 0, root, 0)) throw new Error(`frame ${index} does not hash to κ`);
    } else {
      subtreeCV(bytes, 0, bytes.length, index * frameChunks, scratch);
      if (!sameCV(scratch, 0, expected, expectedAt)) throw new Error(`frame ${index} does not match the chaining value its parent holds`);
    }
    frames.set(index, bytes);
    return bytes;
  };

  const read = async (start, end) => {
    if (!(Number.isInteger(start) && Number.isInteger(end) && 0 <= start && start <= end && end <= length)) {
      throw new Error(`bytes ${start}..${end} are not a range of ${length}`);
    }
    const out = new Uint8Array(end - start);
    if (end === start) return out;
    for (let index = Math.floor(start / frameSize), last = Math.floor((end - 1) / frameSize); index <= last; index++) {
      const bytes = await frame(index);
      const frameStart = index * frameSize;
      const from = Math.max(start, frameStart);
      const to = Math.min(end, frameStart + bytes.length);
      out.set(bytes.subarray(from - frameStart, to - frameStart), from - start);
    }
    return out;
  };

  return {
    length,
    frameSize,
    read,
    get fetched() {
      return counts.fetched;
    },
    get fetches() {
      return counts.fetches;
    },
  };
}
