// uor-x's one runtime on the host: a κ-root, linked from the κ store and run by prism-code's runtime,
// the runtime Verdant Engine vendors for its locked worker (verdant-engine site/worker-runtime). Nothing
// here evaluates a program: every answer is the linked guest answering App.Holo.dispatch.
//
// Answers are kept by κ. A request's answer is a pure function of the root and the request, so it is
// stored under κ(κ(root) ‖ κ(request)) and a repeated request is read back, as Verdant Engine's
// KappaTransitionCache does. A store is a folder of files named by the hex of their κ.
//
// A root whose model offers a session (hologram:guest/core-wasm@3: App.Holo's step and initial state) answers a
// unit in a session that starts from the language's checkpoint: the state roots.mjs leaves after a warm-up unit,
// named by κ in the catalog. The state is the model's App.Session cache (the library bodies it decoded and the
// realm the language's prelude leaves), so a unit neither decodes those bodies nor runs the prelude again. The
// answer is the one the stateless entry gives (App.Export::run is the step from the empty cache).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkpointBytes, kappa } from "prism-code";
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
 * Open the κ-root `label` from `store`. Returns `{ root, checkpoint, library, dispatch(request), answer(request,
 * options), acceptance(), open(state), session }` (`library` the label of its library's index): `dispatch` answers one request (bytes) with the root's stateless answer (bytes), from the
 * store when the same request was answered; `answer` answers a unit's request with the bodies of `library` it asks
 * for (host/library.mjs withLibrary), in a session from the state the checkpoint κ `checkpoint` names when the root
 * has sessions, and keeps the answer by κ. Every object is checked against its κ as it is read; an altered one is
 * refused.
 */
export async function openKappa(label, store, { library = null, checkpoint = null } = {}) {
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
  const state = checkpoint ? await checkpointBytes(checkpoint, store) : null;
  /**
   * `library`: the opened library to load bodies from (the root's own by default); `preload`: the library paths the
   * unit names; `round(request, answer, ms)`: told of each round.
   */
  const answer = async (request, { library: bodies = library, preload = [], round = null } = {}) => {
    const timed = (step) => async (r) => {
      const started = Date.now();
      const got = await step(r);
      round?.(r, got, Date.now() - started);
      return got;
    };
    if (!app.session) return withLibrary(timed(dispatch), bodies, request, preload);
    // A session's answer is a function of the root, the state it starts from, the library and the request.
    const key = kappa(new TextEncoder().encode(`uor-x/answer/3\n${label}\n${checkpoint ?? ""}\n${bodies?.label ?? ""}\n${kappa(request)}`));
    const kept = store.bound(key);
    if (kept) {
      const got = store.get(kept);
      if (got && kappa(got) === kept) return got;
    }
    const session = await app.open(state);
    const got = await withLibrary(timed(session.step), bodies, request, preload);
    store.bind(key, store.put(got));
    return got;
  };
  return { root: label, checkpoint, library: library?.label ?? null, session: app.session, dispatch, answer, acceptance: app.acceptance, open: app.open };
}

// The root a unit's language needs, where it is not the language's own: a unit of no language reads with core's.
const ROOT_OF = { none: "core" };
/** The name of the root a unit of `language` reads with. */
export const rootOf = (language) => ROOT_OF[language] ?? language;

/**
 * Open a κ catalog (host/roots.mjs writes it): `{ rootFor(language) }` gives the opened root for a
 * unit's language, opened once, when a unit first needs it. A catalog without that language's root
 * falls back to `all`, the root that reads every language. Its `dispatch(request, preload)` answers a unit's
 * request (`answer` above) with the language's library and from its checkpoint, when the catalog names them.
 */
export function openCatalog(path, store) {
  const catalog = JSON.parse(readFileSync(path, "utf8"));
  if (catalog.schema !== CATALOG_SCHEMA) throw new Error(`${path} is not a ${CATALOG_SCHEMA}`);
  const opened = new Map();
  const rootFor = async (language) => {
    if (!opened.has(language)) {
      const name = catalog.roots[rootOf(language)] ? rootOf(language) : "all";
      const label = catalog.roots[name];
      if (!label) throw new Error(`${path} names no root that reads ${language} units`);
      const index = catalog.libraries?.[language];
      const library = index ? openLibrary(index, store) : null;
      opened.set(language, (async () => {
        const root = await openKappa(label, store, { library, checkpoint: catalog.checkpoints?.[name] ?? null });
        return { ...root, dispatch: (request, preload = []) => root.answer(request, { preload }) };
      })());
    }
    return opened.get(language);
  };
  return { rootFor, catalog };
}
