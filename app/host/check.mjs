// The end-to-end check a root passes before the catalog names it: real units of its languages, run on
// the evaluator guest, with library bodies loaded from the κ store as the runs ask for them. Acceptance
// vectors only show that the guest links and answers. These show that it runs programs.
//
// examples/checks.json lists the units, in a plan's fields (host/convert.mjs), each with what it must show:
//   "expect": "pass"                every test of the unit passes, run with the least fuel it needs (leastFuel)
//   "expect": {"same": {...}}       its answer is byte-identical to the answer for the same unit with these
//                                   fields replaced (a unit of its own bodies against the whole linked program)
// A unit's definitions are the data definitions of its `modules` (a module, or a module and every module inside
// it) in LexLean's snapshot of the workspace member `member`'s project `scope` (host/unit.mjs definesOf): the
// Rust fixtures' project for Rust units, host/lexlean for the example units (Accept.Behaviour is the rust
// `accept` unit's behaviour facet, a core program: write it again with convert.mjs --types
// text/x-lexlean;facet=behaviour when core's Syntax changes). "cases": FILE takes the tests from a fixture's
// cases file: each case of no arguments whose body is not a library body (a unit's tests name its own
// functions). A unit is named in module form, so its vectors answer is the module <name>.Vectors, which LexLean
// reads (host/model.mjs vectorsOf). When a guest traps, the reference evaluator (host/reference.mjs) answers the
// same unit, loading the same library, to compare with.
import { readFileSync } from "node:fs";
import { kappa } from "prism-code";
import { resolve } from "node:path";
import { CHECKPOINT, recall, remember, runOf } from "./kappa.mjs";
import { container, definesOf } from "./unit.mjs";
import { continuing, withLibrary } from "./library.mjs";
import { vectorsOf, vectorsOfAnswers } from "./model.mjs";
import { referenceAnswer } from "./reference.mjs";

export const CHECKS = new URL("./examples/checks.json", import.meta.url);
/** The vectors facet's media type (Facets.Vectors::mediaType): a unit's tests as acceptance vectors. */
export const VECTORS = "text/x-lexlean;facet=vectors";
const PASS = "pass ";
// An answer is reported by its first line: a refusal or a facet's header.
const firstLine = (answer) => Buffer.from(answer).toString().split("\n")[0];

/** The vectors request for a checks.json `unit` (its file paths relative to `base`), and the library paths it names. */
export function requestOf(unit, base, library) {
  const cases = unit.cases && JSON.parse(readFileSync(resolve(base, unit.cases), "utf8"));
  const testList = cases?.filter((c) => c.args.length === 0 && !library?.has(c.body)).map((c) => ({ name: c.body, body: c.body, expectsPanic: false }));
  const { defines, names } = definesOf(unit.member, unit.scope, unit.modules);
  const bytes = container({
    ...unit,
    defines,
    manifests: (unit.manifests ?? []).map((path) => ({ path, bytes: readFileSync(resolve(base, path)) })),
    structureJson: unit.structureJson && resolve(base, unit.structureJson),
    testList,
  });
  return { request: new Uint8Array(Buffer.concat([Buffer.from(VECTORS + "\n"), bytes])), preload: names };
}

/** Answer a unit's `request` on `root` with `library`: { answer }, or { trapped } when the guest trapped. */
async function answerOf(root, library, { request, preload }) {
  try {
    return { answer: Buffer.from(await root.answer(request, { library, preload })) };
  } catch (error) {
    return { trapped: error.message };
  }
}

/** The responses of a vectors `answer` of the unit `name`. */
const responsesOf = (answer, name) => vectorsOf(answer, name).map((v) => v.response);
/**
 * The acceptance vectors of each of `answers` ({ answer, unit }: `answer` the κ of a vectors answer of the root `root`,
 * kept in `store`; `unit` its unit's name, a name no other unit of `answers` has). Reading an answer is a function of
 * its bytes, of the module it is read as (its unit's) and of the model they name, the root's, so each reading is kept
 * by κ in `store`, and the answers not read before are read together, in one LexLean run (host/model.mjs
 * vectorsOfAnswers).
 */
export function readAnswers(answers, root, store) {
  const inputsOf = ({ answer, unit }) => ({ of: "vectors", model: root, answer, unit });
  const keptOf = (a) => {
    const kept = recall(store, inputsOf(a));
    return kept && JSON.parse(new TextDecoder().decode(kept));
  };
  const unread = [...new Map(answers.filter((a) => !keptOf(a)).map((a) => [a.answer, a])).values()];
  const bytesOf = (answer) => {
    const bytes = store.get(answer);
    if (!bytes || kappa(bytes) !== answer) throw new Error(`the κ store holds no answer ${answer}`);
    return bytes;
  };
  if (unread.length) {
    const read = vectorsOfAnswers(unread.map(({ answer, unit }) => ({ answer: bytesOf(answer), unit })));
    unread.forEach((a, i) => remember(store, inputsOf(a), new TextEncoder().encode(JSON.stringify(read[i]))));
  }
  return answers.map(keptOf);
}
/** True when `responses` hold tests and every one passes. */
const passes = (responses) => responses.length > 0 && responses.every((r) => r.startsWith(PASS));

// The least power of two: the fuel a measure starts from when it is given no guess.
const LEAST_FUEL = 1;

/**
 * The least fuel, a power of two, with which a request finishes on the root `root` with `library`: `attempt(fuel)`
 * runs the request with that fuel and gives { got, responses }, its vectors' responses. A response with no fuel at
 * all is that of a run that stopped for want of fuel, so a request finishes with a fuel when every response differs
 * from the one it gives with none. More fuel never changes a finished outcome (core's fuel law), so a request that
 * finishes with a fuel finishes with every greater one, and the least power of two is found from any power of two
 * `from` (a guess, such as the fuel of a like request): doubled while the request does not finish, halved while it
 * still does. From 1, the fuel is doubled from 1. A request that never finishes is not refused: no fuel shows that
 * it never will. The fuel is a pure function of what the run is a function of but its fuel: `run`, those of the
 * request with fuel 0 (host/kappa.mjs runOf: the guest, the state a session starts from, since a realm is reused only
 * by a run of at least its fuel, App.Drive realmFor, the library, the bodies sent first and the request). So `store`
 * keeps it under their κ, and a request measured before is run once, with it.
 * Returns { fuel, got, responses }, what `attempt` gave for that fuel.
 */
export async function fuelToFinish(run, store, attempt, from = LEAST_FUEL) {
  const inputs = { of: "least-fuel", ...run };
  const kept = recall(store, inputs);
  if (kept) {
    const fuel = Number(new TextDecoder().decode(kept));
    return { fuel, ...(await attempt(fuel)) };
  }
  const starved = (await attempt(0)).responses;
  // What `attempt` gives for `fuel` when the request finishes with it, or null.
  const finished = async (fuel) => {
    const tried = await attempt(fuel);
    if (tried.responses.length !== starved.length) throw new Error(`${tried.responses.length} responses with fuel ${fuel}, ${starved.length} with none`);
    return tried.responses.every((r, i) => r !== starved[i]) ? tried : null;
  };
  if (from < LEAST_FUEL || !Number.isInteger(Math.log2(from))) throw new Error(`the fuel to start from, ${from}, is not a power of two`);
  let fuel = from;
  let tried = await finished(fuel);
  if (tried) {
    while (fuel > LEAST_FUEL) {
      const lower = await finished(fuel / 2);
      if (!lower) break;
      [fuel, tried] = [fuel / 2, lower];
    }
  } else {
    do tried = await finished((fuel *= 2));
    while (!tried);
  }
  remember(store, inputs, new TextEncoder().encode(String(fuel)));
  return { fuel, ...tried };
}

/**
 * The least fuel, a power of two, with which the "pass" `unit` (its paths relative to `base`) finishes with
 * `library`, when `run(u)` answers its variant `u` (`fuelToFinish`): the fuel it is checked with, measured rather
 * than stated. `runFor({ request, preload })` is what `run` is a function of but the fuel (host/kappa.mjs runOf), given
 * the unit's request with fuel 0 and the paths it names. A unit that finishes without passing is refused. Returns
 * { fuel, got }, `got` what `run` gave for that fuel.
 */
export async function leastFuel(unit, base, { runFor, library, store }, run) {
  const unfuelled = requestOf({ ...unit, fuel: 0 }, base, library);
  // The responses of each answer read so far, by its text: runs that stop alike give one answer whatever their fuel,
  // so LexLean reads it once.
  const read = new Map();
  const attempt = async (fuel) => {
    const got = await run({ ...unit, fuel });
    const text = got.answer.toString();
    if (!read.has(text)) read.set(text, responsesOf(got.answer, unit.name));
    return { got, responses: read.get(text) };
  };
  const { fuel, got, responses } = await fuelToFinish(runFor(unfuelled), store, attempt);
  const failed = responses.find((r) => !r.startsWith(PASS));
  if (!passes(responses)) throw new Error(`the unit ${unit.name} does not pass with fuel ${fuel}: ${failed ?? "no tests"}`);
  return { fuel, got };
}

/**
 * The state a session of the opened root `root` (host/kappa.mjs openRoot) holds after the "pass" `units`, run in
 * order in that one session: its checkpoint, the κ of its root fragment (host/kappa.mjs openRoot `state`, split and
 * stored, host/state.mjs), and each unit's fuel (`leastFuel`). A session keeps what a unit leaves for the next
 * (App.Session: the realm its language's prelude leaves and the library bodies its runs decoded and lowered). The
 * first unit of each library is sent every body of it in its first round, so the checkpoint holds the whole library
 * lowered, once: each body is a fragment of its own, and a later unit reads the realm's cells and the bodies it looks
 * at, and lowers none. A realm is kept with the fuel
 * of the unit that made it and reused by a unit of that fuel or more, so each unit is run with the least fuel under
 * which it passes, and the state of that run is kept. A body sent never changes a run's outcome or fuel.
 */
export async function warmState(units, base, { root, libraryFor, store }) {
  let state = null;
  const fuels = new Map();
  const sent = new Set();
  for (const unit of units) {
    const library = libraryFor(unit.language);
    // The paths the unit's first round carries: the whole library, the first time the session meets it.
    const whole = library && !sent.has(library.label) ? library.paths() : null;
    if (library) sent.add(library.label);
    const run = async (u) => {
      const session = await root.open(state);
      const { request, preload } = requestOf(u, base, library);
      const answer = Buffer.from(await withLibrary(continuing(session.step), library, request, whole ?? preload));
      return { answer, state: session.state() };
    };
    const start = state;
    const runFor = ({ request, preload }) =>
      runOf({ guest: root.guests[CHECKPOINT], state: start, library: library?.label, preload: whole ?? preload, request });
    const { fuel, got } = await leastFuel(unit, base, { runFor, library, store }, run);
    state = got.state;
    fuels.set(unit.name, fuel);
  }
  return { state: state ?? (await root.open()).state(), fuels };
}

/**
 * Check `units` (checks.json entries of the languages `root` reads) on the opened root. `libraryFor(language)`
 * gives a language's opened library or null; `snapshot` is the root's LexLean snapshot, for the reference
 * evaluator; `fuels` the fuel `leastFuel` measured for a unit, by name. Returns one { unit, ok, detail } per unit.
 */
export async function checkUnits(units, base, { root, libraryFor, snapshot, fuels = new Map() }) {
  const results = [];
  for (const given of units) {
    const unit = fuels.has(given.name) ? { ...given, fuel: fuels.get(given.name) } : given;
    const library = libraryFor(unit.language);
    const run = (u) => answerOf(root, library, requestOf(u, base, library));
    const got = await run(unit);
    let detail = null;
    if (got.trapped) {
      detail = `the guest trapped (${got.trapped})`;
      try {
        const { request, preload } = requestOf(unit, base, library);
        const answer = await withLibrary((r) => referenceAnswer(snapshot, r), library, request, preload);
        detail += `; the reference evaluator answers "${firstLine(answer)}"`;
      } catch (error) {
        detail += `; the reference evaluator refuses it too (${error.message})`;
      }
    } else if (unit.expect === "pass") {
      const responses = responsesOf(got.answer, unit.name);
      const failed = responses.filter((r) => !r.startsWith(PASS));
      if (!responses.length) detail = `no test ran: ${firstLine(got.answer)}`;
      else if (failed.length) detail = `${failed.length} of ${responses.length} tests fail: ${failed[0]}`;
    } else if (unit.expect?.same) {
      const other = await run({ ...unit, ...unit.expect.same });
      if (other.trapped) detail = `the guest trapped on the unit it is compared with (${other.trapped})`;
      else if (!got.answer.equals(other.answer)) detail = `its answer differs from the one with ${Object.keys(unit.expect.same).join(", ")} replaced`;
    } else detail = `checks.json gives ${unit.name} no expectation`;
    results.push({ unit: unit.name, ok: detail === null, detail });
  }
  return results;
}
