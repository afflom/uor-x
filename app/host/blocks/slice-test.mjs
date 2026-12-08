#!/usr/bin/env node
// On-demand reads by κ: any range of a content reads the right bytes, a small range of a large content fetches a
// small fraction of it, a second read fetches only what the first did not, and a source that lies about any node
// or frame is caught.
//
//   node app/host/blocks/slice-test.mjs
import { blake3 } from "prism-code";
import { CHUNK_LEN, NODE_LEN, leftSize } from "./tree.mjs";
import { TRANSPORTS, transportNamed } from "./frame.mjs";
import { openContent, sourceOf } from "./slice.mjs";
import { pattern, same } from "./test-content.mjs";

let failures = 0;
let checks = 0;
const check = (ok, what) => {
  checks++;
  if (!ok) {
    failures++;
    console.error(`FAIL ${what}`);
  }
};
const refuses = async (promise, starts, what) => {
  try {
    await promise;
    check(false, `${what}: refused`);
  } catch (e) {
    check(e.message.startsWith(starts), `${what}: refused as "${e.message}"`);
  }
};

// Ranges around frame and chunk edges, on every transport's layout, for several lengths.
for (const transport of TRANSPORTS) {
  for (const length of [0, 1, CHUNK_LEN, CHUNK_LEN + 1, 37 * CHUNK_LEN + 5, 300 * CHUNK_LEN + 1]) {
    const content = pattern(length);
    const source = sourceOf(content, transport);
    check(same(source.kappa, blake3(content)), `${transport.name}: the source's κ is BLAKE3 of ${length} bytes`);
    const reader = openContent(source.kappa, source);
    const F = source.frameSize;
    const edges = [0, 1, CHUNK_LEN - 1, CHUNK_LEN, F - 1, F, F + 1, 2 * F, length - 1, length].filter((x) => x >= 0 && x <= length);
    for (const start of edges) {
      for (const end of edges) {
        if (end < start) continue;
        const got = await reader.read(start, end);
        check(same(got, content.subarray(start, end)), `${transport.name}: bytes ${start}..${end} of ${length}`);
      }
    }
  }
}

// A small read of a large content fetches a small part of it, and a repeat fetches nothing more.
{
  const transport = transportNamed("webrtc-data-channel");
  const length = 8 * CHUNK_LEN * CHUNK_LEN + 3;
  const content = pattern(length);
  const source = sourceOf(content, transport);
  const reader = openContent(source.kappa, source);
  const start = Math.floor(length / 3);
  const end = start + CHUNK_LEN;
  check(same(await reader.read(start, end), content.subarray(start, end)), "a 1 KiB read in the middle of 8 MiB");
  // A range inside one frame fetches that frame and one node per level of the tree above the frames.
  const frames = Math.ceil(length / source.frameSize);
  const depth = Math.ceil(Math.log2(frames));
  check(reader.fetched <= 2 * source.frameSize + 2 * depth * NODE_LEN, `fetched ${reader.fetched} bytes for a 1 KiB read`);
  console.log(`slice: a ${end - start}-byte read of ${length} bytes fetched ${reader.fetched} bytes (${(100 * reader.fetched / length).toFixed(3)}%) in ${reader.fetches} fetches`);
  const before = reader.fetched;
  await reader.read(start + 1, end - 1);
  check(reader.fetched === before, "a second read inside what was read fetches nothing");
  // The whole content, read after, fetches each node and frame once.
  check(same(await reader.read(0, length), content), "the whole content reads back");
  check(reader.fetched === length + (frames - 1) * NODE_LEN, `everything fetched once: ${reader.fetched}`);
}

// A source that lies is caught: each node and each frame in turn is forged with one flipped byte.
{
  const transport = transportNamed("udp-ipv6-unfragmented");
  const length = 40 * CHUNK_LEN + 9;
  const content = pattern(length);
  const honest = sourceOf(content, transport);
  const frames = Math.ceil(length / honest.frameSize);
  const forge = (bytes) => {
    const out = Uint8Array.from(bytes);
    out[out.length >> 1] ^= 1;
    return out;
  };
  for (let position = 0; position < frames - 1; position++) {
    const liar = { ...honest, node: (p) => (p === position ? forge(honest.node(p)) : honest.node(p)) };
    // Find a frame under this node: walk the pre-order positions to the node's leftmost leaf.
    let at = 0, lo = 0, span = frames;
    while (at !== position) {
      const left = leftSize(span);
      if (position < at + left) { at += 1; span = left; } else { at += left; lo += left; span -= left; }
    }
    await refuses(openContent(honest.kappa, liar).read(lo * honest.frameSize, lo * honest.frameSize + 1), `node ${position} `, `forged node ${position}`);
  }
  for (let index = 0; index < frames; index++) {
    const liar = { ...honest, frame: (i) => (i === index ? forge(honest.frame(i)) : honest.frame(i)) };
    await refuses(openContent(honest.kappa, liar).read(index * honest.frameSize, index * honest.frameSize + 1), `frame ${index} `, `forged frame ${index}`);
  }
  const wrong = Uint8Array.from(honest.kappa);
  wrong[0] ^= 1;
  await refuses(openContent(wrong, honest).read(0, 1), "node 0 ", "a wrong κ");
}

// A source that answers with promises, as a peer or a store would.
{
  const content = pattern(100 * CHUNK_LEN + 1);
  const honest = sourceOf(content, transportNamed("ipns-record"));
  const remote = { ...honest, node: async (p) => honest.node(p), frame: async (i) => honest.frame(i) };
  const reader = openContent(honest.kappa, remote);
  check(same(await reader.read(5, content.length - 5), content.subarray(5, content.length - 5)), "reads through promises");
}

console.log(failures === 0 ? `slice: all ${checks} checks pass` : `slice: ${failures} of ${checks} checks fail`);
process.exit(failures === 0 ? 0 : 1);
