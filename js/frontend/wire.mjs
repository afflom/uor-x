// Write the wire form of each program, with the observer after it, as the
// model runs the differential corpus (its prelude calls load the library
// objects of Js.Library).
//   node wire.mjs <outdir> <file>...      writes <outdir>/<name>.wire
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { frontEnd } from "./front.mjs";
import { emitWire } from "./emit-wire.mjs";
import { scriptName } from "./to-lex.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const OBSERVER = fs.readFileSync(path.join(here, "../prelude/observe.js"), "utf8");

export function programText(src) {
  return src + "\n" + OBSERVER;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [outdir, ...files] = process.argv.slice(2);
  fs.mkdirSync(outdir, { recursive: true });
  for (const f of files) {
    const arena = frontEnd(programText(fs.readFileSync(f, "utf8")), path.basename(f));
    const name = scriptName(f);
    fs.writeFileSync(path.join(outdir, name + ".wire"), f + "\n" + emitWire(arena) + "\n");
    if (arena.errors.length) console.log(name + "\t" + arena.errors.join("; "));
  }
}
