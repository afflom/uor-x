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
// The index also records what each body reaches: every index path its bytes name as a string literal (a Mir
// call names its callee's path; a JavaScript body lists its static callees in `loads`). So when a run asks
// for a path, the host sends everything that path reaches, and a run takes one round per path reached only
// dynamically, not one per call depth.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, kappa } from "prism-code";
import { definitions } from "./unit.mjs";
import { isIdent, literalAfter, literals } from "./scan.mjs";

export const INDEX_SCHEMA = "uor-x/library-index/1";

// A LexLean string literal's text (its escapes are JSON's: \" \\ \uXXXX), or null when JSON reads it otherwise.
const textOf = (literal) => { try { return JSON.parse(literal); } catch { return null; } };
/** The distinct paths `has` holds that `text` names as string literals, sorted. */
const named = (text, has) => [...new Set(literals(text).map((l) => textOf(l.literal)))].filter((p) => p !== null && has(p)).sort();
// The first field of a body record is its path: "(record [<Module>::]Body {path := "<path>", ...".
function pathOf(term) {
  const open = term.indexOf(" {path := ");
  if (!term.startsWith("(record ") || open < 0) return null;
  const type = term.slice("(record ".length, open);
  const [module, short] = type.includes("::") ? [type.slice(0, type.lastIndexOf("::")), type.slice(type.lastIndexOf("::") + 2)] : ["", type];
  if (short !== "Body" || [...module].some((c) => c !== "." && !isIdent(c))) return null;
  const found = literalAfter(term, " {path := ", open);
  return found ? textOf(found.literal) : null;
}

/** Store every body of the package folder `dir` (one `.lex.tex` per body) and its index; give the index κ. */
export function storeLibrary(dir, store) {
  const bodies = {};
  const terms = new Map();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".lex.tex")).sort()) {
    for (const [name, term] of definitions(readFileSync(join(dir, file), "utf8"))) {
      const path = pathOf(term);
      if (path === null) throw new Error(`${file}: ${name} is not a body record`);
      const label = store.put(new TextEncoder().encode(term));
      if (bodies[path] && bodies[path] !== label) throw new Error(`${file}: two bodies have the path ${path}`);
      bodies[path] = label;
      terms.set(path, term);
    }
  }
  const reaches = {};
  for (const [path, term] of terms) {
    const callees = named(term, (p) => p !== path && Object.hasOwn(bodies, p));
    if (callees.length) reaches[path] = callees;
  }
  return store.put(new TextEncoder().encode(canonicalJson({ schema: INDEX_SCHEMA, bodies, reaches })));
}

/**
 * Open the index `label` from `store`: `{ body(path), reach(path), named(bytes) }`. `body` gives a body's
 * bytes, checked against its κ, or null; `reach` gives every path the body reaches, itself first; `named`
 * gives the index paths that `bytes` name as string literals.
 */
export function openLibrary(label, store) {
  const bytes = store.get(label);
  if (!bytes || kappa(bytes) !== label) throw new Error(`the κ store lacks the library index ${label}`);
  const index = JSON.parse(new TextDecoder().decode(bytes));
  if (index.schema !== INDEX_SCHEMA) throw new Error(`${label} is not a ${INDEX_SCHEMA}`);
  return {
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
    named: (bytes) => named(new TextDecoder().decode(bytes), (p) => Object.hasOwn(index.bodies, p)),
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
 * The first round already carries what the request itself names (a unit lists the library bodies it calls,
 * as a body does). Each round adds a path not given before, so the library's size bounds the rounds; a path
 * asked for after it was given is refused, because its body did not satisfy the run.
 */
export async function withLibrary(dispatch, library, request) {
  const given = new Set();
  // The bodies `paths` reach that were not given yet, as records to append.
  const give = (paths) => paths.flatMap((path) => (library?.reach(path) ?? [path]).filter((p) => !given.has(p)).flatMap((p) => {
    given.add(p);
    const body = library?.body(p);
    return body ? record("body", body) : record("absent", new TextEncoder().encode(p));
  }));
  let asked = concat([request, ...give(library?.named(request) ?? [])]);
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
