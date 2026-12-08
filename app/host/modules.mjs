// A program as a graph of κ modules, and the linker that resolves their imports by κ.
//
// A module is what a front end compiles one unit of source to: a Rust crate, a JavaScript file. It is stored as
// κ objects, each body on its own, exactly the bytes App.Decode.*::decodeBody reads (host/packed.mjs), and one module
// object that names them:
//
//   uor-x/kappa-module/1  { language, name, bodies: { path: κ }, loads: { path: [path] }, imports: [name] }
//
// `name` is the module's name as its importers write it once resolved (a crate's name, a file's name in its package);
// `loads` lists, for each body, the paths it calls by a name the source fixes (a MIR call's callee path, a JavaScript
// body's static callees), so a host sends a body's whole static closure at once; `imports` names the modules it needs.
// A module object names no other module's κ: the bodies of a module that imports another are the same bodies whatever
// that other module holds, so two programs that share a module share its objects, and modules may import each other.
//
// The linker resolves a set of modules into a graph:
//
//   uor-x/kappa-graph/1   { language, entry, modules: { name: κ }, symbols: { path: name }, base, unresolved: [path] }
//
// Every import resolves to the κ of a module in the graph, by name, or the link is refused; only the modules the entry
// reaches through imports are linked; a path two modules define, or that a module and the base both define, is refused.
// `base` is the κ of what the modules are linked against: the language's library (a library-index/1, host/library.mjs)
// or another graph. `unresolved` lists the paths a body loads that neither the graph nor its base defines: a run that
// reaches one reads it as `unlinked path`, as core does, so the link records them rather than refusing them.
//
// openModuleGraph opens a graph (or a library index) as the library a run loads from (host/library.mjs withLibrary):
// { label, paths(), has(path), body(path), reach(path) }. It reads the graph object when opened, a module object the
// first time one of its paths is asked for, and the base the first time a path falls through to it, so a run reads
// only the objects it reaches. Every object is checked against its κ as it is read.
import { canonicalJson, kappa } from "prism-code";
import { INDEX_SCHEMA, openLibrary } from "./library.mjs";

export const MODULE_SCHEMA = "uor-x/kappa-module/1";
export const GRAPH_SCHEMA = "uor-x/kappa-graph/1";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const own = (map, key) => Object.hasOwn(map, key);
const sorted = (items) => [...new Set(items)].sort();

/** The JSON object `store` holds as `label`, checked against its κ; `what` names it in a refusal. */
function objectOf(store, label, what) {
  const bytes = store.get(label);
  if (!bytes) throw new Error(`the κ store holds no ${what} ${label}`);
  if (kappa(bytes) !== label) throw new Error(`the κ store's ${what} ${label} hashes to ${kappa(bytes)}`);
  return JSON.parse(decoder.decode(bytes));
}
const put = (store, value) => store.put(encoder.encode(canonicalJson(value)));

/**
 * Store the module `name` of `language`: its `bodies` ({ path, bytes, loads }, `loads` the paths the body calls by a
 * name its source fixes) each as a κ object, and the module object naming them and the modules it `imports`. Gives the
 * module object's κ. A path two of its bodies define with different bytes is refused.
 */
export function storeModule({ language, name, bodies, imports = [] }, store) {
  const labels = {};
  const loads = {};
  for (const { path, bytes, loads: calls = [] } of bodies) {
    const label = store.put(bytes);
    if (own(labels, path) && labels[path] !== label) throw new Error(`module ${name} defines ${path} twice`);
    labels[path] = label;
    const out = sorted(calls).filter((p) => p !== path);
    if (out.length) loads[path] = sorted([...(loads[path] ?? []), ...out]);
  }
  return put(store, { schema: MODULE_SCHEMA, language, name, bodies: labels, loads, imports: sorted(imports) });
}

/** The module object `label` from `store`, checked. */
export function readModule(label, store) {
  const m = objectOf(store, label, "module");
  if (m.schema !== MODULE_SCHEMA) throw new Error(`${label} is not a ${MODULE_SCHEMA}`);
  return m;
}

/**
 * Link the modules `modules` (κ labels) of `language` into a graph from the module named `entry` (or every module,
 * when `entry` is null) against `base` (the κ of a library index or of another graph, or null). Gives
 * { label, graph }, `graph` the graph object stored as `label`. Refuses a module of another language, two modules of
 * one name, an import no module answers, and a path defined twice.
 */
export function linkModules({ language, entry = null, modules, base = null }, store) {
  const byName = new Map();
  for (const label of modules) {
    const m = readModule(label, store);
    if (m.language !== language) throw new Error(`module ${m.name} (${label}) is ${m.language}, not ${language}`);
    const other = byName.get(m.name);
    if (other && other.label !== label) throw new Error(`two modules are named ${m.name}: ${other.label} and ${label}`);
    byName.set(m.name, { label, m });
  }
  if (entry !== null && !byName.has(entry)) throw new Error(`no module is named ${entry}, the entry`);
  // The modules the entry reaches through imports, each import resolved by name to a module's κ.
  const reached = new Set(entry === null ? byName.keys() : [entry]);
  for (const name of reached) {
    for (const wanted of byName.get(name).m.imports) {
      if (!byName.has(wanted)) throw new Error(`module ${name} imports ${wanted}, which no module answers`);
      reached.add(wanted);
    }
  }
  const lower = base === null ? null : openModuleGraph(base, store);
  const symbols = {};
  for (const name of [...reached].sort()) {
    for (const path of Object.keys(byName.get(name).m.bodies)) {
      if (own(symbols, path)) throw new Error(`${path} is defined by both ${symbols[path]} and ${name}`);
      if (lower?.has(path)) throw new Error(`${path} of ${name} is already defined by the base ${base}`);
      symbols[path] = name;
    }
  }
  const unresolved = sorted([...reached].flatMap((name) => Object.values(byName.get(name).m.loads).flat()))
    .filter((p) => !own(symbols, p) && !lower?.has(p));
  const graph = {
    schema: GRAPH_SCHEMA,
    language,
    entry,
    modules: Object.fromEntries([...reached].sort().map((name) => [name, byName.get(name).label])),
    symbols,
    base,
    unresolved,
  };
  return { label: put(store, graph), graph };
}

/**
 * Open the graph or library index `label` from `store` as a run's library: `{ label, language, entry, paths(),
 * has(path), body(path), reach(path) }`. `body` gives a body's bytes, checked against its κ, or null; `reach` gives
 * every path the body reaches through `loads`, itself first, across modules and into the base. Objects are read when
 * first needed (see above).
 */
export function openModuleGraph(label, store) {
  const object = objectOf(store, label, "graph");
  if (object.schema === INDEX_SCHEMA) return openLibrary(label, store);
  if (object.schema !== GRAPH_SCHEMA) throw new Error(`${label} is neither a ${GRAPH_SCHEMA} nor a ${INDEX_SCHEMA}`);
  const { symbols } = object;
  const opened = new Map();
  const moduleOf = (name) => {
    if (!opened.has(name)) opened.set(name, readModule(object.modules[name], store));
    return opened.get(name);
  };
  let lower;
  const base = () => (lower ??= object.base === null ? null : openModuleGraph(object.base, store));
  const has = (path) => own(symbols, path) || (base()?.has(path) ?? false);
  const body = (path) => {
    if (!own(symbols, path)) return base()?.body(path) ?? null;
    const at = moduleOf(symbols[path]).bodies[path];
    const bytes = store.get(at);
    if (!bytes) throw new Error(`the κ store lacks the body ${at} (${path})`);
    if (kappa(bytes) !== at) throw new Error(`the body stored as ${at} (${path}) is not what it names`);
    return bytes;
  };
  const reach = (path) => {
    const seen = new Set([path]);
    for (const p of seen) {
      if (own(symbols, p)) {
        const { loads } = moduleOf(symbols[p]);
        for (const q of own(loads, p) ? loads[p] : []) if (has(q)) seen.add(q);
      } else if (base()?.has(p)) {
        for (const q of base().reach(p)) seen.add(q);
      }
    }
    return [...seen];
  };
  const paths = () => [...Object.keys(symbols), ...(base()?.paths() ?? [])];
  return { label, language: object.language, entry: object.entry, unresolved: object.unresolved, paths, has, body, reach };
}
