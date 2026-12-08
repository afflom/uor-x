#!/usr/bin/env node
// The agreement guard for tree.mjs: its root must be prism-code's blake3 (which is checked against the official
// BLAKE3 test vectors) for every length tried, and the chaining values of aligned subtrees, joined by their parent
// nodes, must give that same root for every frame size.
//
//   node app/host/blocks/tree-test.mjs
import { blake3 } from "prism-code";
import {
  CHUNK_LEN, BLOCK_LEN, CV_WORDS, NODE_LEN, chunkCount, frameCVs, leftSize, nodesOver, rootOf,
} from "./tree.mjs";
import { pattern, same } from "./test-content.mjs";

// The official vectors' first case: the empty input's digest.
const EMPTY_DIGEST = "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262";

let failures = 0;
const check = (ok, what) => {
  if (!ok) {
    failures++;
    console.error(`FAIL ${what}`);
  }
};
const hex = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");

// leftSize is the largest power of two strictly below n.
for (let n = 2; n <= CHUNK_LEN; n++) {
  let p = 1;
  while (p * 2 < n) p *= 2;
  check(leftSize(n) === p, `leftSize(${n}) is ${leftSize(n)}, not ${p}`);
}
for (const bits of [31, 32, 33, 40, 52]) {
  check(leftSize(2 ** bits) === 2 ** (bits - 1), `leftSize(2^${bits})`);
  check(leftSize(2 ** bits + 1) === 2 ** bits, `leftSize(2^${bits} + 1)`);
}
let threw = false;
try { leftSize(1); } catch { threw = true; }
check(threw, "leftSize(1) is refused");

check(hex(rootOf(new Uint8Array(0))) === EMPTY_DIGEST, "the empty input's digest is the official one");

// The official vectors' lengths, then lengths around blocks, chunks and powers of two of chunks, then odd lengths
// into the megabytes.
const lengths = new Set([0, 1, BLOCK_LEN - 1, BLOCK_LEN, BLOCK_LEN + 1]);
for (const chunks of [1, 2, 3, 4, 5, 6, 7, 8, 16, 31, 32, 100]) {
  for (const delta of [-1, 0, 1]) lengths.add(chunks * CHUNK_LEN + delta);
}
for (let k = 5; k <= 12; k++) for (const delta of [-1, 1]) lengths.add(CHUNK_LEN * 2 ** k + delta);
for (const odd of [1_000_003, 3_333_331, 5_000_011]) lengths.add(odd);
const largest = Math.max(...lengths);
const all = pattern(largest);
for (const length of [...lengths].sort((a, b) => a - b)) {
  const bytes = all.subarray(0, length);
  check(same(rootOf(bytes), blake3(bytes)), `root of ${length} bytes agrees with prism-code's blake3`);
}

// Frames joined by their parent nodes give the root, for every frame size from one chunk up past the content.
const frameLengths = [0, 1, CHUNK_LEN, CHUNK_LEN + 1, 5 * CHUNK_LEN + BLOCK_LEN + 1, 32 * CHUNK_LEN + 1, 100 * CHUNK_LEN - 1];
for (const length of frameLengths) {
  const bytes = all.subarray(0, length);
  const digest = blake3(bytes);
  for (let frameSize = CHUNK_LEN; frameSize <= 2 * chunkCount(length) * CHUNK_LEN; frameSize *= 2) {
    const cvs = frameCVs(bytes, frameSize);
    const count = cvs.length / CV_WORDS;
    const { nodes, root } = nodesOver(cvs, count);
    check(nodes.length === (count - 1) * NODE_LEN, `${count - 1} nodes over ${count} frames`);
    if (count > 1) check(same(root, digest), `frames of ${frameSize} bytes over ${length} bytes join to the root`);
    else check(same(rootOf(bytes), digest), `one frame of ${length} bytes is the root`);
  }
}

// Linear time: hashing eight times the bytes takes about eight times as long.
const small = new Uint8Array(2 * CHUNK_LEN * CHUNK_LEN);
const large = new Uint8Array(8 * small.length);
rootOf(small);
const time = (bytes) => {
  const start = performance.now();
  rootOf(bytes);
  return performance.now() - start;
};
const tSmall = time(small);
const tLarge = time(large);
const perByte = (tLarge / large.length) / (tSmall / small.length);
console.log(`tree: ${(large.length / CHUNK_LEN / CHUNK_LEN / (tLarge / 1000)).toFixed(0)} MiB/s over ${large.length} bytes; per-byte time ratio ${perByte.toFixed(2)}`);
check(perByte < 3, "hashing time grows linearly with length");

console.log(failures === 0 ? `tree: all checks pass (${lengths.size} lengths)` : `tree: ${failures} failures`);
process.exit(failures === 0 ? 0 : 1);
