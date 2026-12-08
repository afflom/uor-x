#!/usr/bin/env node
// This host's alignment unit (host/blocks/host.mjs hostUnits), printed with where each value came from, and checked:
// the unit is the largest known value, every value names its source, and an unknown one is left out.
//
//   node app/host/blocks/host-test.mjs
//
// Exits 1 when any check fails.
import { hostUnits } from "./host.mjs";
import { Arena } from "./channel.mjs";
import { column, manifestOf } from "./content.mjs";

let failures = 0;
function check(ok, what) {
  if (!ok) {
    failures++;
    console.log(`FAIL ${what}`);
  }
}

const units = await hostUnits();
for (const v of units.vector) console.log(`vector  ${v.backend}: ${v.vectorBytes ?? "unknown"} bytes (${v.source})`);
console.log(`cache line: ${units.cacheLine.bytes ?? "unknown"} bytes (${units.cacheLine.source})`);
console.log(`coalesce:   ${units.coalesce.bytes ?? "unknown"} bytes (${units.coalesce.source})`);
console.log(`unit:       ${units.unit} bytes`);

const values = [...units.vector.map((v) => v.vectorBytes), units.cacheLine.bytes, units.coalesce.bytes];
const known = values.filter((b) => b !== null);
check(known.length > 0 && units.unit === Math.max(...known), "the unit is the largest known value");
check([...units.vector, units.cacheLine, units.coalesce].every((v) => typeof v.source === "string" && v.source.length > 0), "every value names its source");
check(known.every((b) => Number.isInteger(b) && b > 0), "every known value is a whole number of bytes");

// The same channel set laid at this host's unit has the κ it has anywhere.
const columns = { a: column({ bits: 32 }, [1, 2, 3]), b: column({ variable: true }, ["x", ""]) };
check(manifestOf(Arena.lay(columns, units.unit).channels).kappa === manifestOf(columns).kappa, "this host's layout keeps κ");

console.log(failures === 0 ? "host: all checks pass" : `host: ${failures} checks fail`);
process.exit(failures === 0 ? 0 : 1);
