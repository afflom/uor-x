// A program as a graph of κ modules, and the linker that resolves their imports by κ.
//
// A module is what a front end compiles one unit of source to: a Rust crate, a JavaScript file. It is stored as
// κ objects, each body on its own, exactly the bytes App.Decode.*::decodeBody reads (host/packed.mjs), and one module
// object that names them:
//
//   uor-x/kappa-module/2  { language, name, bodies: κ, imports: [name] }
//
// `bodies` is the root of a path trie (host/trie.mjs) whose value for each body's path is the body's κ and the paths it
// calls by a name the source fixes (a MIR call's callee path, a JavaScript body's static callees: its loads), so a host
// sends a body's whole static closure at once; `name` is the module's name as its importers write it once resolved (a
// crate's name, a file's name in its package); `imports` names the modules it needs. A module object names no other
// module's κ: the bodies of a module that imports another are the same bodies whatever that other module holds, so two
// programs that share a module share its objects, and modules may import each other.
//
// The linker resolves a set of modules into a graph:
//
//   uor-x/kappa-graph/2   { language, entry, modules: κ, symbols: κ, base, unresolved: [path] }
//
// Every import resolves to the κ of a module in the graph, by name, or the link is refused; only the modules the entry
// reaches through imports are linked; a path two modules define, or that a module and the base both define, is refused.
// `modules` is the root of a trie whose value for each linked module's name is its κ, and `symbols` of a path trie
// whose value for each path a module defines is that module's κ, so the graph object's size does not grow with the
// program's. `base` is the κ of what the modules are linked against: the language's library (a library-index/2,
// host/library.mjs) or another graph. `unresolved` lists the paths a body loads that neither the graph nor its base defines: a run that reaches one
// reads it as `unlinked path`, as core does, so the link records them rather than refusing them.
//
// openModuleGraph opens a graph (or a library index) as the library a run loads from (host/library.mjs withLibrary):
// { label, paths(), has(path), body(path), reach(path) }. It reads the graph object when opened, the symbol trie's
// nodes on the way down to each path asked for, a module object and its trie's nodes on the way to a path of it, and
// the base the first time a path falls through to it, so a run reads only the objects it reaches. Every object is
// checked against its κ as it is read.
import { canonicalJson, kappa } from "prism-code";
import { bodyAt, INDEX_SCHEMA, openLibrary } from "./library.mjs";
import { buildTrie, digestOf, openTrie } from "./trie.mjs";

export const MODULE_SCHEMA = "uor-x/kappa-module/2";
export const GRAPH_SCHEMA = "uor-x/kappa-graph/2";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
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
 * name its source fixes) each as a κ object, the trie of their paths, and the module object naming it and the modules
 * it `imports`. Gives the module object's κ. A path two of its bodies define with different bytes is refused.
 */
export function storeModule({ language, name, bodies, imports = [] }, store) {
  const byPath = new Map();
  for (const { path, bytes, loads = [] } of bodies) {
    const label = store.put(bytes);
    const known = byPath.get(path);
    if (known && known.label !== label) throw new Error(`module ${name} defines ${path} twice`);
    byPath.set(path, { label, digest: digestOf(bytes), names: [...(known?.names ?? []), ...loads.filter((p) => p !== path)] });
  }
  const entries = [...byPath].map(([path, { digest, names }]) => ({ path, digest, names }));
  return put(store, { schema: MODULE_SCHEMA, language, name, bodies: buildTrie(entries, store), imports: sorted(imports) });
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
  // The modules' trie entries (name to module), the symbols' (path to module), each path a module defines to its
  // module's name, and every path a body loads.
  const linked = [];
  const symbols = [];
  const definer = new Map();
  const loaded = [];
  for (const name of [...reached].sort()) {
    const { label, m } = byName.get(name);
    const digest = digestOf(store.get(label));
    linked.push({ path: name, digest });
    for (const { path, names } of openTrie(m.bodies, store).entries()) {
      if (definer.has(path)) throw new Error(`${path} is defined by both ${definer.get(path)} and ${name}`);
      if (lower?.has(path)) throw new Error(`${path} of ${name} is already defined by the base ${base}`);
      definer.set(path, name);
      symbols.push({ path, digest });
      loaded.push(...names);
    }
  }
  const graph = {
    schema: GRAPH_SCHEMA,
    language,
    entry,
    modules: buildTrie(linked, store),
    symbols: buildTrie(symbols, store),
    base,
    unresolved: sorted(loaded).filter((p) => !definer.has(p) && !lower?.has(p)),
  };
  return { label: put(store, graph), graph };
}

/**
 * Open the graph or library index `label` from `store` as a run's library: `{ label, language, entry, paths(),
 * has(path), body(path), reach(path) }`. `body` gives a body's bytes, checked against its κ, or null; `reach` gives
 * every path the body reaches through its loads, itself first, across modules and into the base. Objects are read when
 * first needed (see above).
 */
export function openModuleGraph(label, store) {
  const object = objectOf(store, label, "graph");
  if (object.schema === INDEX_SCHEMA) return openLibrary(label, store);
  if (object.schema !== GRAPH_SCHEMA) throw new Error(`${label} is neither a ${GRAPH_SCHEMA} nor a ${INDEX_SCHEMA}`);
  const symbols = openTrie(object.symbols, store);
  // Each module's body trie, opened the first time one of its paths is asked for.
  const opened = new Map();
  const bodiesOf = (module) => {
    if (!opened.has(module)) opened.set(module, openTrie(readModule(module, store).bodies, store));
    return opened.get(module);
  };
  // What a module of the graph holds for `path` ({ label, names }: its body's κ and its loads), or null.
  const own = (path) => {
    const found = symbols.lookup(path);
    return found && bodiesOf(found.label).lookup(path);
  };
  let lower;
  const base = () => (lower ??= object.base === null ? null : openModuleGraph(object.base, store));
  const has = (path) => own(path) !== null || (base()?.has(path) ?? false);
  const body = (path) => {
    const found = own(path);
    return found ? bodyAt(store, found.label, path) : base()?.body(path) ?? null;
  };
  const reach = (path) => {
    const seen = new Set([path]);
    for (const p of seen) {
      const found = own(p);
      if (found) {
        for (const q of found.names) if (has(q)) seen.add(q);
      } else if (base()?.has(p)) {
        for (const q of base().reach(p)) seen.add(q);
      }
    }
    return [...seen];
  };
  const paths = () => [...symbols.paths(), ...(base()?.paths() ?? [])];
  return { label, language: object.language, entry: object.entry, unresolved: object.unresolved, paths, has, body, reach };
}
