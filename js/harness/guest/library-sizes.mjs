// Libraries of growing size for measuring what a run reads against what its
// library holds (app/host/working-set.mjs):
//   node harness/guest/library-sizes.mjs CATALOG STORE OUT   (from js/)
// Every corpus file (corpus/<group>/<file>) is compiled as a module of its own
// (frontend/modules.mjs) and stored as a κ module (app/host/modules.mjs
// storeModule); the first n of them, in path order, are linked into a graph
// against the catalog's javascript library (linkModules, every module linked),
// for n doubling from one module to every file, so the library grows
// geometrically and a read that grows with it shows apart from one that does
// not. Writes OUT/catalog-<n>.json, CATALOG with that graph as its javascript
// library, and prints n, the graph's κ and its modules' bodies per size. A
// CATALOG without checkpoints measures runs that start cold and fetch every
// body they reach. The corpus is showcase data: it measures the
// implementation and never defines it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileProgram } from "../../frontend/modules.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../../app/host");
const { folderStore } = await import(pathToFileURL(path.join(host, "verdant.mjs")).href);
const { linkModules, storeModule } = await import(pathToFileURL(path.join(host, "modules.mjs")).href);

const CORPUS = path.join(here, "../../corpus");
const LANGUAGE = "javascript";
// the corpus's sources, as TypeScript reads them
const SOURCES = new Set([".js", ".ts"]);

const [catalogFile, storeDir, out] = process.argv.slice(2);
if (!catalogFile || !storeDir || !out) throw new Error("usage: node harness/guest/library-sizes.mjs CATALOG STORE OUT");
const store = folderStore(storeDir);
const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
const base = catalog.libraries?.[LANGUAGE];
if (!base) throw new Error(`${catalogFile} names no ${LANGUAGE} library to link against`);

const files = fs.readdirSync(CORPUS, { recursive: true }).filter((f) => SOURCES.has(path.extname(f))).sort();
// Each file as a module named by its path in the corpus; a file the front end refuses is left out.
const modules = files.flatMap((file) => {
  const { modules: [module] } = compileProgram(path.join(CORPUS, file), CORPUS);
  if (module.errors.length) return [];
  return [{ label: storeModule({ language: LANGUAGE, ...module }, store), bodies: module.bodies.length }];
});
fs.mkdirSync(out, { recursive: true });
const sizes = [];
for (let n = 1; n < modules.length; n *= 2) sizes.push(n);
sizes.push(modules.length);
for (const n of sizes) {
  const { label } = linkModules({ language: LANGUAGE, modules: modules.slice(0, n).map((m) => m.label), base }, store);
  fs.writeFileSync(path.join(out, `catalog-${n}.json`), JSON.stringify({ ...catalog, libraries: { ...catalog.libraries, [LANGUAGE]: label } }, null, 2) + "\n");
  console.log([n, label, modules.slice(0, n).reduce((sum, m) => sum + m.bodies, 0)].join("\t"));
}
