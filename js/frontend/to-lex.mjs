// Write a LexLean module holding the JS syntax of each program given.
//   node to-lex.mjs <Module.Name> <out.lex.tex> <file>... [--observe]
// With --observe the observer (prelude/observe.js) is put after each program,
// as the differential corpus runs it (Js.Driver::runScript; its prelude calls
// load the library objects of Js.Library).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { frontEnd } from "./front.mjs";
import { emitScript } from "./emit-lex.mjs";
import { unitLoads } from "./library.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const OBSERVER = fs.readFileSync(path.join(here, "../prelude/observe.js"), "utf8");

// The syntax arena of the program in `file`, with the observer after it when
// `observe` is set
export function arenaOf(file, observe) {
  const src = fs.readFileSync(file, "utf8");
  return frontEnd(observe ? src + "\n" + OBSERVER : src, path.basename(file));
}

export function scriptName(file) {
  // the file's directory and name without its extension, each run of other
  // characters dropped and the letter after it upper-cased
  const { dir, name } = path.parse(file);
  const base = [path.basename(dir), name].filter(Boolean).join("_");
  const alnum = (c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9");
  let out = "s", upper = false;
  for (const c of base) {
    if (!alnum(c)) upper = true;
    else {
      out += upper ? c.toUpperCase() : c;
      upper = false;
    }
  }
  return out;
}

export function moduleFor(moduleName, files, observe, imports = ["Js.Syntax"]) {
  const defs = [];
  const index = [];
  for (const f of files) {
    const arena = arenaOf(f, observe);
    const name = scriptName(f);
    defs.push(emitScript(name, arena, unitLoads(arena)));
    index.push({ file: f, name, errors: arena.errors });
  }
  const head = `\\begin{lexlean}{${moduleName}}\n\\useglossary{lexlean.std.bool@1.2.0}\n\\useglossary{lexlean.std.nat@1.2.0}\n` +
    imports.map((m) => `\\importmodule{${m}}\n`).join("") +
    `\\title{Natural number addition}\n\\begin{semanticmodule}\n`;
  return { text: head + defs.join("\n") + "\\end{semanticmodule}\n\\end{lexlean}\n", index };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [mod, out, ...rest] = process.argv.slice(2);
  const observe = rest.includes("--observe");
  const files = rest.filter((a) => a !== "--observe");
  const { text, index } = moduleFor(mod, files, observe);
  fs.writeFileSync(out, text);
  for (const i of index) console.log(i.name + "\t" + i.file + (i.errors.length ? "\t" + i.errors.join("; ") : ""));
}
