// uor-x as κ objects: every declaration of the model is an object in a κ store, and a holo is a κ-root
// that names its entry, the program those objects encode to and the guests that run it. Nothing is packaged: a root
// names the objects its entry reaches, so a unit loads only what its language reaches, and objects that two roots
// share are stored once.
//
// The unit is prism-code's own: a declaration and the declarations it calls (model-guest.mjs's
// `closureDigest`, which keys jets). Declarations that call each other form one object, a strongly
// connected group, so an object's κ can name the κ of every object it calls and the graph is a
// Merkle DAG: a change re-addresses only the objects that rest on it.
//
// Linking follows prism-code's: the objects reached are read back as a semantic snapshot, and
// `encodeProgram` (host/program.mjs) and prism-code's `linkGuest` attach them to uor-x's evaluator guest
// (app/guest: prism-code's, with integers as wide as their values), the same steps `prism-code build`
// takes. The root is made after the link and names its result, the program and a guest for each world it serves,
// by κ: what a run reads is named by the root, whatever code made it, so a change to the encoding or the link
// re-addresses the root and everything kept under it. The guest is then run by prism-code's runtime
// (`compileGuest`, `runGuest`), the runtime Verdant Engine vendors.
import { readdirSync, readFileSync } from "node:fs";
import { CHECKPOINT_CONTRACT, canonicalJson, compileGuest, grantOf, kappa, readState, restoreState, runGuest, runStep } from "prism-code";
import { journey } from "./prism.mjs";
import { encodeProgram, EVALUATOR, evaluatorBytes, sessionOf } from "./program.mjs";
import { linkGuest, STATELESS_CONTRACT } from "./link.mjs";

export const OBJECT_SCHEMA = "uor-x/kappa-object/1";
export const ROOT_SCHEMA = "uor-x/kappa-root/3";
export const CATALOG_SCHEMA = "uor-x/kappa-catalog/1";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export { journey } from "./prism.mjs";
const { modelProgram, SNAPSHOT_SPEC } = await journey("model-eval.mjs");

const json = (value) => encoder.encode(canonicalJson(value));
const parse = (bytes) => JSON.parse(decoder.decode(bytes));

/** The bytes `store` holds as `label`, checked against it; `what` names them when it holds none. */
function held(store, label, what) {
  const bytes = store.get(label);
  if (!bytes) throw new Error(`the κ store holds no ${what} ${label}`);
  if (kappa(bytes) !== label) throw new Error(`the κ store's ${what} ${label} hashes to ${kappa(bytes)}`);
  return bytes;
}

/**
 * The key a store keeps a value made from others under (`store.bind`): the κ of `inputs`, every input the value is a
 * function of, by name, with `of` naming what the value is. A change to any input is another key, and a key that
 * takes one more input is another key, so no key is versioned by hand.
 */
export const keyOf = (inputs) => kappa(json(inputs));
/** The bytes `store` keeps under the key of `inputs` (`keyOf`), checked against their κ, or null. */
export function recall(store, inputs) {
  const label = store.bound(keyOf(inputs));
  const bytes = label && store.get(label);
  return bytes && kappa(bytes) === label ? bytes : null;
}
/** Keep `bytes` in `store` under the key of `inputs` (`keyOf`). Gives `bytes`. */
export function remember(store, inputs, bytes) {
  store.bind(keyOf(inputs), store.put(bytes));
  return bytes;
}

// The code that makes a root's program and guests from its objects: every file of app/host and app/guest, by κ. That
// is this module's readBack, host/program.mjs encodeProgram with what it reads (host/octet.mjs, app/guest/format.json),
// host/link.mjs, and package-lock.json, which pins the prism-code whose model-eval.mjs and model-guest.mjs they call.
// A program and a guest are kept under it (`link`), so a change to any of that code makes them again, and one that
// leaves their bytes as they were leaves the root, and everything kept under its guests, as it was.
const CODE_FOLDERS = ["./", "../guest/"];
const CODE = kappa(json(Object.fromEntries(CODE_FOLDERS.flatMap((folder) => {
  const at = new URL(folder, import.meta.url);
  return readdirSync(at, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => [`${folder}${e.name}`, kappa(readFileSync(new URL(e.name, at)))]);
}))));

/**
 * What a unit's answer is a function of (host/verdant.mjs `answer`), and so its least fuel (host/check.mjs
 * fuelToFinish): the κ of the guest that runs it, the κ of the state its session starts from (null for none), the
 * label of the library whose bodies answer its loads (null for none), the paths sent with its first round, and the
 * request's κ.
 */
export const runOf = ({ guest, state = null, library = null, preload = [], request }) =>
  ({ guest, state, library, preload: [...preload], request: kappa(request) });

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
  // A resolved name as { module, name }: the module that declares it (prism-code's `declared`, keyed
  // `<module>::<name>`), or the name alone for a built-in constructor, which no module declares.
  const member = (resolved) => {
    const at = reach.declared.get(resolved);
    return at ? { module: at.module, name: resolved.slice(`${at.module}::`.length) } : { name: resolved };
  };
  return walk(term);
}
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
 * reaches to them. The objects are read back and linked (`link`), and the root names the program and the guests
 * by κ. `fold: false` makes a root whose program folds no call at link (host/program.mjs encodeProgram),
 * so the guest evaluates every call: an equation's root (host/equations.mjs). `worlds` names the worlds the root
 * serves (`link`; `SESSION_ONLY` for a root run only in sessions). Returns `{ root, objects, kappaOf }`:
 * `root` the root's κ, `objects` how many objects the root reaches, `kappaOf` each definition's object κ by qualified name.
 */
export function storeModel(snapshot, store, { name, sources = [], fold = true, worlds = null } = {}) {
  const program = modelProgram(snapshot);
  const { declared } = program.reach;
  const modules = new Map(snapshot.modules.map((m) => [m.name, m]));
  // Each definition the root reaches, its calls qualified: only those are read, so a root of a few definitions in a
  // large model (an equation's) costs what it reaches.
  const kept = new Map();
  const definitions = {
    get: (qualifiedName) => {
      if (!kept.has(qualifiedName)) {
        const at = declared.get(qualifiedName);
        const d = { ...at.d, body: qualified(at.d.body, at.module, program.reach) };
        kept.set(qualifiedName, { module: at.module, lean_module: modules.get(at.module).lean_module, d });
      }
      return kept.get(qualifiedName);
    },
  };
  const applicationName = [...declared].find(([, at]) => at.d?.kind === "definition" && at.d.result?.kind === "named" && at.d.result.member.name === "TextApplication")[0];
  // Only what the application, its entry and its session's functions reach becomes an object.
  const session = sessionOf(snapshot, program);
  const reached = new Set();
  const pending = [applicationName, program.entry, ...(session ? [session.step, session.initial] : [])];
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
  const reaches = {
    snapshot: { spec: snapshot.spec, semantic_id: snapshot.semantic_id, compiler_semantics_id: snapshot.compiler_semantics_id },
    application: { name: applicationName, object: kappaOf.get(applicationName) },
    entry: { name: program.entry, object: kappaOf.get(program.entry) },
    ...(session ? { session: { step: { name: session.step, object: kappaOf.get(session.step) }, initial: { name: session.initial, object: kappaOf.get(session.initial) } } } : {}),
  };
  const root = {
    schema: ROOT_SCHEMA,
    name,
    ...reaches,
    ...link(reaches, store, { fold, worlds }),
    sources: Object.fromEntries(read.map(({ path, bytes }) => [path, store.put(bytes)])),
  };
  return { root: store.put(json(root)), objects: new Set(kappaOf.values()).size, kappaOf };
}

/** The worlds of a root run only in a session (`settledState`): storeModel links its checkpoint world's guest alone. */
export const SESSION_ONLY = Object.freeze([CHECKPOINT_CONTRACT]);

/** A LexLean list term of `items`, each of type `element`. */
export const listTerm = (items, element) => items.reduceRight((tail, head) => ({ kind: "cons", head, tail }), { kind: "nil", element });

// The definitions of a session module (names no LexLean declaration can have, so none of the modules it reads is
// hidden by them): its initial state, its step and entry, and its application.
const INITIAL = "session-initial";
const STEP = "session-step";
const RUN = "session-run";
const APPLICATION = "session-application";

/**
 * A module of its own, `name` (Lean module `lean`), importing `imports`, whose root has a session: its initial state
 * is the term `initial`, of type `state`, read with the names `imports` give; a step is the definition whose Lean name
 * is `step` ((state, bytes) to (state, bytes)), or, with none, one that keeps the state. Its entry answers a request
 * with the request. Its κ-root (storeModel) is evaluated on the guest: the session's state is the value of `initial`,
 * then of each step.
 */
export function sessionModule({ name, lean, imports, state, initial, step = null }) {
  const bytes = { kind: "bytes" };
  const declarations = [
    { kind: "definition", name: INITIAL, parameters: [], result: state, body: initial },
    { kind: "definition", name: RUN, parameters: [{ name: "request", type: bytes }], result: bytes, body: { kind: "var", name: "request" } },
    {
      kind: "definition", name: APPLICATION, parameters: [], result: { kind: "named", member: { name: "TextApplication" }, arguments: [] },
      body: {
        kind: "record", type: { name: "TextApplication" }, fields: [
          { field: "entryRoot", value: { kind: "string", value: `${lean}.${RUN}` } },
          { field: "libraryRoots", value: listTerm([step ?? `${lean}.${STEP}`, `${lean}.${INITIAL}`].map((n) => ({ kind: "string", value: n })), { kind: "string" }) },
          { field: "acceptanceVectors", value: listTerm([], { kind: "named", member: { name: "AcceptanceVector" }, arguments: [] }) },
        ],
      },
    },
  ];
  if (!step) {
    declarations.push({
      kind: "definition", name: STEP, parameters: [{ name: "state", type: state }, { name: "request", type: bytes }],
      result: { kind: "product", left: state, right: bytes },
      body: { kind: "pair", left: { kind: "var", name: "state" }, right: { kind: "var", name: "request" } },
    });
  }
  return { name, lean_module: lean, imports, semantic: { declarations } };
}

/** The objects `label` reaches, read from `store`, each checked by its κ. */
function reachFrom(labels, store) {
  const seen = new Map();
  const pending = [...labels];
  while (pending.length) {
    const label = pending.pop();
    if (seen.has(label)) continue;
    const object = parse(held(store, label, "object"));
    if (object.schema !== OBJECT_SCHEMA) throw new Error(`${label} is not a ${OBJECT_SCHEMA}`);
    seen.set(label, object);
    pending.push(...Object.values(object.calls));
  }
  return [...seen.values()];
}

/** The root `label`, read from `store` and checked. */
function rootAt(label, store) {
  const root = parse(held(store, label, "root"));
  if (root.schema !== ROOT_SCHEMA) throw new Error(`${label} is not a ${ROOT_SCHEMA}`);
  return root;
}

/** The objects a root's `application`, `entry` and `session` reach, read back from `store` as a semantic snapshot: `{ snapshot, program }`. */
function readBack(root, store) {
  const modules = new Map();
  const session = root.session ? [root.session.step.object, root.session.initial.object] : [];
  for (const object of reachFrom([root.application.object, root.entry.object, ...session], store)) {
    for (const { module, lean_module, d } of object.declarations) {
      if (!modules.has(module)) modules.set(module, { name: module, lean_module, imports: [], semantic: { declarations: [] } });
      modules.get(module).semantic.declarations.push(d);
    }
  }
  const snapshot = { ...root.snapshot, spec: root.snapshot.spec ?? SNAPSHOT_SPEC, modules: [...modules.values()] };
  const program = modelProgram(snapshot);
  if (program.entry !== root.entry.name) throw new Error(`a root names the entry ${root.entry.name}, but its application's is ${program.entry}`);
  return { snapshot, program };
}

/** The root `label`'s objects read back as its semantic snapshot. Returns `{ root, snapshot, program }`. */
export function snapshotOf(label, store) {
  const root = rootAt(label, store);
  return { root, ...readBack(root, store) };
}

/**
 * Link what a root `reaches` (its snapshot, application, entry and session, by κ in `store`): its objects read back
 * (`readBack`), encoded as the evaluator guest's program (host/program.mjs encodeProgram, `fold` as storeModel takes
 * it) and attached to the pinned evaluator guest for each of `worlds` (host/link.mjs linkGuest): by default the
 * stateless world, and the checkpoint world (hologram:guest/core-wasm@3) when it has a session; a root run only in
 * sessions (an equation's) names the checkpoint world alone. Everything is put into `store`, and the root's parts that
 * name it are returned: `{ evaluator, program: { bytes, tables }, guests }`, `tables` encodeProgram's tables (what a
 * value the guest gives back names) and `guests` each world's guest by contract. The program is a pure function of
 * what the root reaches, `fold` and the code (`CODE`), and a guest of the evaluator, the program, its world and the
 * code, so each is kept under those and made only when the store lacks it.
 */
function link(reaches, store, { fold, worlds }) {
  const served = worlds ?? [STATELESS_CONTRACT, ...(reaches.session ? [CHECKPOINT_CONTRACT] : [])];
  if (served.includes(CHECKPOINT_CONTRACT) && !reaches.session) throw new Error(`a root with no session serves no world ${CHECKPOINT_CONTRACT}`);
  const encoding = { of: "program", code: CODE, reaches, fold };
  const kept = recall(store, encoding);
  let program = kept && parse(kept);
  if (!program) {
    const { bytes, ...tables } = encodeProgram(readBack(reaches, store).snapshot, { fold });
    program = { bytes: store.put(bytes), tables: store.put(json(tables)) };
    remember(store, encoding, json(program));
  }
  const guestFor = (contract) => {
    const linking = { of: "guest", code: CODE, evaluator: EVALUATOR.kappa, program: program.bytes, contract };
    if (!recall(store, linking)) {
      store.put(evaluatorBytes());
      remember(store, linking, linkGuest(evaluatorBytes(), held(store, program.bytes, "program"), contract));
    }
    return store.bound(keyOf(linking));
  };
  return { evaluator: EVALUATOR.kappa, program, guests: Object.fromEntries(served.map((contract) => [contract, guestFor(contract)])) };
}

/**
 * The root `label`'s program as the evaluator guest runs it, read from `store`: `{ root, encoded }`, `encoded`
 * host/program.mjs encodeProgram's result (its bytes and tables) as the root names it.
 */
export function programOf(label, store) {
  const root = rootAt(label, store);
  const tables = parse(held(store, root.program.tables, "program's tables"));
  return { root, encoded: { bytes: held(store, root.program.bytes, "program"), ...tables } };
}

/**
 * Open the κ-root `label` from `store`: its guests are the ones it names, each checked against its κ. Returns
 * `{ root, name, session, guests, dispatch(request), acceptance(), open(state) }`, `guests` the κ of the guest of each
 * world it serves, by contract. When the root has a session (hologram:guest/core-wasm@3),
 * `open(state)` starts one on a fresh instance, empty or holding the state bytes `state`: `{ step(request), state() }`,
 * `step` answering a request with the model's step and `state` giving the resident state's bytes.
 */
export async function openRoot(label, store) {
  const root = rootAt(label, store);
  const guestFor = (contract) => {
    if (!Object.hasOwn(root.guests, contract)) throw new Error(`the root ${label} serves no world ${contract}`);
    return held(store, root.guests[contract], `guest for ${contract}`);
  };
  // The stateless guest is linked and compiled when the first request needs it: a root run only in sessions (an
  // equation's) never links it.
  let module = null;
  const dispatch = async (request) => {
    module ??= await compileGuest(guestFor(STATELESS_CONTRACT));
    return new Uint8Array(runGuest(module, request));
  };
  const acceptance = async () => {
    const vectors = readBack(root, store).program.application.acceptanceVectors;
    let passed = 0;
    for (const { request, response } of vectors) {
      const answer = await dispatch(request);
      if (Buffer.from(answer).equals(Buffer.from(response))) passed += 1;
    }
    return { total: vectors.length, passed };
  };
  let checkpointGuest = null;
  const open = async (state = null) => {
    if (!root.session) throw new Error(`the root ${label} has no session`);
    checkpointGuest ??= await compileGuest(guestFor(CHECKPOINT_CONTRACT), grantOf(null), CHECKPOINT_CONTRACT);
    const instance = new WebAssembly.Instance(checkpointGuest, {});
    if (state) restoreState(instance, state);
    return {
      step: async (request) => {
        const [answer, ...more] = runStep(instance, request);
        if (!answer || more.length) throw new Error(`a step of ${label} answered ${more.length + (answer ? 1 : 0)} responses, not one`);
        return answer;
      },
      state: () => readState(instance),
    };
  };
  return { root: label, name: root.name, session: Boolean(root.session), guests: root.guests, dispatch, acceptance, open };
}

/**
 * The state the session of the root `label` settles in: its initial state, stepped with an empty request until a
 * step leaves it as it was (a session module's own step keeps it at once). The state is a pure function of the
 * root's session guest, so it is kept by κ under that guest, and a guest whose state is kept is not run again.
 */
export async function settledState(label, store) {
  const opened = await openRoot(label, store);
  const inputs = { of: "settled-state", guest: opened.guests[CHECKPOINT_CONTRACT] };
  const known = recall(store, inputs);
  if (known) return known;
  const session = await opened.open();
  const none = new Uint8Array();
  let state = session.state();
  for (let previous = null; !previous || !Buffer.from(state).equals(Buffer.from(previous));) {
    previous = state;
    await session.step(none);
    state = session.state();
  }
  return remember(store, inputs, state);
}
