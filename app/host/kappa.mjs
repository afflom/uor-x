// uor-x as κ objects: every declaration of the model is an object in a κ store, and a holo is a κ-root
// that names its evaluator and its entry. Nothing is packaged: a run links the objects its entry
// reaches, so a unit loads only what its language reaches, and objects that two roots share are
// stored once.
//
// The unit is prism-code's own: a declaration and the declarations it calls (model-guest.mjs's
// `closureDigest`, which keys jets). Declarations that call each other form one object, a strongly
// connected group, so an object's κ can name the κ of every object it calls and the graph is a
// Merkle DAG: a change re-addresses only the objects that rest on it.
//
// Linking follows prism-code's: the objects reached are read back as a semantic snapshot, and
// `encodeProgram` (host/program.mjs) and prism-code's `linkGuest` attach them to uor-x's evaluator guest
// (app/guest: prism-code's, with integers as wide as their values), the same steps `prism-code build`
// takes. The guest is then run by prism-code's runtime (`compileGuest`, `runGuest`), the runtime Verdant
// Engine vendors.
import { canonicalJson, compileGuest, kappa, runGuest } from "prism-code";
import { journey } from "./prism.mjs";
import { encodeProgram, evaluatorBytes } from "./program.mjs";

export const OBJECT_SCHEMA = "uor-x/kappa-object/1";
export const ROOT_SCHEMA = "uor-x/kappa-root/1";
export const CATALOG_SCHEMA = "uor-x/kappa-catalog/1";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export { journey } from "./prism.mjs";
const { linkGuest } = await journey("model-guest.mjs");
const { modelProgram, SNAPSHOT_SPEC } = await journey("model-eval.mjs");

const json = (value) => encoder.encode(canonicalJson(value));
const parse = (bytes) => JSON.parse(decoder.decode(bytes));

/** Every name a term calls or builds with, each written out with its module, so an object reads alone. */
function qualified(term, here, reach) {
  const walk = (t) => {
    if (Array.isArray(t)) return t.map(walk);
    if (t === null || typeof t !== "object") return t;
    const out = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, walk(v)]));
    if (t.kind === "call") out.function = member(reach.resolve(here, t.function));
    if (t.kind === "constructor") out.constructor = member(reach.constructorName(here, t.constructor));
    if (t.kind === "match") out.branches = out.branches.map((b, i) => ({ ...b, constructor: member(reach.constructorName(here, t.branches[i].constructor)) }));
    return out;
  };
  return walk(term);
}
const member = (name) => {
  const at = name.indexOf("::");
  return at < 0 ? { name } : { module: name.slice(0, at), name: name.slice(at + 2) };
};
const calls = (term) => {
  const found = new Set();
  const walk = (t) => {
    if (Array.isArray(t)) return t.forEach(walk);
    if (t === null || typeof t !== "object") return;
    if (t.kind === "call") found.add(`${t.function.module}::${t.function.name}`);
    Object.values(t).forEach(walk);
  };
  walk(term);
  return found;
};

/** Tarjan's strongly connected components of `edges` (name to names), each a list, callees before callers. */
function groups(names, edges) {
  const index = new Map(), low = new Map(), on = new Set(), stack = [], out = [];
  for (const start of names) {
    if (index.has(start)) continue;
    const work = [[start, [...(edges.get(start) ?? [])], 0]];
    index.set(start, index.size); low.set(start, index.get(start)); stack.push(start); on.add(start);
    while (work.length) {
      const frame = work[work.length - 1];
      const [v, next] = frame;
      if (frame[2] < next.length) {
        const w = next[frame[2]++];
        if (!index.has(w)) {
          index.set(w, index.size); low.set(w, index.get(w)); stack.push(w); on.add(w);
          work.push([w, [...(edges.get(w) ?? [])], 0]);
        } else if (on.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
        continue;
      }
      work.pop();
      if (work.length) { const u = work[work.length - 1][0]; low.set(u, Math.min(low.get(u), low.get(v))); }
      if (low.get(v) === index.get(v)) {
        const group = [];
        let w;
        do { w = stack.pop(); on.delete(w); group.push(w); } while (w !== v);
        out.push(group.sort());
      }
    }
  }
  return out;
}

/**
 * The κ objects of a semantic snapshot's definitions, put into `store`, and the κ-root of its text
 * application. `sources` is the sources the root records, or a function from the names of the modules the root
 * reaches to them. Returns `{ root, objects, kappaOf }`: `root` the root's κ, `objects` how many objects the
 * root reaches, `kappaOf` each definition's object κ by qualified name.
 */
export function storeModel(snapshot, store, { name, sources = [] } = {}) {
  const program = modelProgram(snapshot);
  const { declared } = program.reach;
  const modules = new Map(snapshot.modules.map((m) => [m.name, m]));
  const definitions = new Map();
  for (const [qualifiedName, at] of declared) {
    if (at.d?.kind !== "definition") continue;
    const d = { ...at.d, body: qualified(at.d.body, at.module, program.reach) };
    definitions.set(qualifiedName, { module: at.module, lean_module: modules.get(at.module).lean_module, d });
  }
  const applicationName = [...definitions].find(([, v]) => v.d.result?.kind === "named" && v.d.result.member.name === "TextApplication")[0];
  // Only what the application and its entry reach becomes an object.
  const reached = new Set();
  const pending = [applicationName, program.entry];
  while (pending.length) {
    const next = pending.pop();
    if (reached.has(next)) continue;
    reached.add(next);
    for (const callee of calls(definitions.get(next).d.body)) pending.push(callee);
  }
  const edges = new Map([...reached].map((n) => [n, [...calls(definitions.get(n).d.body)]]));
  const kappaOf = new Map();
  for (const group of groups([...reached].sort(), edges)) {
    const inside = new Set(group);
    const outside = [...new Set(group.flatMap((n) => edges.get(n)))].filter((n) => !inside.has(n)).sort();
    const object = {
      schema: OBJECT_SCHEMA,
      declarations: group.map((n) => definitions.get(n)),
      calls: Object.fromEntries(outside.map((n) => [n, kappaOf.get(n)])),
    };
    const label = store.put(json(object));
    for (const n of group) kappaOf.set(n, label);
  }
  // The sources LexLean read for the modules whose declarations the root reaches.
  const read = typeof sources === "function" ? sources(new Set([...reached].map((n) => definitions.get(n).module))) : sources;
  const evaluator = store.put(evaluatorBytes());
  const root = {
    schema: ROOT_SCHEMA,
    name,
    snapshot: { spec: snapshot.spec, semantic_id: snapshot.semantic_id, compiler_semantics_id: snapshot.compiler_semantics_id },
    evaluator,
    application: { name: applicationName, object: kappaOf.get(applicationName) },
    entry: { name: program.entry, object: kappaOf.get(program.entry) },
    sources: Object.fromEntries(read.map(({ path, bytes }) => [path, store.put(bytes)])),
  };
  return { root: store.put(json(root)), objects: new Set(kappaOf.values()).size, kappaOf };
}

/** The objects `label` reaches, read from `store`, each checked by its κ. */
function reachFrom(labels, store) {
  const seen = new Map();
  const pending = [...labels];
  while (pending.length) {
    const label = pending.pop();
    if (seen.has(label)) continue;
    const bytes = store.get(label);
    if (!bytes) throw new Error(`the κ store holds no ${label}`);
    if (kappa(bytes) !== label) throw new Error(`the κ store's ${label} hashes to ${kappa(bytes)}`);
    const object = parse(bytes);
    if (object.schema !== OBJECT_SCHEMA) throw new Error(`${label} is not a ${OBJECT_SCHEMA}`);
    seen.set(label, object);
    pending.push(...Object.values(object.calls));
  }
  return [...seen.values()];
}

/** The root `label`'s objects read back as its semantic snapshot. Returns `{ root, snapshot, program }`. */
export function snapshotOf(label, store) {
  const bytes = store.get(label);
  if (!bytes || kappa(bytes) !== label) throw new Error(`the κ store holds no root ${label}`);
  const root = parse(bytes);
  if (root.schema !== ROOT_SCHEMA) throw new Error(`${label} is not a ${ROOT_SCHEMA}`);
  const modules = new Map();
  for (const object of reachFrom([root.application.object, root.entry.object], store)) {
    for (const { module, lean_module, d } of object.declarations) {
      if (!modules.has(module)) modules.set(module, { name: module, lean_module, imports: [], semantic: { declarations: [] } });
      modules.get(module).semantic.declarations.push(d);
    }
  }
  const snapshot = { ...root.snapshot, spec: root.snapshot.spec ?? SNAPSHOT_SPEC, modules: [...modules.values()] };
  const program = modelProgram(snapshot);
  if (program.entry !== root.entry.name) throw new Error(`${label} names the entry ${root.entry.name}, but its application's is ${program.entry}`);
  return { root, snapshot, program };
}

/** The root's snapshot, and the guest prism-code links from it. */
function link(label, store) {
  const { root, snapshot, program } = snapshotOf(label, store);
  const evaluator = store.get(root.evaluator);
  if (!evaluator || kappa(evaluator) !== root.evaluator) throw new Error(`the κ store holds no evaluator guest ${root.evaluator}`);
  return { program, guest: linkGuest(evaluator, encodeProgram(snapshot).bytes) };
}

/**
 * Open the κ-root `label` from `store`: link the objects its application and entry reach to the pinned
 * evaluator guest. The linked guest is a pure function of the root, so it is kept by κ under the root
 * and linked again only when the store lacks it. Returns `{ root, guest, dispatch(request), acceptance() }`,
 * `guest` the linked guest's κ.
 */
export async function openRoot(label, store) {
  const bytes = store.get(label);
  if (!bytes || kappa(bytes) !== label) throw new Error(`the κ store holds no root ${label}`);
  const root = parse(bytes);
  if (root.schema !== ROOT_SCHEMA) throw new Error(`${label} is not a ${ROOT_SCHEMA}`);
  const key = kappa(encoder.encode(`uor-x/guest/1\n${label}`));
  let linked = null;
  const kept = store.bound(key);
  let guest = kept ? store.get(kept) : null;
  if (!guest || kappa(guest) !== kept) {
    linked = link(label, store);
    guest = linked.guest;
    store.bind(key, store.put(guest));
  }
  const module = await compileGuest(guest);
  const dispatch = async (request) => new Uint8Array(runGuest(module, request));
  const acceptance = async () => {
    linked ??= link(label, store);
    const vectors = linked.program.application.acceptanceVectors;
    let passed = 0;
    for (const { request, response } of vectors) {
      const answer = await dispatch(request);
      if (Buffer.from(answer).equals(Buffer.from(response))) passed += 1;
    }
    return { total: vectors.length, passed };
  };
  return { root: label, guest: kappa(guest), name: root.name, dispatch, acceptance };
}
