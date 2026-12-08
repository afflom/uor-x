// A program of JavaScript and TypeScript modules as κ modules. Each file is a
// CommonJS module (front.mjs frontEnd with `module`: TypeScript's CommonJS
// emit, lowered as node's module wrapper function), and each function of it
// is a library object of its own, Js.Syntax::Body, under the module's path
// namespace js/m/<name>/f<i> (its wrapper is f0): no two modules' paths
// collide, and a body names another module's wrapper by its path. A require
// of a module by a string literal is resolved by TypeScript's own module
// resolution (ts.resolveModuleName, node's algorithm) and compiled as
// __require(name, wrapper) (prelude/lib/modules.js), the wrapper a stub that
// names the required module's f0, which the body lists in its loads, so the
// host sends it with the body.
//
// A module's name is the file's path from the program's root, or, for a file
// of a package (node_modules), <package>@<version>/<path in the package>, as
// TypeScript's resolution names the package.
//
// compileProgram gives every module the entry reaches, each as what
// app/host/modules.mjs storeModule stores ({ name, bodies, imports }), and the
// entry script: a script (a unit's program) whose main() requires the entry
// module and calls its main(), with the corpus observer after it, so a program
// of modules is observed as a corpus program is.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { frontEnd } from "./front.mjs";
import { bindingsOf, staticCallees, unitLoads, unitOf } from "./library.mjs";
import { ownNodes } from "./prelude.mjs";
import { bodyValue, MODULE } from "./emit-lex.mjs";
import { programText } from "./to-lex.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../app/host");
const { packer } = await import(pathToFileURL(path.join(host, "packed.mjs")).href);
const { leanModuleOf } = await import(pathToFileURL(path.join(host, "model.mjs")).href);
const { build } = await import(pathToFileURL(path.join(host, "term.mjs")).href);

// TypeScript's resolution of a require: node's algorithm (Node10, which reads
// a package's "main"), to the code a run loads, never to a declaration file
// (noDtsResolution, as TypeScript resolves a JavaScript file's requires)
const RESOLUTION = { moduleResolution: ts.ModuleResolutionKind.Node10, module: ts.ModuleKind.CommonJS, allowJs: true, noDtsResolution: true };

/** The path of the body of function `index` of the module `name`; its wrapper is function 0. */
export const modulePath = (name, index) => `js/m/${name}/f${index}`;
export const wrapperPath = (name) => modulePath(name, 0);

const posix = (p) => p.split(path.sep).join("/");

/**
 * The module `file` resolves to from `root`: { name, file }. A file of a package is named by the package TypeScript
 * finds it in; any other by its path from `root`.
 */
function moduleAt(resolved, root) {
  const { resolvedFileName, packageId } = resolved;
  if (packageId) return { name: `${packageId.name}@${packageId.version}/${packageId.subModuleName}`, file: resolvedFileName };
  return { name: posix(path.relative(root, resolvedFileName)), file: resolvedFileName };
}

/** What `specifier`, required in `containing`, resolves to (moduleAt), or null. */
function resolve(specifier, containing, root) {
  const { resolvedModule } = ts.resolveModuleName(specifier, containing, RESOLUTION, ts.sys);
  return resolvedModule ? moduleAt(resolvedModule, root) : null;
}

let bodyType = null;
/** Js.Syntax::Body's type, as the host packs it (app/host/packed.mjs). */
const BODY_TYPE = () => (bodyType ??= build.type(leanModuleOf("js", MODULE), "Body"));

/**
 * The module `name`, the syntax arena `arena` of its file: { name, bodies, imports, errors }, `bodies` its functions
 * as κ objects ({ path, bytes, loads }), `loads` what each calls by a name its syntax fixes (library.mjs
 * staticCallees), the prelude bodies it calls by a global's name (unitLoads) and the wrappers it requires.
 */
export function moduleBodies(name, arena) {
  const { pack } = packer();
  const { functions } = arena;
  const owns = functions.map((_, i) => ownNodes(arena, i));
  const callees = staticCallees(arena, owns, bindingsOf(arena, owns));
  const pathOf = (g) => functions[g].path ?? modulePath(name, g);
  const bodies = [];
  functions.forEach((f, i) => {
    if (f.path !== null) return; // a stub: another module's wrapper
    const required = owns[i].filter((id) => arena.nodes[id].k === "function" && functions[arena.nodes[id].fn].path !== null)
      .map((id) => functions[arena.nodes[id].fn].path);
    const loads = [...new Set([...callees[i].map(pathOf), ...unitLoads(arena, owns[i]), ...required])].sort();
    const path = modulePath(name, i);
    bodies.push({ path, bytes: pack(bodyValue(path, unitOf(arena, i, pathOf, owns[i]), loads), BODY_TYPE(), MODULE), loads });
  });
  return { name, bodies, imports: arena.requires, errors: arena.errors };
}

/**
 * The program whose entry module is `entry` (a file), its modules named from `root` (the entry's folder by default):
 * { entry, modules, script }. `entry` is the entry module's name; `modules` every module the entry reaches through
 * requires (moduleBodies); `script` the syntax arena of the entry script, whose main() is the entry module's, with the
 * observer after it.
 */
export function compileProgram(entry, root = path.dirname(entry)) {
  const start = moduleAt({ resolvedFileName: path.resolve(entry) }, path.resolve(root));
  const modules = new Map();
  const queue = [start];
  const requireFrom = (containing) => (specifier) => {
    const found = resolve(specifier, containing, path.resolve(root));
    if (found === null) return null;
    queue.push(found);
    return { name: found.name, path: wrapperPath(found.name) };
  };
  while (queue.length) {
    const { name, file } = queue.shift();
    if (modules.has(name)) continue;
    modules.set(name, null);
    const arena = frontEnd(fs.readFileSync(file, "utf8"), file, { module: true, requireOf: requireFrom(file) });
    modules.set(name, moduleBodies(name, arena));
  }
  // The entry script requires the entry module by its name, from the root: a
  // require the script's global `require` resolves to it alone.
  const source = programText(`function main() { return require(${JSON.stringify(start.name)}).main(); }`);
  const script = frontEnd(source, "entry.js", { requireOf: (specifier) => (specifier === start.name ? { name: start.name, path: wrapperPath(start.name) } : null) });
  return { entry: start.name, modules: [...modules.values()], script };
}
