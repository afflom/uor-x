#!/usr/bin/env node
// The compiler's column plans (rust/intake `uorx-columns`, docs/completeness.md C11) checked as memory channels
// (host/blocks/channel.mjs, B3). Every type of every plan the test packages wrote (rust/intake/tests/packages.rs writes
// each intake's plan beside its build, rust/intake/target/tmp/<package>/<crate>.columns.json, and commits only its
// κ), or of the plan files given as arguments: its columns, as the plan gives them ({type, count} per value), go
// straight into layoutChannels for a run of values, and sample values round-trip through encodeColumn/decodeColumn,
// laid out at several units with the same κ. Every type whose columns are all integers, floats and tags is also taken
// through rustc's own layout and back: valid column values are written into an array of rustc-laid-out values at the
// offsets the plan gives (array of structs), tags encoded as the plan says rustc stores them (direct discriminants or
// a niche), read back into columns (struct of arrays), and written again, byte for byte.
//
//   node app/host/blocks/columns-test.mjs [PLAN.columns.json ...]
//
// Exits 1 when any check fails, or when there is no plan (run `cargo test --test packages` in rust/intake first).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { column, decodeColumn, encodeColumn, manifestOf } from "./content.mjs";
import { Arena, layoutChannels } from "./channel.mjs";
import { hostUnits } from "./host.mjs";
import { generator } from "./test-content.mjs";

let failures = 0;
function check(ok, what) {
  if (!ok) {
    failures++;
    console.log(`FAIL ${what}`);
  }
}

// The directory the test packages build in (rust/intake's CARGO_TARGET_TMPDIR), one directory per package.
const BUILDS = new URL("../../../rust/intake/target/tmp/", import.meta.url);
const PLAN_SUFFIX = ".columns.json";
const SCHEMA = "uor-x/columns/3";
// How many values of each type the test lays out: several, so that a column's elements of different values are
// told apart.
const VALUES = 5;
// The units: this host's own (host.mjs), and those channel-test.mjs takes: 16 (wasm v128), 64 (a cache line), 1024
// (RISC-V VLEN 8192 bits).
const host = await hostUnits();
const UNITS = [...new Set([host.unit, 16, 64, 1024])];
// A byte's bits and values, for reading and writing rustc's little-endian scalars.
const BYTE_BITS = 8n;
const BYTE_MASK = (1n << BYTE_BITS) - 1n;
// The generator's draws are 64-bit words.
const WORD_BITS = 64n;
// The largest integer content.mjs takes as a Number: an IEEE double's significand.
const SAFE_BITS = 53;

const next = generator(1);
const kindOf = (leaf) => (typeof leaf === "string" ? leaf : Object.keys(leaf)[0]);
const mask = (bits) => (1n << BigInt(bits)) - 1n;

/** A draw of `bits` uniform bits, as a BigInt. */
function draw(bits) {
  let v = 0n;
  for (let have = 0n; have < BigInt(bits); have += WORD_BITS) v = (v << WORD_BITS) | next();
  return v & mask(bits);
}

/** A draw in `0..=end`. */
const below = (end) => (end === 0n ? 0n : draw(end.toString(2).length) % (end + 1n));

/** Elements as content.mjs takes them: numbers up to its safe width, BigInt above. */
const asElement = (bits, v) => (bits <= SAFE_BITS ? Number(v) : v);

/** Random bytes for a variable column's element: up to as many bytes as there are values. */
function byteString() {
  const out = new Uint8Array(Number(below(BigInt(VALUES))));
  for (let i = 0; i < out.length; i++) out[i] = Number(draw(Number(BYTE_BITS)));
  return out;
}

const sameElements = (a, b) => a.length === b.length && Array.from(a).every((x, i) => (ArrayBuffer.isView(x) ? Buffer.from(x).equals(Buffer.from(b[i])) : BigInt(x) === BigInt(b[i])));

/** Every element offset of a column in one value, in its element order (arrays outermost first). */
function offsetsOf(from) {
  let at = [from.offset];
  for (const { stride, count } of from.repeat ?? []) at = at.flatMap((o) => Array.from({ length: count }, (_, i) => o + i * stride));
  return at;
}

function readScalar(image, at, bytes) {
  let v = 0n;
  for (let i = bytes - 1; i >= 0; i--) v = (v << BYTE_BITS) | BigInt(image[at + i]);
  return v;
}

function writeScalar(image, at, bytes, v) {
  for (let i = 0; i < bytes; i++) image[at + i] = Number((v >> (BigInt(i) * BYTE_BITS)) & BYTE_MASK);
}

/** A tag's raw value in rustc's layout for variant `v`, or null where the untagged variant's payload holds it. */
function encodeTag(tag, bits, v) {
  if (tag.encoding.direct) return BigInt(tag.encoding.direct.values[Number(v)]);
  const { untagged, first, start } = tag.encoding.niche;
  if (v === BigInt(untagged)) return null;
  return (BigInt(start) + v - BigInt(first)) & mask(bits);
}

/** The variant a raw tag in rustc's layout stores. */
function decodeTag(tag, bits, raw) {
  if (tag.encoding.direct) return BigInt(tag.encoding.direct.values.findIndex((value) => BigInt(value) === raw));
  const { untagged, first, last, start } = tag.encoding.niche;
  const relative = (raw - BigInt(start)) & mask(bits);
  return relative <= BigInt(last - first) ? BigInt(first) + relative : BigInt(untagged);
}

/**
 * A type whose columns are all integers, floats and tags, through rustc's layout: valid columns are written into
 * VALUES values laid out as rustc lays them out, read back, and written again. Gives whether the type was taken.
 */
function asRustc(ty, p) {
  const entries = Object.entries(p.columns);
  if (entries.length === 0 || !entries.every(([, c]) => ["int", "float", "tag"].includes(kindOf(c.from.leaf)))) return false;
  // Tags before the columns they hold, outermost first.
  entries.sort(([, a], [, b]) => (a.from.when ?? []).length - (b.from.when ?? []).length || kindOf(b.from.leaf).localeCompare(kindOf(a.from.leaf)));
  const byName = Object.fromEntries(entries);
  // Whether element k of column c is held under the variants its tags select in `cols`.
  const held = (cols, c, k) =>
    (c.from.when ?? []).every(({ tag, variant }) => {
      const per = c.count / byName[tag].count;
      return cols[tag][Math.floor(k / per)] === BigInt(variant);
    });
  // Valid columns: each tag a variant, each integer in its valid range, each float any bit pattern; zero where held
  // by another variant.
  const cols = {};
  for (const [name, c] of entries) {
    const leaf = c.from.leaf;
    cols[name] = Array.from({ length: c.count * VALUES }, (_, k) => {
      if (!held(cols, c, k)) return 0n;
      switch (kindOf(leaf)) {
        case "tag":
          return below(BigInt(leaf.tag.variants - 1));
        case "int": {
          const { signed, start, end } = leaf.int;
          if (signed) return draw(c.from.bytes * Number(BYTE_BITS));
          return BigInt(start) <= BigInt(end) ? BigInt(start) + below(BigInt(end) - BigInt(start)) : below(BigInt(end));
        }
        default:
          return draw(c.type.bits);
      }
    });
  }
  const width = (c) => c.from.bytes * Number(BYTE_BITS);
  const write = (cols) => {
    const image = new Uint8Array(p.size * VALUES);
    for (const [name, c] of entries) {
      const offsets = offsetsOf(c.from);
      for (let v = 0; v < VALUES; v++) {
        offsets.forEach((o, j) => {
          const k = v * offsets.length + j;
          if (!held(cols, c, k)) return;
          const tag = c.from.leaf.tag;
          const raw = tag ? encodeTag(tag, width(c), cols[name][k]) : cols[name][k];
          if (raw !== null) writeScalar(image, v * p.size + o, c.from.bytes, raw);
        });
      }
    }
    return image;
  };
  const read = (image) => {
    const out = {};
    for (const [name, c] of entries) {
      const offsets = offsetsOf(c.from);
      out[name] = new Array(c.count * VALUES).fill(0n);
      for (let v = 0; v < VALUES; v++) {
        offsets.forEach((o, j) => {
          const k = v * offsets.length + j;
          if (!held(out, c, k)) return;
          const raw = readScalar(image, v * p.size + o, c.from.bytes);
          const tag = c.from.leaf.tag;
          out[name][k] = tag ? decodeTag(tag, width(c), raw) : raw & mask(c.type.bits);
        });
      }
    }
    return out;
  };
  const image = write(cols);
  const back = read(image);
  for (const [name, c] of entries) {
    check(sameElements(back[name], cols[name]), `${ty}: ${name} reads back from rustc's layout`);
    const kappaOf = (xs) => manifestOf({ [name]: column(c.type, xs.map((x) => asElement(c.type.bits, x))) }).kappa;
    check(kappaOf(back[name]) === kappaOf(cols[name]), `${ty}: ${name} has its κ`);
  }
  check(Buffer.from(write(back)).equals(Buffer.from(image)), `${ty}: written again, rustc's bytes are the same`);
  return true;
}

let types = 0;
let laidAsRustc = 0;
/** The plans the test packages wrote: each package directory's `*.columns.json`. */
function writtenPlans() {
  if (!existsSync(BUILDS)) return [];
  return readdirSync(BUILDS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => {
      const dir = new URL(`${d.name}/`, BUILDS);
      return readdirSync(dir).filter((f) => f.endsWith(PLAN_SUFFIX)).map((f) => new URL(f, dir));
    });
}
const given = process.argv.slice(2);
const files = given.length > 0 ? given : writtenPlans();
check(files.length > 0, "plans are found (run cargo test --test packages in rust/intake first)");
for (const file of files) {
  const plan = JSON.parse(readFileSync(file, "utf8"));
  check(plan.schema === SCHEMA, `${file}: the plan's schema`);
  // Plans are keyed by intake type id; a type's name labels the messages.
  for (const p of Object.values(plan.types)) {
    const ty = p.name;
    types++;
    // The plan's columns for VALUES values, and sample columns of that many: random elements of each column's width.
    const planned = {};
    const encoded = {};
    for (const [name, c] of Object.entries(p.columns)) {
      const n = c.count * VALUES;
      const elements = c.type.variable ? Array.from({ length: n }, byteString) : Array.from({ length: n }, () => asElement(c.type.bits, draw(c.type.bits)));
      encoded[name] = column(c.type, elements);
      planned[name] = c.type.variable ? encoded[name] : { type: c.type, count: n };
      const back = decodeColumn(c.type, n, c.type.variable ? encoded[name] : encodeColumn(c.type, elements));
      check(sameElements(back, elements), `${ty}: ${name} round-trips through its content`);
    }
    const kappa = manifestOf(encoded).kappa;
    for (const unit of UNITS) {
      const fromPlan = layoutChannels(planned, unit);
      const { arena, channels } = Arena.lay(encoded, unit);
      check(fromPlan.byteLength === arena.next, `${ty} at ${unit}: the plan lays out as the encoded columns do`);
      for (const [name, at] of Object.entries(fromPlan.channels)) {
        const placed = channels[name];
        const pairs = at.ends ? [[at.ends, placed.ends], [at.data, placed.data]] : [[at, placed]];
        for (const [want, got] of pairs) check(want.offset === got.offset && want.contentLength === got.contentLength, `${ty} at ${unit}: ${name} lies where the plan puts it`);
      }
      check(manifestOf(channels).kappa === kappa, `${ty} at ${unit}: the channels' κ is the columns'`);
    }
    if (plan.endian === "little" && asRustc(ty, p)) laidAsRustc++;
  }
}

console.log(failures === 0 ? `columns: all checks pass (${types} types laid out as channels at units ${UNITS.join(", ")}, ${laidAsRustc} through rustc's layout and back)` : `columns: ${failures} checks fail`);
process.exit(failures === 0 ? 0 : 1);
