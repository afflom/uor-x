// uor-x's one runtime on the host: a κ-root, linked from the κ store and run by prism-code's runtime,
// the runtime Verdant Engine vendors for its locked worker (verdant-engine site/worker-runtime). Nothing
// here evaluates a program: every answer is the linked guest answering App.Holo.dispatch.
//
// Answers are kept by κ. A request's answer is a pure function of the root and the request, so it is
// stored under κ(κ(root) ‖ κ(request)) and a repeated request is read back, as Verdant Engine's
// KappaTransitionCache does. A store is a folder of files named by the hex of their κ.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kappa } from "prism-code";
import { CATALOG_SCHEMA, openRoot } from "./kappa.mjs";
import { openLibrary, withLibrary } from "./library.mjs";

const hexOf = (label) => label.slice("blake3:".length);

/** A κ store in a folder: get(label) gives the bytes or null; put(bytes) keeps them and gives their κ. */
export function folderStore(dir) {
  mkdirSync(dir, { recursive: true });
  const at = (label) => join(dir, hexOf(label));
  return {
    get: (label) => (existsSync(at(label)) ? new Uint8Array(readFileSync(at(label))) : null),
    put: (bytes) => {
      const label = kappa(bytes);
      if (!existsSync(at(label))) writeFileSync(at(label), bytes);
      return label;
    },
    bind: (key, label) => writeFileSync(at(key) + ".ref", label),
    bound: (key) => (existsSync(at(key) + ".ref") ? readFileSync(at(key) + ".ref", "utf8") : null),
  };
}

/**
 * Open the κ-root `label` from `store`. Returns `{ root, dispatch(request), acceptance() }`: `dispatch`
 * answers one request (bytes) with the root's answer (bytes), from the store when the same request
 * was answered. Every object is checked against its κ as it is read; an altered one is refused.
 */
export async function openKappa(label, store) {
  const app = await openRoot(label, store);
  const dispatch = async (request) => {
    const key = kappa(new TextEncoder().encode(`uor-x/answer/1\n${label}\n${kappa(request)}`));
    const kept = store.bound(key);
    if (kept) {
      const answer = store.get(kept);
      if (answer && kappa(answer) === kept) return answer;
    }
    const answer = await app.dispatch(request);
    store.bind(key, store.put(answer));
    return answer;
  };
  return { root: label, dispatch, acceptance: app.acceptance };
}

/** The root each language of a unit needs: none and core read with the core root. */
export const ROOT_OF = { none: "core", core: "core", rust: "rust", javascript: "javascript" };

/**
 * Open a κ catalog (host/roots.mjs writes it): `{ rootFor(language) }` gives the opened root for a
 * unit's language, opened once, when a unit first needs it. A catalog without that language's root
 * falls back to `all`, the root that reads every language. Its `dispatch` loads the bodies a run asks
 * for from the language's library (host/library.mjs), when the catalog names one.
 */
export function openCatalog(path, store) {
  const catalog = JSON.parse(readFileSync(path, "utf8"));
  if (catalog.schema !== CATALOG_SCHEMA) throw new Error(`${path} is not a ${CATALOG_SCHEMA}`);
  const roots = new Map();
  const rootOf = (label) => (roots.has(label) ? roots : roots.set(label, openKappa(label, store))).get(label);
  const opened = new Map();
  const rootFor = async (language) => {
    if (!opened.has(language)) {
      const label = catalog.roots[ROOT_OF[language] ?? language] ?? catalog.roots.all;
      if (!label) throw new Error(`${path} names no root that reads ${language} units`);
      const index = catalog.libraries?.[language];
      const library = index ? openLibrary(index, store) : null;
      opened.set(language, (async () => {
        const root = await rootOf(label);
        return { ...root, dispatch: (request) => withLibrary(root.dispatch, library, request) };
      })());
    }
    return opened.get(language);
  };
  return { rootFor };
}
