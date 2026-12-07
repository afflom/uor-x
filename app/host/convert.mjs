#!/usr/bin/env node
// Convert a whole program, unit by unit, into one BagIt bag (data/<unit>/<media type>).
//
//   node app/host/convert.mjs PLAN.json OUT.zip --catalog CATALOG.json --store DIR [--types t1,t2,...]
//
// Without --types, a unit is converted to every facet its root lists but the bundle (its own bag).
//
// PLAN.json lists the units: [{ "name", "language", "member", "scope", "modules": [...], "program", "tests",
// "structureJson", "structure", "manifests": [...], "fuel" }], with file paths relative to the plan's directory
// (the fields of host/unit.mjs): a unit's definitions are those of its `modules` in LexLean's snapshot of the
// workspace member `member`'s project `scope` (lexlean.toml when none is named). Each unit becomes one container, and each requested media type one
// request, "<media type>\n<container>", answered by the κ-root for the unit's language: the catalog
// host/roots.mjs writes names it, and the κ store holds it and every object it reaches. Verdant's runtime
// runs it (host/verdant.mjs), the only one, and the store keeps every answer by κ, so a conversion
// already made is read back. A library body a run reaches is loaded from the store as the root asks
// for it (host/library.mjs). UORX_CATALOG and UORX_STORE stand for the flags. A request whose answer
// starts with "refused: " stops the conversion and reports the unit.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { container, definesOf } from "./unit.mjs";
import { BAG_MEDIA_TYPE, programBag } from "./bag.mjs";
import { folderStore, openCatalog } from "./verdant.mjs";

// The prefix every refusal answer starts with (App.Container, App.Generate).
const REFUSED = Buffer.from("refused: ");

/**
 * The media types of the facets `root` answers, in its order: an empty request lists them (App.Generate listing),
 * a line each. The bundle facet is the unit's own bag, which the program's bag holds the parts of, so it is left out.
 */
async function facetsOf(root) {
  const listing = Buffer.from(await root.dispatch(new Uint8Array())).toString();
  return listing.split("\n").filter((type) => type && type !== BAG_MEDIA_TYPE);
}

export async function convert(plan, base, { rootFor, types }) {
  const units = new Map();
  for (const unit of plan) {
    const at = (p) => resolve(base, p);
    const bytes = container({
      ...unit,
      defines: unit.modules?.length ? definesOf(unit.member, unit.scope, unit.modules).defines : [],
      // as the plan names them, so a unit's bytes (and its SPDX namespace) do not depend on where the plan is
      manifests: (unit.manifests || []).map((path) => ({ path, bytes: readFileSync(at(path)) })),
      structureJson: unit.structureJson && at(unit.structureJson),
    });
    const root = await rootFor(unit.language ?? "core");
    const facets = [];
    for (const type of types ?? (await facetsOf(root))) {
      const answer = Buffer.from(await root.dispatch(new Uint8Array(Buffer.concat([Buffer.from(type + "\n"), bytes]))));
      if (Buffer.from(answer.subarray(0, REFUSED.length)).equals(REFUSED)) throw new Error(`${unit.name} ${type}: ${answer.toString()}`);
      facets.push([type, answer]);
    }
    units.set(unit.name, facets);
  }
  return programBag([...units].map(([unit, facets]) => ({ unit, facets })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [planPath, out, ...rest] = process.argv.slice(2);
  const option = (name) => {
    const i = rest.indexOf(name);
    return i < 0 ? undefined : rest[i + 1];
  };
  const storeDir = option("--store") ?? process.env.UORX_STORE;
  const catalogPath = option("--catalog") ?? process.env.UORX_CATALOG;
  if (!catalogPath || !storeDir) throw new Error("name the uor-x κ catalog with --catalog and the κ store that holds its objects with --store");
  const rootFor = openCatalog(catalogPath, folderStore(storeDir)).rootFor;
  const types = option("--types")?.split(",");
  const plan = JSON.parse(readFileSync(planPath, "utf8"));
  const bag = await convert(plan, dirname(resolve(planPath)), { rootFor, types });
  writeFileSync(out, bag);
  console.log(`${out}: ${plan.length} units, ${bag.length} bytes`);
}
