// Host-side BagIt assembly for uor-x.
//
// The converter answers one unit and one media type per request, so a program
// is converted unit by unit, and this module assembles the unit responses into
// one BagIt 1.0 bag (RFC 8493) in a ZIP archive, with the same layout and
// bytes as the model's own `application/zip` facet (App.Bundle.Bag):
// bagit.txt, bag-info.txt, manifest-sha256.txt, manifest-sha512.txt, then the
// payload, each entry stored (method 0) with a fixed DOS time of zero. An archive past the classic records' widths
// (an entry or offset of 4 GiB, or 65,535 entries) takes APPNOTE's ZIP64 extensions for just the fields that
// overflow, so no bag is too large for its format; a bag within them has the model's bytes exactly.
//
// A one-unit bag's payload paths are data/<media type>, exactly as the model
// writes them; a many-unit bag's are data/<unit>/<media type>.

import { createHash } from "node:crypto";

const enc = new TextEncoder();

/** A bag's media type: a ZIP archive's (IANA), as the model's bundle facet names it (App.Bundle.Bag::mediaType). */
export const BAG_MEDIA_TYPE = "application/zip";

// CRC-32 (ISO-HDLC, as ZIP uses it): the reflected polynomial, one table entry per byte value.
const BYTE_BITS = 8;
const CRC_POLYNOMIAL = 0xedb88320;
const CRC_TABLE = (() => {
  const t = new Uint32Array(1 << BYTE_BITS);
  for (let n = 0; n < t.length; n++) {
    let c = n;
    for (let k = 0; k < BYTE_BITS; k++) c = c & 1 ? CRC_POLYNOMIAL ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

// The register starts as all ones and the result is complemented (ISO-HDLC's init and xorout).
const CRC_ONES = 2 ** (BYTE_BITS * Uint32Array.BYTES_PER_ELEMENT) - 1;
export function crc32(bytes) {
  let c = CRC_ONES;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & (CRC_TABLE.length - 1)] ^ (c >>> BYTE_BITS);
  return (c ^ CRC_ONES) >>> 0;
}

const hex = (algorithm, bytes) => createHash(algorithm).update(bytes).digest("hex");

// The ZIP records this writer emits, field by field with each field's width in bytes, as
// PKWARE's APPNOTE.TXT (6.3.x) lays them out. Offsets are sums of the widths before a field.
export const ZIP = {
  local: [["signature", 4, 0x04034b50], ["needed", 2], ["flags", 2], ["method", 2], ["time", 2], ["date", 2],
    ["crc", 4], ["compressed", 4], ["size", 4], ["nameLength", 2], ["extraLength", 2]],
  central: [["signature", 4, 0x02014b50], ["madeBy", 2], ["needed", 2], ["flags", 2], ["method", 2], ["time", 2],
    ["date", 2], ["crc", 4], ["compressed", 4], ["size", 4], ["nameLength", 2], ["extraLength", 2],
    ["commentLength", 2], ["disk", 2], ["internal", 2], ["external", 4], ["offset", 4]],
  end: [["signature", 4, 0x06054b50], ["disk", 2], ["centralDisk", 2], ["diskEntries", 2], ["entries", 2],
    ["centralSize", 4], ["centralOffset", 4], ["commentLength", 2]],
  // ZIP64 (4.3.14, 4.3.15, 4.5.3): the end record and its locator, and the extra field's header.
  end64: [["signature", 4, 0x06064b50], ["recordSize", 8], ["madeBy", 2], ["needed", 2], ["disk", 4], ["centralDisk", 4],
    ["diskEntries", 8], ["entries", 8], ["centralSize", 8], ["centralOffset", 8]],
  locator64: [["signature", 4, 0x07064b50], ["endDisk", 4], ["endOffset", 8], ["disks", 4]],
  extra64: [["tag", 2, 0x0001], ["size", 2]],
};
/** Where `field` starts in a `record` of ZIP. */
export const offsetOf = (record, field) => {
  let at = 0;
  for (const [name, width] of ZIP[record]) { if (name === field) return at; at += width; }
  throw new Error(`no ${field} in a ZIP ${record} record`);
};
/** A record's fixed part: its fields' widths summed. */
export const fixedSize = (record) => ZIP[record].reduce((n, [, width]) => n + width, 0);
const widthOf = (record, field) => ZIP[record].find(([name]) => name === field)[1];
const most = (record, field) => 2 ** (BYTE_BITS * widthOf(record, field)) - 1;

// The values App.Bundle.Archive writes: stored entries (method 0) of version 1.0, at the DOS epoch
// (time 0; date 0x0021 = 1980-01-01, the first day a DOS date can name).
const VERSION_1_0 = 10;
const DOS_EPOCH_DATE = 0x0021;
// 4.4.3.2: version 4.5 is the least that reads ZIP64 records.
const VERSION_4_5 = 45;
// A ZIP64 value is 8 bytes (4.5.3).
const WIDE = 8;

const BYTE_MASK = (1n << BigInt(BYTE_BITS)) - 1n;
function le(width, value) {
  const out = new Uint8Array(width);
  for (let i = 0; i < width; i++) out[i] = Number((BigInt(value) >> BigInt(BYTE_BITS * i)) & BYTE_MASK);
  return out;
}

/** One ZIP record: every field of `record`, from `values` (a field's own value, else 0). */
const record = (name, values) => concat(ZIP[name].map(([field, width, fixed]) => le(width, fixed ?? values[field] ?? 0)));

function concat(parts) {
  const size = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const bytesOf = (x) => (typeof x === "string" ? enc.encode(x) : x);

/**
 * `values` for a classic `record`, with each of `wide` (field names, in APPNOTE's order) that its field cannot hold
 * set to all ones, and those values: what a ZIP64 record or extra field then holds instead.
 */
function fitted(name, values, wide) {
  const over = wide.filter((field) => values[field] >= most(name, field));
  return { values: { ...values, ...Object.fromEntries(over.map((field) => [field, most(name, field)])) }, over: over.map((field) => values[field]) };
}

/** A ZIP64 extra field holding `values`, each 8 bytes, or nothing when there are none. */
const extra64 = (values) => (values.length ? concat([record("extra64", { size: WIDE * values.length }), ...values.map((v) => le(WIDE, v))]) : new Uint8Array());

/** A ZIP archive of stored entries, as App.Bundle.Archive writes it, with ZIP64 records where a field overflows. */
export function archive(entries) {
  const locals = [], central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const n = bytesOf(name), d = bytesOf(data);
    const plain = { date: DOS_EPOCH_DATE, crc: crc32(d), compressed: d.length, size: d.length, nameLength: n.length };
    // A local header's extra field holds both sizes when either overflows (4.5.3); a central one, what overflows.
    const sizes = fitted("local", plain, ["size", "compressed"]);
    const big = sizes.over.length > 0;
    const local = big ? { values: { ...plain, size: most("local", "size"), compressed: most("local", "compressed") }, over: [d.length, d.length] } : { values: plain, over: [] };
    const at = fitted("central", { ...plain, offset }, ["size", "compressed", "offset"]);
    const needed = big || at.over.length ? VERSION_4_5 : VERSION_1_0;
    const localExtra = extra64(local.over), centralExtra = extra64(at.over);
    const header = concat([record("local", { ...local.values, needed, extraLength: localExtra.length }), n, localExtra]);
    central.push(concat([record("central", { ...at.values, needed, madeBy: needed, extraLength: centralExtra.length }), n, centralExtra]));
    locals.push(header, d);
    offset += header.length + d.length;
  }
  const centralBytes = concat(central);
  const totals = { diskEntries: entries.length, entries: entries.length, centralSize: centralBytes.length, centralOffset: offset };
  const end = fitted("end", totals, ["diskEntries", "entries", "centralSize", "centralOffset"]);
  if (!end.over.length) return concat([...locals, centralBytes, record("end", totals)]);
  const end64At = offset + centralBytes.length;
  return concat([...locals, centralBytes,
    record("end64", { ...totals, recordSize: fixedSize("end64") - offsetOf("end64", "madeBy"), madeBy: VERSION_4_5, needed: VERSION_4_5 }),
    // The archive is one disk: the end records sit on its first (number 0), of 1 in all.
    record("locator64", { endOffset: end64At, disks: 1 }),
    record("end", end.values)]);
}

/**
 * A BagIt bag of parts [{ path, data }], where path is the payload path
 * below data/ (a media type, or unit/media type).
 */
export function bag(parts) {
  const payload = parts.map(({ path, data }) => ({ name: `data/${path}`, data: bytesOf(data) }));
  const octets = payload.reduce((n, p) => n + p.data.length, 0);
  const manifest = (algorithm) => payload.map((p) => `${hex(algorithm, p.data)} ${p.name}\n`).join("");
  return archive([
    { name: "bagit.txt", data: "BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n" },
    { name: "bag-info.txt", data: `Bag-Software-Agent: uor-x\nPayload-Oxum: ${octets}.${payload.length}\n` },
    { name: "manifest-sha256.txt", data: manifest("sha256") },
    { name: "manifest-sha512.txt", data: manifest("sha512") },
    ...payload,
  ]);
}

/** One unit: its facets, keyed by media type, bagged as the model bags them. */
export const unitBag = (facets) => bag(facets.map(([mediaType, data]) => ({ path: mediaType, data })));

/** Many units: data/<unit>/<media type> for every unit's facets. */
export const programBag = (units) =>
  bag(units.flatMap(({ unit, facets }) => facets.map(([mediaType, data]) => ({ path: `${unit}/${mediaType}`, data }))));
