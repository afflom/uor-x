// A language's library as κ objects: one object per body, plus the index that names each body's κ by
// its path. A unit carries only its own bodies. When a run reaches a body the unit lacks, core stops with
// `effect "uor.load" [text path]` and the app answers "load: <path>\n..." (App.Drive::loadAnswer). The
// host then finds each path here and asks again, with the bodies appended as `body` records (a session is sent those
// records alone, as a load reply: withLibrary). A path the index lacks goes back as an `absent` record, and the run
// reads it as `unlinked path`, as core does.
//
// A body object is the packed body (host/packed.mjs), exactly the bytes App.Decode.Mir::decodeBody (or
// Js::decodeBody) reads, and its κ is the κ of those bytes. The body is self-contained: records and constructors,
// naming no other definition.
//
// The index is a path trie (host/trie.mjs), each node its own κ object, so a run reads the nodes on the way down to
// the paths it reaches, not a table of every path. A path's value is its body's κ and what the body reaches: the other
// index paths a body names (a Mir call names its callee's path as a string literal; a JavaScript body lists its static
// callees in `loads`). So when a run asks for a path, the host sends everything that path reaches, and a run takes
// one round per path reached only dynamically, not one per call depth.
//
// A library's bodies are LexLean modules (rust's RustLibrary, in its fixtures project; js's Js.Library, which
// js/frontend/library.mjs writes from the prelude), read through LexLean's snapshot, never as text: each body
// packed from its IR, its path its record's `path` field, what it names the string literals it holds.
import { canonicalJson, kappa } from "prism-code";
import { definitionsOf, snapshot } from "./model.mjs";
import { packer } from "./packed.mjs";
import { strings } from "./term.mjs";
import { buildTrie, digestOf, openTrie } from "./trie.mjs";

export const INDEX_SCHEMA = "uor-x/library-index/2";

/**
 * The bodies of `modules` in the snapshot of `member`'s project `scope`, as { path, bytes, names }: their data
 * definitions that are records (a module may also define what its bodies lower to, as Js.Library's pf<i> are).
 * `names` are the paths a body reaches: the string literals of its `loads` field when it has one (a JavaScript body's
 * static callees; a path its functions' stubs name is reached only when a closure of one is called, and is loaded
 * then), and otherwise every string literal it holds (a Mir call names its callee's path).
 */
export function bodiesOfModules(member, scope, modules) {
  const { pack } = packer();
  return definitionsOf(snapshot(member, scope), modules).filter(({ body }) => body.kind === "record").map(({ module, name, body, type }) => {
    const field = (named) => body.fields.find((f) => f.field === named)?.value;
    const path = field("path");
    if (path?.kind !== "string") throw new Error(`${module}::${name} is not a body record with a path`);
    return { path: path.value, bytes: pack(body, type, module), names: strings(field("loads") ?? body) };
  });
}

/**
 * Store every body of `bodies` ({ path, bytes, names }) and their index; give the index κ. The index is
 * `uor-x/library-index/2` { schema, bodies: κ }, `bodies` the root of a path trie (host/trie.mjs) whose value for a
 * body's path is the body's κ and the other index paths it reaches.
 */
export function storeLibrary(bodies, store) {
  const byPath = new Map();
  for (const { path, bytes, names } of bodies) {
    const label = store.put(bytes);
    const known = byPath.get(path);
    if (known && known.label !== label) throw new Error(`two bodies have the path ${path}`);
    byPath.set(path, { label, digest: digestOf(bytes), names: [...(known?.names ?? []), ...names] });
  }
  const entries = [...byPath].map(([path, { digest, names }]) => ({ path, digest, names: names.filter((p) => p !== path && byPath.has(p)) }));
  return store.put(new TextEncoder().encode(canonicalJson({ schema: INDEX_SCHEMA, bodies: buildTrie(entries, store) })));
}

/**
 * Open the index `label` from `store`: `{ label, paths(), has(path), body(path), reach(path) }`. `paths` gives every path the
 * index holds; `has` tells whether it holds a path; `body` gives a body's bytes, checked against its κ, or null; `reach`
 * gives every path the body reaches, itself first. Each reads only the trie nodes on its paths' way down.
 */
export function openLibrary(label, store) {
  const bytes = store.get(label);
  if (!bytes || kappa(bytes) !== label) throw new Error(`the κ store lacks the library index ${label}`);
  const index = JSON.parse(new TextDecoder().decode(bytes));
  if (index.schema !== INDEX_SCHEMA) throw new Error(`${label} is not a ${INDEX_SCHEMA}`);
  const trie = openTrie(index.bodies, store);
  return {
    label,
    paths: trie.paths,
    has: (path) => trie.lookup(path) !== null,
    body: (path) => {
      const found = trie.lookup(path);
      return found && bodyAt(store, found.label, path);
    },
    reach: (path) => {
      const seen = new Set([path]);
      for (const p of seen) for (const q of trie.lookup(p)?.names ?? []) seen.add(q);
      return [...seen];
    },
  };
}

/** The body `store` holds as `label` (the body of `path`), checked against its κ. */
export function bodyAt(store, label, path) {
  const bytes = store.get(label);
  if (!bytes) throw new Error(`the κ store lacks the body ${label} (${path})`);
  if (kappa(bytes) !== label) throw new Error(`the body stored as ${label} (${path}) is not what it names`);
  return bytes;
}

const LOAD = "load: ";
// The first line of a load reply (App.Container::replyMagic): the records a round adds follow it.
const REPLY = "uor-x-load 1\n";
const record = (tag, bytes) => [new TextEncoder().encode(`${tag} ${bytes.length}\n`), bytes, new TextEncoder().encode("\n")];
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, (at += p.length) - p.length);
  return out;
};

/**
 * Answer `request` with `dispatch`, loading library bodies as the answers ask. A request is
 * "<type>\n<container>" and a container's records come last, so the bodies (and absent paths) are
 * appended to the request as it stands, with every body an asked path reaches (the index's `reaches`).
 * The first round already carries what `preload` reaches: the library paths the caller knows the unit names
 * (unit.mjs definesOf gives them for a unit of LexLean definitions). Each round adds a path not given before, so the library's size bounds the rounds; a path
 * asked for after it was given is refused, because its body did not satisfy the run.
 *
 * `dispatch(request, reply)` is given each round's whole request (the first round's followed by every body and absent
 * record given since), and after the first round the round's load reply too: only the records the round adds, after
 * the reply's first line (App.Container::reply). The stateless entry answers the whole request: it keeps nothing, so
 * each of its rounds runs from the start, and a unit's default fuel is the length of its own records. A session
 * answers the reply (`continuing`): it continues the runs the last round stopped, with the unit as it read it then,
 * so a round reads and lowers only the bodies it brings.
 */
export async function withLibrary(dispatch, library, request, preload = []) {
  const given = new Set();
  // The bodies `paths` reach that were not given yet, as records to append.
  const give = (paths) => paths.flatMap((path) => (library?.reach(path) ?? [path]).filter((p) => !given.has(p)).flatMap((p) => {
    given.add(p);
    const body = library?.body(p);
    return body ? record("body", body) : record("absent", new TextEncoder().encode(p));
  }));
  let asked = concat([request, ...give(preload.filter((p) => library?.has(p)))]);
  let reply;
  for (;;) {
    const answer = await dispatch(asked, reply);
    const text = new TextDecoder().decode(answer.subarray(0, LOAD.length));
    if (text !== LOAD) return answer;
    const paths = new TextDecoder().decode(answer.subarray(LOAD.length)).split("\n").filter(Boolean);
    const again = paths.find((path) => given.has(path));
    if (again) throw new Error(`the run asked again for ${again} after it was given`);
    const added = give(paths);
    asked = concat([asked, ...added]);
    reply = concat([new TextEncoder().encode(REPLY), ...added]);
  }
}

/**
 * A session's `step` as `withLibrary`'s dispatch: the first round's request, then each round's load reply. The session
 * (App.Export::step) keeps the unit it read and the runs a round stopped (App.Session::Waiting) for the next step
 * alone: a reply continues them, any other request drops them. Its answer to the last reply is the stateless entry's
 * to the whole request.
 */
export const continuing = (step) => (request, reply) => step(reply ?? request);
