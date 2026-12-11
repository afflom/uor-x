#!/usr/bin/env node
// Memory channels (host/blocks/channel.mjs) checked: one channel set laid out at the units of a wasm host, a cache
// line, a VLEN-8192 RISC-V host and a unit wider than any channel gives every channel at a multiple of its unit, the same column κ and
// the same manifest κ; padding is zero and outside κ; channels are read and written whole through typed-array views;
// an arena in a WebAssembly.Memory grows by pages and keeps its channels.
//
//   node app/host/blocks/channel-test.mjs
//
// Exits 1 when any check fails.
import { column, columnKappa, elementsOf, manifestOf, textOf } from "./content.mjs";
import { Arena, layoutChannels } from "./channel.mjs";

let failures = 0;
function check(ok, what) {
  if (!ok) {
    failures++;
    console.log(`FAIL ${what}`);
  }
}
const same = (a, b) => a.length === b.length && Array.from(a).every((x, i) => x === b[i]);
const refuses = (f) => {
  try {
    f();
    return false;
  } catch {
    return true;
  }
};

const columns = {
  steps: column({ bits: 64 }, new BigUint64Array([1n, 2n, 3n])),
  flags: column({ bits: 1 }, [1, 0, 1, 1]),
  odd: column({ bits: 24 }, [0xabcdef, 7]),
  wide: column({ bits: 200 }, [(1n << 199n) | 5n]),
  words: column({ variable: true }, ["", "lane", "", "κ"]),
  nothing: column({ variable: true }, []),
  // A tuple's fields' names, as a column plan gives them: an object lists the integer-like "1" before "0.x", which
  // sorts first.
  "0.x": column({ bits: 8 }, [5]),
  1: column({ bits: 8 }, [3, 4]),
};
const expected = manifestOf(columns).kappa;
const parts = (channels) => Object.entries(channels).flatMap(([name, c]) => (c.ends ? [[`${name}.ends`, c.ends], [`${name}.data`, c.data]] : [[name, c]]));

// The units: 16 (wasm v128), 64 (a cache line), 1024 (RISC-V VLEN 8192 bits), 8192 (larger than any channel here).
const kappas = new Map();
for (const unit of [16, 64, 1024, 8192]) {
  const { arena, channels } = Arena.lay(columns, unit);
  const layout = layoutChannels(columns, unit);
  check(arena.buffer.byteLength >= layout.byteLength && arena.next === layout.byteLength, `unit ${unit}: storage is the layout's length`);
  check(manifestOf(channels).kappa === expected, `unit ${unit}: manifest κ is the encoded set's`);
  const placed = new Map(parts(channels));
  for (const [name, at] of parts(layout.channels)) {
    const channel = placed.get(name);
    check(channel.offset === at.offset && channel.byteLength === at.byteLength, `unit ${unit}: ${name} lies where layoutChannels says`);
    check(channel.offset % unit === 0 && channel.byteLength % unit === 0, `unit ${unit}: ${name} is unit-aligned`);
    check(channel.byteLength - channel.contentLength < unit || channel.contentLength === 0, `unit ${unit}: ${name} pads less than a unit`);
    const k = channel.kappa();
    if (kappas.has(name)) check(kappas.get(name) === k, `unit ${unit}: ${name} has the same κ as at the other units`);
    kappas.set(name, k);
    // Padding is zero, and writing into it leaves κ as it was.
    const padding = new Uint8Array(arena.buffer, channel.offset + channel.contentLength, channel.byteLength - channel.contentLength);
    check(padding.every((b) => b === 0), `unit ${unit}: ${name} padding is zero`);
    padding.fill(0xff);
    check(channel.kappa() === k, `unit ${unit}: ${name} padding is outside κ`);
  }
  check(manifestOf(channels).kappa === expected, `unit ${unit}: manifest κ after dirtying padding`);
  check(same(elementsOf(channels.words).map(textOf), ["", "lane", "", "κ"]), `unit ${unit}: variable column reads back`);
}
check(kappas.get("steps") === columnKappa(columns.steps.content), "a channel's κ is its column's");

// Rules read and write channels whole through views of their content.
const arena = new Arena(64);
const ints = arena.allocate({ bits: 64 }, 4);
const lanes = ints.view();
check(lanes instanceof BigUint64Array && lanes.length === 4, "a 64-bit channel views as BigUint64Array");
lanes.set([10n, 20n, 30n, 40n]);
check(ints.kappa() === columnKappa(column({ bits: 64 }, [10n, 20n, 30n, 40n]).content), "written through a view, κ is the column's");
const reals = ints.view(Float64Array);
reals.set([0.5, -2, 1e300, -0]);
check(same(elementsOf({ type: ints.type, count: ints.count, content: ints.bytes() }), new BigUint64Array(new Float64Array([0.5, -2, 1e300, -0]).buffer)), "a Float64Array view writes IEEE bit patterns");
check(refuses(() => arena.allocate({ bits: 24 }, 2).view()), "24-bit elements have no typed-array view");
check(arena.allocate({ bits: 16 }, 3).view() instanceof Uint16Array, "a 16-bit channel views as Uint16Array");
check(refuses(() => arena.allocate({ variable: true }, 1)), "a variable column is placed, not allocated");

// A given buffer that holds old bytes: the arena zeroes what it reserves.
const dirty = new ArrayBuffer(256);
new Uint8Array(dirty).fill(0xee);
const onDirty = new Arena(64, { memory: dirty });
const small = onDirty.place(column({ bits: 8 }, [1, 2, 3]));
check(same(new Uint8Array(dirty, small.offset, small.byteLength), [1, 2, 3, ...new Array(61).fill(0)]), "padding in a given buffer is zeroed");
check(refuses(() => onDirty.allocate({ bits: 8 }, 512)), "a fixed given buffer refuses a channel past its end");

// A WebAssembly.Memory arena grows by whole pages, starts past what the module uses, and its channels follow it.
const memory = new WebAssembly.Memory({ initial: 1 });
const inWasm = new Arena(16, { memory, start: 100 });
const first = inWasm.place(column({ bits: 32 }, new Uint32Array([7, 8, 9])));
check(first.offset === 112, "a wasm arena starts at the first unit at or past its start");
const pageBytes = memory.buffer.byteLength;
const large = inWasm.allocate({ bits: 8 }, pageBytes);
check(memory.buffer.byteLength > pageBytes && large.offset % 16 === 0, "a wasm arena grows its memory");
check(same(first.view(), [7, 8, 9]), "a channel reads its content after its memory grows");

console.log(failures === 0 ? "channel: all checks pass" : `channel: ${failures} checks fail`);
process.exit(failures === 0 ? 0 : 1);
