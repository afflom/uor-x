#!/usr/bin/env node
// Frames on every transport in the table: content of lengths around chunk and frame boundaries goes through the
// sender and the receiver and arrives whole, at an offset in a larger destination; every frame fits its transport;
// a flipped byte in any frame is refused, naming that frame; unordered and addressed frames arrive shuffled and
// repeated, addressed ones carrying no index and told their place by the caller; and a content of several MiB shows
// the work is linear.
//
//   node app/host/blocks/frame-test.mjs
import { blake3 } from "prism-code";
import { CHUNK_LEN, NODE_LEN, OUT_LEN } from "./tree.mjs";
import { TRANSPORTS, frameAt, layout, receiver, sender, transportNamed } from "./frame.mjs";
import { pattern, same, shuffled } from "./test-content.mjs";

let failures = 0;
let checks = 0;
let tampered = 0;
const check = (ok, what) => {
  checks++;
  if (!ok) {
    failures++;
    console.error(`FAIL ${what}`);
  }
};
// A byte numbers 2^8 frames.
const BYTE_VALUES = 2 ** 8;
// Test sizes: tampering tries every frame of contents with at most this many frames, and the many-parent-frame case
// is built only where it stays under this many bytes, so the test runs in seconds.
const TAMPER_FRAMES = 64;
const TEST_CAP = 64 * CHUNK_LEN * CHUNK_LEN;

// The destination sits at an offset no frame size divides, inside a larger buffer, as a receiver with its own
// alignment would lay it.
const OFFSET = OUT_LEN + 1;

/** The frames of a sender with their indices, as a fetch by address knows them. */
const indexedFrames = (send) => [...send].map((bytes, index) => ({ bytes, index }));
/** Hands one frame to a receiver: with its index on an addressed transport, where the address says it. */
const hand = (receive, transport, { bytes, index }) => (transport.addressed ? receive.accept(bytes, index) : receive.accept(bytes));

/** Sends `content` over `transport` and receives it; returns the receiver's destination slice. */
function roundTrip(content, transport, { shuffle = false, repeat = false } = {}) {
  const send = sender(content, transport);
  let frames = indexedFrames(send);
  for (const { bytes } of frames) {
    check(bytes.length <= transport.limit, `${transport.name}: a frame of ${bytes.length} bytes fits ${transport.limit}`);
  }
  if (repeat) frames = frames.concat(frames.slice(0, Math.ceil(frames.length / 2)));
  if (shuffle) frames = shuffled(frames, content.length + 1);
  const destination = new Uint8Array(OFFSET + content.length + OFFSET);
  const receive = receiver(send.kappa, content.length, transport, destination, OFFSET);
  for (const frame of frames) hand(receive, transport, frame);
  check(receive.done, `${transport.name}: ${content.length} bytes all received`);
  check(receive.missing().length === 0, `${transport.name}: nothing missing`);
  check(same(send.kappa, blake3(content)), `${transport.name}: the sender's κ is BLAKE3 of the content`);
  return destination.subarray(OFFSET, OFFSET + content.length);
}

/** Flips one byte in each frame in turn and checks the receiver refuses that frame by name. */
function tamper(content, transport) {
  const send = sender(content, transport);
  const frames = indexedFrames(send);
  const plan = send.plan;
  for (let victim = 0; victim < frames.length; victim++) {
    if (frames[victim].bytes.length === plan.indexBytes) continue; // an empty content frame has no byte to flip
    // Flip a byte of the payload: the middle one, so both halves of a node and of a chunk get hit across frames.
    const forged = frames.map((f) => f);
    const bytes = Uint8Array.from(frames[victim].bytes);
    bytes[plan.indexBytes + Math.floor((bytes.length - plan.indexBytes) / 2)] ^= 1;
    forged[victim] = { bytes, index: victim };
    const order = transport.ordered ? forged : shuffled(forged, victim + 1);
    const destination = new Uint8Array(content.length);
    const receive = receiver(send.kappa, content.length, transport, destination);
    let error = null;
    for (const frame of order) {
      try {
        hand(receive, transport, frame);
      } catch (e) {
        error = e;
        break;
      }
    }
    if (error) tampered++;
    check(error !== null, `${transport.name}: flipped byte in frame ${victim} of ${frames.length} is refused`);
    if (error) {
      check(error.message.startsWith(`frame ${victim} (`), `${transport.name}: the refusal names frame ${victim}: ${error.message}`);
    }
    // The real frame is still accepted in its place.
    if (error && transport.ordered) {
      receive.accept(frames[victim].bytes);
      for (let i = victim + 1; i < frames.length; i++) receive.accept(frames[i].bytes);
      check(receive.done && same(destination, content), `${transport.name}: the stream resumes with the real frame ${victim}`);
    }
  }
}

// The layouts, as derived.
for (const transport of TRANSPORTS) {
  const plan = layout(CHUNK_LEN * CHUNK_LEN, transport);
  console.log(
    `${transport.name}: limit ${transport.limit}, ${transport.ordered ? "ordered" : transport.addressed ? "addressed" : "unordered"}; for 1 MiB: frame ${plan.frameSize} bytes, ` +
      `${plan.contentFrames} content frames, ${plan.parentFrames} parent frames of up to ${plan.nodesPerFrame} nodes, index ${plan.indexBytes} bytes`,
  );
}

// The WebRTC layout is RFC 8831's 16 KiB, all of it content: no header on an ordered transport.
{
  const plan = layout(CHUNK_LEN * CHUNK_LEN, transportNamed("webrtc-data-channel"));
  check(plan.frameSize === transportNamed("webrtc-data-channel").limit, "WebRTC frames are the whole 16 KiB");
  check(plan.indexBytes === 0, "WebRTC ordered frames carry no index");
  check(plan.nodesPerFrame * NODE_LEN === plan.frameSize, "WebRTC parent frames are whole nodes filling the limit");
}
// The unordered index is the least that numbers every frame.
for (const transport of TRANSPORTS.filter((t) => !t.ordered && !t.addressed)) {
  for (const length of [0, CHUNK_LEN, 300 * CHUNK_LEN, 70_000 * CHUNK_LEN]) {
    const plan = layout(length, transport);
    check(plan.count <= BYTE_VALUES ** plan.indexBytes, `${transport.name}: ${plan.count} frames are numbered by ${plan.indexBytes} bytes`);
    if (plan.indexBytes > 0) {
      const narrower = plan.indexBytes - 1;
      check(plan.count > BYTE_VALUES ** narrower || length === 0, `${transport.name}: ${plan.indexBytes} index bytes are the least for ${length}`);
    }
  }
}
// An addressed transport's frames carry no index, and a frame is the largest whole subtree within the limit: Bitswap's
// 2 MiB is itself a power of two of chunks, so its frames are the whole 2 MiB, content and nodes alike.
for (const transport of TRANSPORTS.filter((t) => t.addressed)) {
  const plan = layout(Number.MAX_SAFE_INTEGER, transport);
  check(plan.indexBytes === 0, `${transport.name}: addressed frames carry no index`);
  check(plan.frameSize <= transport.limit && 2 * plan.frameSize > transport.limit, `${transport.name}: a ${plan.frameSize}-byte frame is the largest whole subtree within ${transport.limit}`);
}
{
  const bitswap = transportNamed("bitswap-block");
  const plan = layout(Number.MAX_SAFE_INTEGER, bitswap);
  check(plan.frameSize === bitswap.limit, "Bitswap frames are the whole 2 MiB");
  check(plan.nodesPerFrame * NODE_LEN === bitswap.limit, "Bitswap parent frames are whole nodes filling 2 MiB");
}
// An addressed frame handed in under another frame's address is refused, naming that address; one handed in with no
// address is refused; the right frames under their addresses complete the content.
{
  const transport = transportNamed("ipns-record");
  const content = pattern(9 * layout(Number.MAX_SAFE_INTEGER, transport).frameSize + 5);
  const send = sender(content, transport);
  const receive = receiver(send.kappa, content.length, transport, new Uint8Array(content.length));
  const last = send.plan.count - 1;
  for (let i = 0; i < send.plan.parentFrames; i++) receive.accept(send.frame(i), i);
  let error = null;
  try { receive.accept(send.frame(last - 1).subarray(0, send.frame(last).length), last); } catch (e) { error = e; }
  check(error && error.message.startsWith(`frame ${last} (`), `a frame under another's address is refused: ${error?.message}`);
  error = null;
  try { receive.accept(send.frame(last)); } catch (e) { error = e; }
  check(error !== null, "an addressed frame with no address is refused");
  for (let i = send.plan.parentFrames; i <= last; i++) receive.accept(send.frame(i), i);
  check(receive.done, "the right frames under their addresses complete the content");
}

// Frame descriptions cover the content exactly, in order.
{
  const plan = layout(5 * CHUNK_LEN * CHUNK_LEN + 7, transportNamed("udp-ipv6-unfragmented"));
  let next = 0;
  let nodes = 0;
  for (let i = 0; i < plan.count; i++) {
    const f = frameAt(plan, i);
    if (f.kind === "parent") nodes += f.nodes;
    else {
      check(f.start === next, `frame ${i} starts where frame ${i - 1} ended`);
      next = f.end;
    }
  }
  check(next === plan.length && nodes === plan.nodeCount, "frames cover the content and the nodes");
}

// Round trips around chunk and frame boundaries, on every transport.
for (const transport of TRANSPORTS) {
  const frameSize = layout(Number.MAX_SAFE_INTEGER, transport).frameSize;
  const lengths = new Set([0, 1, CHUNK_LEN - 1, CHUNK_LEN, CHUNK_LEN + 1, 3 * CHUNK_LEN + 1]);
  if (Number.isFinite(transport.limit)) {
    for (const frames of [1, 2, 3, 5]) for (const delta of [-1, 0, 1]) lengths.add(frames * frameSize + delta);
    // Enough frames that the parent nodes need more than one frame.
    const nodesPerFrame = layout(Number.MAX_SAFE_INTEGER, transport).nodesPerFrame;
    if ((nodesPerFrame + 2) * frameSize <= TEST_CAP) lengths.add((nodesPerFrame + 2) * frameSize + CHUNK_LEN + 1);
  }
  const all = pattern(Math.max(...lengths));
  for (const length of lengths) {
    const content = all.subarray(0, length);
    const plan = layout(length, transport);
    if (transport.ordered) {
      check(same(roundTrip(content, transport), content), `${transport.name}: ${length} bytes round trip`);
    } else {
      check(same(roundTrip(content, transport, { shuffle: true, repeat: true }), content), `${transport.name}: ${length} bytes round trip shuffled and repeated`);
    }
    // Tampering, on the lengths whose frames stay few enough to try every one.
    if (plan.count <= TAMPER_FRAMES) tamper(content, transport);
  }
}

// A lost frame on an unordered transport is listed as missing, and sending it again completes the content.
{
  const transport = transportNamed("udp-ipv6-unfragmented");
  const content = pattern(40 * CHUNK_LEN + 3);
  const send = sender(content, transport);
  const destination = new Uint8Array(content.length);
  const receive = receiver(send.kappa, content.length, transport, destination);
  const lost = [0, send.plan.parentFrames + 2];
  for (let i = 0; i < send.plan.count; i++) if (!lost.includes(i)) receive.accept(send.frame(i));
  check(!receive.done, "a lost frame leaves the content incomplete");
  check(receive.missing().join() === lost.join(), `the lost frames are listed: ${receive.missing()}`);
  for (const i of receive.missing()) receive.accept(send.frame(i));
  check(receive.done && same(destination, content), "sending the lost frames again completes the content");
}

// A wrong κ or a wrong length is refused at the first frame.
{
  const transport = transportNamed("webrtc-data-channel");
  const content = pattern(40 * CHUNK_LEN);
  const send = sender(content, transport);
  const wrong = Uint8Array.from(send.kappa);
  wrong[0] ^= 1;
  const receive = receiver(wrong, content.length, transport, new Uint8Array(content.length));
  let error = null;
  try { receive.accept(send.frame(0)); } catch (e) { error = e; }
  check(error && error.message.startsWith("frame 0 ("), "a wrong κ is refused at frame 0");
}

// Linear: eight times the content takes about eight times as long, sender and receiver together.
{
  const transport = transportNamed("webrtc-data-channel");
  const run = (content) => {
    const start = performance.now();
    const send = sender(content, transport);
    const receive = receiver(send.kappa, content.length, transport, new Uint8Array(content.length));
    for (const frame of send) receive.accept(frame);
    check(receive.done, `${content.length} bytes arrive`);
    return performance.now() - start;
  };
  const small = pattern(2 * CHUNK_LEN * CHUNK_LEN);
  const large = pattern(8 * small.length);
  run(small);
  run(small);
  const tSmall = run(small);
  const tLarge = run(large);
  const ratio = (tLarge / large.length) / (tSmall / small.length);
  console.log(`frames: ${(large.length / CHUNK_LEN / CHUNK_LEN / (tLarge / 1000)).toFixed(0)} MiB/s sent and received over WebRTC frames (${large.length} bytes); per-byte time ratio ${ratio.toFixed(2)}`);
  check(ratio < 3, "framing time grows linearly with length");
}

console.log(failures === 0 ? `frame: all ${checks} checks pass (${tampered} forged frames refused)` : `frame: ${failures} of ${checks} checks fail`);
process.exit(failures === 0 ? 0 : 1);
