// A language's library as κ objects: one object per body, plus the index that names each body's κ by
// its path. A unit carries only its own bodies. When a run reaches a body the unit lacks, core stops with
// `effect "uor.load" [text path]` and the app answers "load: <path>\n..." (App.Drive::loadAnswer). The
// host then finds each path here and asks again, with the bodies appended as `body` records. A path the
// index lacks goes back as an `absent` record, and the run reads it as `unlinked path`, as core does.
//
// A body object is the printed body term, exactly the bytes App.Decode.Mir::decodeBody (or Js::decodeBody)
// reads, and its κ is the κ of those bytes. The term is self-contained: records and constructors, naming no
// other definition.
//
// The index also records what each body reaches: the other index paths a body names (a Mir call names its
// callee's path as a string literal; a JavaScript body lists its static callees in `loads`). So when a run asks for
// a path, the host sends everything that path reaches, and a run takes one round per path reached only
// dynamically, not one per call depth.
//
// A library comes from one of two places, and neither is read as text here. A member whose bodies are LexLean
// modules (rust's RustLibrary, in its fixtures project) gives them through LexLean's snapshot: each body printed
// from its IR (host/term.mjs), its path its record's `path` field, what it names the string literals it holds. A
// front end that writes its bodies as terms (js: frontend/library.mjs) gives an index, [{ path, file, loads }],
// each file the body's bytes as they are stored.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalJson, kappa } from "prism-code";
import { definitionsOf, snapshot } from "./model.mjs";
import { strings } from "./term.mjs";

export const INDEX_SCHEMA = "uor-x/library-index/1";

/** The bodies of `modules` in the snapshot of `member`'s project `scope`, as { path, bytes, names }. */
export function bodiesOfModules(member, scope, modules) {
  return definitionsOf(snapshot(member, scope), modules).map(({ module, name, body, text }) => {
    const path = body.kind === "record" ? body.fields.find((f) => f.field === "path")?.value : null;
    if (path?.kind !== "string") throw new Error(`${module}::${name} is not a body record with a path`);
    return { path: path.value, bytes: new TextEncoder().encode(text), names: strings(body) };
  });
}

/** The bodies an index file lists, [{ path, file, loads }] with each file beside it, as { path, bytes, names }. */
export function bodiesOfIndex(indexFile) {
  return JSON.parse(readFileSync(indexFile, "utf8")).map(({ path, file, loads }) => ({ path, bytes: readFileSync(join(dirname(indexFile), file)), names: loads }));
}

/** Store every body of `bodies` ({ path, bytes, names }) and their index; give the index κ. */
export function storeLibrary(bodies, store) {
  const index = {};
  for (const { path, bytes } of bodies) {
    const label = store.put(bytes);
    if (index[path] && index[path] !== label) throw new Error(`two bodies have the path ${path}`);
    index[path] = label;
  }
  const reaches = {};
  for (const { path, names } of bodies) {
    const callees = [...new Set(names)].filter((p) => p !== path && Object.hasOwn(index, p)).sort();
    if (callees.length) reaches[path] = callees;
  }
  return store.put(new TextEncoder().encode(canonicalJson({ schema: INDEX_SCHEMA, bodies: index, reaches })));
}

/**
 * Open the index `label` from `store`: `{ label, paths(), has(path), body(path), reach(path) }`. `paths` gives every path the
 * index holds; `has` tells whether it holds a path; `body` gives a body's bytes, checked against its κ, or null; `reach`
 * gives every path the body reaches, itself first.
 */
export function openLibrary(label, store) {
  const bytes = store.get(label);
  if (!bytes || kappa(bytes) !== label) throw new Error(`the κ store lacks the library index ${label}`);
  const index = JSON.parse(new TextDecoder().decode(bytes));
  if (index.schema !== INDEX_SCHEMA) throw new Error(`${label} is not a ${INDEX_SCHEMA}`);
  return {
    label,
    paths: () => Object.keys(index.bodies),
    has: (path) => Object.hasOwn(index.bodies, path),
    body: (path) => {
      // Own keys only: a path such as "constructor" names nothing in the index.
      if (!Object.hasOwn(index.bodies, path)) return null;
      const at = index.bodies[path];
      const bytes = store.get(at);
      if (!bytes) throw new Error(`the κ store lacks the body ${at} (${path})`);
      if (kappa(bytes) !== at) throw new Error(`the body stored as ${at} (${path}) is not what it names`);
      return bytes;
    },
    reach: (path) => {
      const seen = new Set([path]);
      for (const p of seen) for (const q of (index.reaches && Object.hasOwn(index.reaches, p) ? index.reaches[p] : [])) seen.add(q);
      return [...seen];
    },
  };
}

const LOAD = "load: ";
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
 * Every round sends the whole container, the bodies of earlier rounds included, so a session's step (which keeps
 * the bodies it decoded, App.Session) answers what the stateless entry answers: a unit's default fuel is its
 * container's length.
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
  for (;;) {
    const answer = await dispatch(asked);
    const text = new TextDecoder().decode(answer.subarray(0, LOAD.length));
    if (text !== LOAD) return answer;
    const paths = new TextDecoder().decode(answer.subarray(LOAD.length)).split("\n").filter(Boolean);
    const again = paths.find((path) => given.has(path));
    if (again) throw new Error(`the run asked again for ${again} after it was given`);
    asked = concat([asked, ...give(paths)]);
  }
}
