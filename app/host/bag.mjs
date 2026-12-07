// Host-side BagIt assembly for uor-x.
//
// The converter answers one unit and one media type per request, within the
// Prism's u32 request and response bounds. A program larger than that is
// converted unit by unit, and this module assembles the unit responses into
// one BagIt 1.0 bag (RFC 8493) in a ZIP archive, with the same layout and
// bytes as the model's own `application/zip` facet (App.Bundle.Bag):
// bagit.txt, bag-info.txt, manifest-sha256.txt, manifest-sha512.txt, then the
// payload, each entry stored (method 0) with a fixed DOS time of zero.
//
// A one-unit bag's payload paths are data/<media type>, exactly as the model
// writes them; a many-unit bag's are data/<unit>/<media type>.

import { createHash } from "node:crypto";

const enc = new TextEncoder();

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

export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & (CRC_TABLE.length - 1)] ^ (c >>> BYTE_BITS);
  return (c ^ 0xffffffff) >>> 0;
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

function le(width, value) {
  const out = new Uint8Array(width);
  for (let i = 0; i < width; i++) out[i] = Number((BigInt(value) >> BigInt(BYTE_BITS * i)) & BigInt(CRC_TABLE.length - 1));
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

/** A ZIP archive of stored entries, as App.Bundle.Archive writes it. */
export function archive(entries) {
  if (entries.length > most("end", "entries")) throw new Error(`more than ${most("end", "entries")} entries needs ZIP64, which this writer does not emit`);
  const locals = [], central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const n = bytesOf(name), d = bytesOf(data);
    if (offset > most("central", "offset") || d.length > most("local", "size")) throw new Error("an entry this far or this large needs ZIP64");
    const fields = { needed: VERSION_1_0, date: DOS_EPOCH_DATE, crc: crc32(d), compressed: d.length, size: d.length, nameLength: n.length };
    const header = concat([record("local", fields), n]);
    central.push(concat([record("central", { ...fields, madeBy: VERSION_1_0, offset }), n]));
    locals.push(header, d);
    offset += header.length + d.length;
  }
  const centralBytes = concat(central);
  return concat([...locals, centralBytes, record("end", {
    diskEntries: entries.length, entries: entries.length, centralSize: centralBytes.length, centralOffset: offset })]);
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
