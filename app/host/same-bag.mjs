#!/usr/bin/env node
// Differential test: rebuild a model-made application/zip bag on the host from its own
// payloads (host/bag.mjs unitBag) and compare the bytes.  node same-bag.mjs MODEL.zip
import { readFileSync } from "node:fs";
import { unitBag, ZIP, offsetOf, fixedSize } from "./bag.mjs";
const model = readFileSync(process.argv[2]);
// Walk the stored ZIP's local headers (method 0, sizes in the header), laid out as bag.mjs's ZIP table says.
const entries = [];
const LOCAL = ZIP.local[0][2], fixed = fixedSize("local");
for (let at = 0; at + fixed <= model.length && model.readUInt32LE(at) === LOCAL; ) {
  const field = (name) => model.readUIntLE(at + offsetOf("local", name), ZIP.local.find(([n]) => n === name)[1]);
  const size = field("size"), name = model.subarray(at + fixed, at + fixed + field("nameLength")).toString();
  const start = at + fixed + field("nameLength") + field("extraLength");
  entries.push([name, model.subarray(start, start + size)]);
  at = start + size;
}
const facets = entries.filter(([n]) => n.startsWith("data/")).map(([n, d]) => [n.slice("data/".length), d]);
const host = unitBag(facets);
const same = Buffer.compare(host, model) === 0;
console.log(same ? `identical: ${model.length} bytes, ${facets.length} payload files` : `differ: host ${host.length} bytes, model ${model.length} bytes`);
process.exit(same ? 0 : 1);
