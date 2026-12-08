// BLAKE3's own tree, written from the BLAKE3 specification (O'Connor, Aumasson, Neves, Wilcox-O'Hearn, §2.1–2.6).
//
// prism-code's blake3.mjs hashes a whole input but keeps its compression function and its chaining values to itself.
// Frames and on-demand reads need those: the chaining value of any aligned subtree, the parent nodes above them, and
// the root that is κ. This module gives them. It reads blocks where they lie and allocates nothing per block, as
// prism-code's does, and tree-test.mjs checks that its root agrees with prism-code's blake3 for every length tried.

// §2.1: the input is split into chunks of 1024 bytes; the last chunk may be shorter, and the empty input is one
// empty chunk.
export const CHUNK_LEN = 1024;
// §2.4: a chunk is compressed in blocks of up to 64 bytes. §2.5: a parent node's message is one whole block too.
export const BLOCK_LEN = 64;
// §2.2: the compression function's output, truncated to its first eight words, is a 32-byte chaining value; §2.6:
// the default hash is the first 32 bytes of the root's output.
export const OUT_LEN = 32;
// §2.5: a parent node is its left child's chaining value followed by its right child's.
export const NODE_LEN = 2 * OUT_LEN;

// §2.2 Table 3: the domain flags.
export const CHUNK_START = 1;
export const CHUNK_END = 2;
export const PARENT = 4;
export const ROOT = 8;

// §2.2: the state, the message and the chaining value are 32-bit words, read and written little-endian.
const WORD_BYTES = 4;
const WORD_BITS = 32;
const CV_WORDS = OUT_LEN / WORD_BYTES;
const BLOCK_WORDS = BLOCK_LEN / WORD_BYTES;
const TWO_32 = 2 ** WORD_BITS;
// §2.2: the counter t is 64 bits, split into a low and a high word. A tree over at most 2^64 chunks has at most one
// pending subtree per bit of the chunk count, which bounds the merge stack below.
const COUNTER_BITS = 2 * WORD_BITS;
// §2.2: seven rounds.
const ROUNDS = 7;

// §2.2 Table 1: the IV, the same as SHA-256's.
const IV = Uint32Array.of(
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
);
// §2.2 Table 2: the permutation applied to the message words after every round.
const PERMUTATION = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
// Which message word each of a round's sixteen places reads, for all seven rounds: the permutation applied round after
// round, written out once so a round reads its words without moving any.
const SCHEDULE = (() => {
  const rows = [Array.from({ length: BLOCK_WORDS }, (_, i) => i)];
  for (let round = 1; round < ROUNDS; round++) rows.push(PERMUTATION.map((from) => rows[round - 1][from]));
  return Uint8Array.from(rows.flat());
})();
const SCHEDULE_END = ROUNDS * BLOCK_WORDS;

/**
 * The compression function (§2.2). Reads the chaining value at `cv[cvAt..]`, the sixteen message words in `m`, the
 * counter as two words, the block length and the flags, and writes the first eight output words to `out[outAt..]`.
 * `out` may be `cv`: the chaining value is read whole before anything is written. Only the first eight words are
 * ever needed here, because only 32-byte outputs are used (§2.6). The state is sixteen locals; the G function's
 * rotations by 16, 12, 8 and 7 are §2.2's.
 */
function compress(cv, cvAt, m, low, high, blockLen, flags, out, outAt) {
  let s0 = cv[cvAt] | 0, s1 = cv[cvAt + 1] | 0, s2 = cv[cvAt + 2] | 0, s3 = cv[cvAt + 3] | 0;
  let s4 = cv[cvAt + 4] | 0, s5 = cv[cvAt + 5] | 0, s6 = cv[cvAt + 6] | 0, s7 = cv[cvAt + 7] | 0;
  let s8 = IV[0] | 0, s9 = IV[1] | 0, s10 = IV[2] | 0, s11 = IV[3] | 0;
  let s12 = low | 0, s13 = high | 0, s14 = blockLen | 0, s15 = flags | 0;
  for (let at = 0; at < SCHEDULE_END; at += BLOCK_WORDS) {
    // The columns.
    s0 = (s0 + s4 + m[SCHEDULE[at]]) | 0; s12 ^= s0; s12 = (s12 >>> 16) | (s12 << 16);
    s8 = (s8 + s12) | 0; s4 ^= s8; s4 = (s4 >>> 12) | (s4 << 20);
    s0 = (s0 + s4 + m[SCHEDULE[at + 1]]) | 0; s12 ^= s0; s12 = (s12 >>> 8) | (s12 << 24);
    s8 = (s8 + s12) | 0; s4 ^= s8; s4 = (s4 >>> 7) | (s4 << 25);
    s1 = (s1 + s5 + m[SCHEDULE[at + 2]]) | 0; s13 ^= s1; s13 = (s13 >>> 16) | (s13 << 16);
    s9 = (s9 + s13) | 0; s5 ^= s9; s5 = (s5 >>> 12) | (s5 << 20);
    s1 = (s1 + s5 + m[SCHEDULE[at + 3]]) | 0; s13 ^= s1; s13 = (s13 >>> 8) | (s13 << 24);
    s9 = (s9 + s13) | 0; s5 ^= s9; s5 = (s5 >>> 7) | (s5 << 25);
    s2 = (s2 + s6 + m[SCHEDULE[at + 4]]) | 0; s14 ^= s2; s14 = (s14 >>> 16) | (s14 << 16);
    s10 = (s10 + s14) | 0; s6 ^= s10; s6 = (s6 >>> 12) | (s6 << 20);
    s2 = (s2 + s6 + m[SCHEDULE[at + 5]]) | 0; s14 ^= s2; s14 = (s14 >>> 8) | (s14 << 24);
    s10 = (s10 + s14) | 0; s6 ^= s10; s6 = (s6 >>> 7) | (s6 << 25);
    s3 = (s3 + s7 + m[SCHEDULE[at + 6]]) | 0; s15 ^= s3; s15 = (s15 >>> 16) | (s15 << 16);
    s11 = (s11 + s15) | 0; s7 ^= s11; s7 = (s7 >>> 12) | (s7 << 20);
    s3 = (s3 + s7 + m[SCHEDULE[at + 7]]) | 0; s15 ^= s3; s15 = (s15 >>> 8) | (s15 << 24);
    s11 = (s11 + s15) | 0; s7 ^= s11; s7 = (s7 >>> 7) | (s7 << 25);
    // The diagonals.
    s0 = (s0 + s5 + m[SCHEDULE[at + 8]]) | 0; s15 ^= s0; s15 = (s15 >>> 16) | (s15 << 16);
    s10 = (s10 + s15) | 0; s5 ^= s10; s5 = (s5 >>> 12) | (s5 << 20);
    s0 = (s0 + s5 + m[SCHEDULE[at + 9]]) | 0; s15 ^= s0; s15 = (s15 >>> 8) | (s15 << 24);
    s10 = (s10 + s15) | 0; s5 ^= s10; s5 = (s5 >>> 7) | (s5 << 25);
    s1 = (s1 + s6 + m[SCHEDULE[at + 10]]) | 0; s12 ^= s1; s12 = (s12 >>> 16) | (s12 << 16);
    s11 = (s11 + s12) | 0; s6 ^= s11; s6 = (s6 >>> 12) | (s6 << 20);
    s1 = (s1 + s6 + m[SCHEDULE[at + 11]]) | 0; s12 ^= s1; s12 = (s12 >>> 8) | (s12 << 24);
    s11 = (s11 + s12) | 0; s6 ^= s11; s6 = (s6 >>> 7) | (s6 << 25);
    s2 = (s2 + s7 + m[SCHEDULE[at + 12]]) | 0; s13 ^= s2; s13 = (s13 >>> 16) | (s13 << 16);
    s8 = (s8 + s13) | 0; s7 ^= s8; s7 = (s7 >>> 12) | (s7 << 20);
    s2 = (s2 + s7 + m[SCHEDULE[at + 13]]) | 0; s13 ^= s2; s13 = (s13 >>> 8) | (s13 << 24);
    s8 = (s8 + s13) | 0; s7 ^= s8; s7 = (s7 >>> 7) | (s7 << 25);
    s3 = (s3 + s4 + m[SCHEDULE[at + 14]]) | 0; s14 ^= s3; s14 = (s14 >>> 16) | (s14 << 16);
    s9 = (s9 + s14) | 0; s4 ^= s9; s4 = (s4 >>> 12) | (s4 << 20);
    s3 = (s3 + s4 + m[SCHEDULE[at + 15]]) | 0; s14 ^= s3; s14 = (s14 >>> 8) | (s14 << 24);
    s9 = (s9 + s14) | 0; s4 ^= s9; s4 = (s4 >>> 7) | (s4 << 25);
  }
  out[outAt] = s0 ^ s8;
  out[outAt + 1] = s1 ^ s9;
  out[outAt + 2] = s2 ^ s10;
  out[outAt + 3] = s3 ^ s11;
  out[outAt + 4] = s4 ^ s12;
  out[outAt + 5] = s5 ^ s13;
  out[outAt + 6] = s6 ^ s14;
  out[outAt + 7] = s7 ^ s15;
}

// Scratch shared by every call. Nothing here is re-entered (no call awaits), so one of each is enough, and hashing
// allocates nothing per block or per chunk.
const message = new Uint32Array(BLOCK_WORDS);
const tail = new Uint8Array(BLOCK_LEN);
const chunkCV = new Uint32Array(CV_WORDS);
const stack = new Uint32Array(CV_WORDS * (COUNTER_BITS + 1));

/** Reads `count` little-endian words from `bytes[at..]` into `words[wordsAt..]` (§2.2: words are little-endian). */
export function loadWords(words, wordsAt, bytes, at, count) {
  for (let i = 0, o = at; i < count; i++, o += WORD_BYTES) {
    words[wordsAt + i] = bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24);
  }
}

/** Writes `count` words from `words[wordsAt..]` to `bytes[at..]`, little-endian. */
export function storeWords(bytes, at, words, wordsAt, count) {
  for (let i = 0, o = at; i < count; i++, o += WORD_BYTES) {
    const w = words[wordsAt + i];
    bytes[o] = w;
    bytes[o + 1] = w >>> 8;
    bytes[o + 2] = w >>> 16;
    bytes[o + 3] = w >>> 24;
  }
}

/** The eight words of a 32-byte digest or chaining value. */
export function wordsOf(digest) {
  if (digest.length !== OUT_LEN) throw new Error(`a chaining value is ${OUT_LEN} bytes, not ${digest.length}`);
  const words = new Uint32Array(CV_WORDS);
  loadWords(words, 0, digest, 0, CV_WORDS);
  return words;
}

/** Whether the eight words at `a[aAt..]` equal those at `b[bAt..]`. */
export function sameCV(a, aAt, b, bAt) {
  for (let i = 0; i < CV_WORDS; i++) if (a[aAt + i] !== b[bAt + i]) return false;
  return true;
}

/**
 * The largest power of two strictly below `n`, for n ≥ 2: the number of chunks in the left subtree of a tree over
 * `n` chunks (§2.1), and the split every canonical reduction uses. Exact for every count a Number holds.
 */
export function leftSize(n) {
  if (!(n >= 2) || !Number.isInteger(n)) throw new Error(`a tree splits a whole count of at least two, not ${n}`);
  const below = n - 1;
  if (below < TWO_32) return 2 ** (WORD_BITS - 1 - Math.clz32(below));
  return 2 ** (COUNTER_BITS - 1 - Math.clz32(Math.floor(below / TWO_32)));
}

/** The number of chunks in content of `length` bytes: the empty content is one empty chunk (§2.1). */
export function chunkCount(length) {
  return length === 0 ? 1 : Math.ceil(length / CHUNK_LEN);
}

/**
 * The output of chunk number `counter`, `length` bytes (0 to CHUNK_LEN) at `bytes[at..]`, to `out[outAt..]` (§2.4).
 * Its blocks are compressed in turn, each feeding the next; whole blocks are read where they lie and only a short
 * last block is copied, zero-padded, into the scratch block. With `root` the last block also carries ROOT (§2.6), and
 * the output is the digest of a single-chunk content.
 */
function chunk(bytes, at, length, counter, root, out, outAt) {
  const low = counter >>> 0;
  const high = Math.floor(counter / TWO_32) >>> 0;
  const blocks = length === 0 ? 1 : Math.ceil(length / BLOCK_LEN);
  chunkCV.set(IV);
  for (let b = 0, o = at; b < blocks; b++, o += BLOCK_LEN) {
    const last = b === blocks - 1;
    const blockLen = last ? length - b * BLOCK_LEN : BLOCK_LEN;
    if (blockLen === BLOCK_LEN) {
      loadWords(message, 0, bytes, o, BLOCK_WORDS);
    } else {
      tail.fill(0);
      for (let i = 0; i < blockLen; i++) tail[i] = bytes[o + i];
      loadWords(message, 0, tail, 0, BLOCK_WORDS);
    }
    const flags = (b === 0 ? CHUNK_START : 0) | (last ? CHUNK_END | (root ? ROOT : 0) : 0);
    if (last) compress(chunkCV, 0, message, low, high, blockLen, flags, out, outAt);
    else compress(chunkCV, 0, message, low, high, blockLen, flags, chunkCV, 0);
  }
}

/**
 * The parent node of two chaining values (§2.5): its message is the left CV then the right, its key is the IV, its
 * counter is zero and its block is whole. With `root`, the output is the digest. `out` may alias either input.
 */
function parent(left, leftAt, right, rightAt, root, out, outAt) {
  for (let i = 0; i < CV_WORDS; i++) message[i] = left[leftAt + i];
  for (let i = 0; i < CV_WORDS; i++) message[CV_WORDS + i] = right[rightAt + i];
  compress(IV, 0, message, 0, 0, BLOCK_LEN, PARENT | (root ? ROOT : 0), out, outAt);
}

/**
 * The output of a parent node read where it lies: the NODE_LEN bytes at `bytes[at..]`, the left CV then the right
 * (§2.5). With `root`, the output words are the digest (§2.6).
 */
export function nodeOutput(bytes, at, root, out, outAt = 0) {
  loadWords(message, 0, bytes, at, BLOCK_WORDS);
  compress(IV, 0, message, 0, 0, BLOCK_LEN, PARENT | (root ? ROOT : 0), out, outAt);
}

/**
 * The output of the subtree over the `length` bytes at `bytes[at..]`, whose first chunk is number `firstChunk`, to
 * `out[outAt..]`. The subtree must be one the content's tree has: `firstChunk` a multiple of a power of two at least
 * the subtree's chunk count, or the content's right edge. Chunks are merged lazily as §2.1's tree requires: a chunk's
 * CV merges with the subtrees to its left that are as large as it only once a further chunk is known to follow, so
 * the last chunk and the final merges are left for the end, where the very last compression may carry ROOT.
 */
function subtree(bytes, at, length, firstChunk, root, out, outAt) {
  const chunks = chunkCount(length);
  if (chunks === 1) return chunk(bytes, at, length, firstChunk, root, out, outAt);
  let depth = 0;
  for (let i = 0, o = at; i < chunks - 1; i++, o += CHUNK_LEN) {
    chunk(bytes, o, CHUNK_LEN, firstChunk + i, false, stack, depth * CV_WORDS);
    depth++;
    // Each trailing zero bit of the count of chunks done is a pair of equal subtrees that now merge.
    for (let done = i + 1; done % 2 === 0; done /= 2) {
      depth--;
      parent(stack, (depth - 1) * CV_WORDS, stack, depth * CV_WORDS, false, stack, (depth - 1) * CV_WORDS);
    }
  }
  const lastAt = (chunks - 1) * CHUNK_LEN;
  chunk(bytes, at + lastAt, length - lastAt, firstChunk + chunks - 1, false, stack, depth * CV_WORDS);
  // The subtrees still pending each become the left half of a parent, right to left, up to the subtree's top.
  for (let d = depth - 1; d > 0; d--) parent(stack, d * CV_WORDS, stack, (d + 1) * CV_WORDS, false, stack, d * CV_WORDS);
  parent(stack, 0, stack, CV_WORDS, root, out, outAt);
}

/** The chaining value of an aligned subtree (see `subtree`) to `out[outAt..]`; a new Uint32Array when `out` is not given. */
export function subtreeCV(bytes, at, length, firstChunk, out = new Uint32Array(CV_WORDS), outAt = 0) {
  subtree(bytes, at, length, firstChunk, false, out, outAt);
  return out;
}

/** The root output words of the whole content `bytes[at..at + length]`: its digest as eight words (§2.6). */
export function rootWords(bytes, at = 0, length = bytes.length - at, out = new Uint32Array(CV_WORDS), outAt = 0) {
  subtree(bytes, at, length, 0, true, out, outAt);
  return out;
}

/** κ of `bytes`: the 32-byte BLAKE3 digest, from BLAKE3's own tree. */
export function rootOf(bytes) {
  const digest = new Uint8Array(OUT_LEN);
  storeWords(digest, 0, rootWords(bytes), 0, CV_WORDS);
  return digest;
}

/**
 * The chaining values of the content cut into frames of `frameSize` bytes (CHUNK_LEN times a power of two), the last
 * frame holding what remains: one CV per frame, eight words each. Each frame is a whole subtree of the content's tree,
 * because §2.1's left subtree is always a power of two of chunks, so splits fall on every aligned power of two.
 */
export function frameCVs(bytes, frameSize, length = bytes.length) {
  const frameChunks = frameSize / CHUNK_LEN;
  const frames = Math.ceil(chunkCount(length) / frameChunks);
  const cvs = new Uint32Array(frames * CV_WORDS);
  for (let i = 0; i < frames; i++) {
    const start = i * frameSize;
    subtree(bytes, start, Math.min(frameSize, length - start), i * frameChunks, false, cvs, i * CV_WORDS);
  }
  return cvs;
}

/**
 * The parent nodes above `count` leaves whose chaining values are `cvs` (eight words each), in pre-order: a node comes
 * before its left subtree's nodes, which come before its right subtree's. There are count − 1 nodes of NODE_LEN bytes.
 * In pre-order a node over leaves [lo, lo + n) whose left part has L leaves has its left child next and its right
 * child L positions on, so positions are found without any table. Also returns the root digest: the first node's
 * output with ROOT, or, for a single leaf, nothing, since a lone leaf's digest comes from its own bytes.
 */
export function nodesOver(cvs, count) {
  const nodes = new Uint8Array(Math.max(0, count - 1) * NODE_LEN);
  if (count < 2) return { nodes, root: null };
  const scratch = new Uint32Array(CV_WORDS);
  // Writes the CV of the subtree over leaves [lo, lo + n), whose own node (if any) sits at pre-order `position`, as
  // bytes to `dest[destAt..]`: into its parent's node, so each node is assembled in place by its children.
  const fill = (lo, n, position, dest, destAt) => {
    if (n === 1) return storeWords(dest, destAt, cvs, lo * CV_WORDS, CV_WORDS);
    const left = leftSize(n);
    const at = position * NODE_LEN;
    fill(lo, left, position + 1, nodes, at);
    fill(lo + left, n - left, position + left, nodes, at + OUT_LEN);
    nodeOutput(nodes, at, false, scratch);
    storeWords(dest, destAt, scratch, 0, CV_WORDS);
  };
  const left = leftSize(count);
  fill(0, left, 1, nodes, 0);
  fill(left, count - left, left, nodes, OUT_LEN);
  nodeOutput(nodes, 0, true, scratch);
  const root = new Uint8Array(OUT_LEN);
  storeWords(root, 0, scratch, 0, CV_WORDS);
  return { nodes, root };
}

export { CV_WORDS };
