#!/usr/bin/env node
// The canonical content form (host/blocks/content.mjs) checked: round trips at bit counts on both sides of every byte
// and word boundary, refusal of elements that do not fit, the little-endian byte order, variable columns with empty
// elements and empty columns, and channel sets kept in a κ store and read back checked.
//
//   node app/host/blocks/content-test.mjs
//
// Exits 1 when any check fails.
import { kappa } from "prism-code";
import { bitLength, byteWidth, column, columnKappa, decodeColumn, elementsOf, encodeColumn, getChannels, manifestOf, putChannels, textOf } from "./content.mjs";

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

// Elements spread over a bit count's whole range: its ends, and values drawn from κ digests, so they are fixed.
function samples(bits) {
  const top = (1n << BigInt(bits)) - 1n;
  const out = [0n, top, top >> 1n, 1n & top];
  for (let i = 0; i < 6; i++) {
    const digest = kappa(new TextEncoder().encode(`${bits}/${i}`));
    out.push(BigInt(`0x${digest.slice("blake3:".length)}`) & top);
  }
  return out;
}

for (const bits of [1, 7, 8, 9, 16, 24, 32, 53, 64, 65, 128, 200]) {
  const type = { bits };
  const width = byteWidth(bits);
  const values = samples(bits);
  const content = encodeColumn(type, values);
  check(content.length === values.length * width, `${bits} bits: content length`);
  const back = Array.from(decodeColumn(type, values.length, content), BigInt);
  check(same(back, values), `${bits} bits: round trip`);
  // Unused high bits of each element's last byte are zero.
  const spare = width * 8 - bits;
  for (let i = 0; i < values.length; i++) check(spare === 0 || content[(i + 1) * width - 1] >> (8 - spare) === 0, `${bits} bits: high bits of ${i} zero`);
  // Numbers give the same content as BigInt where every value is a safe integer.
  if (bits <= 53) check(same(encodeColumn(type, values.map(Number)), content), `${bits} bits: numbers and BigInt agree`);
  check(refuses(() => encodeColumn(type, [1n << BigInt(bits)])), `${bits} bits: refuses 2^bits`);
  check(refuses(() => encodeColumn(type, [-1n])), `${bits} bits: refuses -1n`);
  check(refuses(() => encodeColumn(type, [-1])), `${bits} bits: refuses -1`);
  check(refuses(() => encodeColumn(type, [0.5])), `${bits} bits: refuses 0.5`);
  if (bits < 53) check(refuses(() => encodeColumn(type, [2 ** bits])), `${bits} bits: refuses the number 2^bits`);
  // Content with a bit set at or above `bits` is not canonical and is refused on decoding.
  if (spare > 0) {
    const bad = content.slice();
    bad[width - 1] |= 0x80;
    check(refuses(() => decodeColumn(type, values.length, bad)), `${bits} bits: decoding refuses a high bit`);
  }
  check(refuses(() => decodeColumn(type, values.length + 1, content)), `${bits} bits: decoding refuses a wrong length`);
}

// Typed arrays whose element is exactly the bit count are the content as they stand (bit patterns, little-endian).
const typed = [
  [8, new Uint8Array([0, 1, 255])],
  [16, new Uint16Array([0, 0x0102, 0xffff])],
  [32, new Uint32Array([0, 0x01020304, 0xffffffff])],
  [64, new BigUint64Array([0n, 0x0102030405060708n, (1n << 64n) - 1n])],
];
for (const [bits, array] of typed) {
  const content = encodeColumn({ bits }, array);
  check(same(content, encodeColumn({ bits }, Array.from(array))), `${bits} bits: typed array and list agree`);
  const back = decodeColumn({ bits }, array.length, content);
  check(ArrayBuffer.isView(back) && same(back, Array.from(array)), `${bits} bits: decodes to a typed array`);
}
check(same(encodeColumn({ bits: 16 }, [0x0102]), [0x02, 0x01]), "16 bits are little-endian");
check(same(encodeColumn({ bits: 9 }, [0x1ff]), [0xff, 0x01]), "9 bits take two bytes, low first");
const floats = new Float64Array([1.5, -0, NaN]);
check(same(encodeColumn({ bits: 64 }, floats), new Uint8Array(floats.buffer)), "a Float64Array's bit patterns are its content");
const signed = new Int32Array([-1, 2]);
check(same(decodeColumn({ bits: 32 }, 2, encodeColumn({ bits: 32 }, signed)), [0xffffffff, 2]), "an Int32Array's two's complement patterns are its content");

// Variable columns: empty strings, an empty column, a column of empty strings, text and bytes mixed.
const words = ["", "a", "", "héllo", new Uint8Array([0, 255])];
const varCol = column({ variable: true }, words);
const total = 1 + new TextEncoder().encode("héllo").length + 2;
check(varCol.data.count === total && varCol.ends.type.bits === bitLength(total), "variable: ends' bits are the total's bit length");
const decoded = elementsOf(varCol);
check(same(decoded.slice(0, 4).map(textOf), words.slice(0, 4)) && same(decoded[4], words[4]), "variable: round trip");
const emptyCol = column({ variable: true }, []);
check(emptyCol.count === 0 && emptyCol.ends.type.bits === 0 && emptyCol.ends.content.length === 0 && emptyCol.data.content.length === 0, "variable: an empty column is empty");
check(elementsOf(emptyCol).length === 0, "variable: an empty column decodes to none");
const blanks = column({ variable: true }, ["", "", ""]);
check(blanks.ends.type.bits === 0 && blanks.ends.count === 3 && blanks.ends.content.length === 0, "variable: all-empty ends take 0 bits");
check(same(elementsOf(blanks).map(textOf), ["", "", ""]), "variable: all-empty round trip");
check(same(encodeColumn({ variable: true }, words).ends.content, varCol.ends.content), "variable: encodeColumn and column agree");

// A channel set: the manifest names each column's bits, count and κ; κ is of content only.
const columns = {
  zeta: column({ bits: 7 }, [1, 2, 3]),
  alpha: column({ bits: 64 }, [5n]),
  names: varCol,
  none: emptyCol,
};
const manifest = manifestOf(columns);
const parsed = JSON.parse(new TextDecoder().decode(manifest.bytes));
check(parsed.schema === "uor-x/channels/1", "manifest schema");
check(same(Object.keys(parsed.columns), ["alpha", "names", "none", "zeta"]), "manifest names are sorted");
check(parsed.columns.zeta.kappa === columnKappa(columns.zeta.content) && parsed.columns.zeta.bits === 7 && parsed.columns.zeta.count === 3, "manifest entry of a fixed column");
check(parsed.columns.names.variable.data.kappa === kappa(varCol.data.content), "manifest entry of a variable column");
check(manifestOf({ zeta: columns.zeta, none: emptyCol, names: varCol, alpha: columns.alpha }).kappa === manifest.kappa, "manifest κ ignores insertion order");

const held = new Map();
const store = {
  put(bytes) {
    const label = kappa(bytes);
    held.set(label, bytes.slice());
    return label;
  },
  get: (label) => held.get(label),
};
const label = putChannels(store, columns);
check(label === manifest.kappa, "putChannels gives the manifest's κ");
const read = getChannels(store, label);
check(manifestOf(read).kappa === label, "getChannels reads the same set back");
check(same(elementsOf(read.zeta), [1, 2, 3]) && same(elementsOf(read.names).slice(0, 4).map(textOf), words.slice(0, 4)), "getChannels' elements");
held.set(columnKappa(columns.zeta.content), new Uint8Array([9, 9, 9]));
check(refuses(() => getChannels(store, label)), "getChannels refuses a column whose bytes do not hash to its κ");

// The typed-array path is one copy: a column of a million elements (a size for this test only) encodes whole.
const big = new Uint32Array(1 << 20).map((_, i) => i);
const t0 = performance.now();
const bigContent = encodeColumn({ bits: 32 }, big);
const ms = performance.now() - t0;
check(bigContent.length === big.byteLength && bigContent[4] === 1, "a large typed column encodes whole");
console.log(`encoded ${big.length} 32-bit elements from a typed array in ${ms.toFixed(1)} ms`);

console.log(failures === 0 ? "content: all checks pass" : `content: ${failures} checks fail`);
process.exit(failures === 0 ? 0 : 1);
