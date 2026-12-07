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

export function scriptName(file) {
  // the last two path parts without the extension, each run of other
  // characters dropped and the letter after it upper-cased
  const stem = file.endsWith(".js") || file.endsWith(".ts") ? file.slice(0, -3) : file;
  const base = stem.split("/").slice(-2).join("_");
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
    let src = fs.readFileSync(f, "utf8");
    if (observe) src = src + "\n" + OBSERVER;
    const arena = frontEnd(src, path.basename(f));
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
