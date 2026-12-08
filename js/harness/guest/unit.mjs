// A JavaScript program as a unit on the javascript κ-root, and the response
// its vectors answer carries: what the corpus runner (run.mjs, worker.mjs) and
// the module runner (modules.mjs) share.
//
// A program's unit is named in module form, letters and digits that begin
// with a capital (App.Generate moduleName keeps such a name as it is): UNIT
// and the program's name. So its vectors answer is the module
// <unit>.Vectors, and the answers of many programs can be read together. Its
// program is the script, its one test js/main (the program's main() under the
// observer).
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MODULE, scriptValue } from "../../frontend/emit-lex.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, "../../../app/host");
const load = (m) => import(pathToFileURL(path.join(host, m)).href);
const { container } = await load("unit.mjs");
const { VECTORS, fuelToFinish } = await load("check.mjs");
const { leanModuleOf } = await load("model.mjs");
const { build } = await load("term.mjs");
const { BYTE_BITS } = await load("octet.mjs");

const UNIT = "Corpus";
const TESTS = [{ name: "main", body: "js/main", expectsPanic: false }];
// The script's type, as the unit packs it (app/host/packed.mjs).
const SCRIPT = build.type(leanModuleOf("js", MODULE), "Script");

/** The unit name of the program `name` (to-lex.mjs scriptName). */
export const unitName = (name) => `${UNIT}${name[0].toUpperCase()}${name.slice(1)}`;

/** The request of the unit `unit` of the script value `script` (emit-lex.mjs scriptValue), run with `fuel`. */
function requestOf(unit, script, fuel) {
  const program = { module: MODULE, name: "program", body: script, type: SCRIPT };
  const bytes = container({ name: unit, language: "javascript", defines: [program], program: program.name, testList: TESTS, fuel });
  return Buffer.concat([Buffer.from(VECTORS + "\n"), bytes]);
}

/**
 * The answer of the unit `unit` of the syntax arena `arena` on `root` (app/host/verdant.mjs openKappa or openCatalog's
 * rootFor), loading bodies from `library` (the root's own by default) with `preload` in the first round, with the
 * least fuel with which it finishes (app/host/check.mjs fuelToFinish): measured on the guest from `guess` (a power
 * of two, or none) the first time the root's guest, checkpoint, library and program are seen (verdant.mjs runFor),
 * then read back from `store`. The unit has one test, so its answer holds one response and differs from another
 * answer just when the response does: the answers stand for the responses, and none is read while the fuel is
 * measured. Gives { fuel, answer, request }: `answer` the κ of the answer, kept in `store`; `request` the request with
 * that fuel.
 */
export async function answerUnit(root, store, { unit, arena, library = undefined, preload, guess, round = null }) {
  const script = scriptValue(arena);
  const options = { preload, ...(library === undefined ? {} : { library }) };
  const attempt = async (fuel) => {
    const answer = await root.answer(requestOf(unit, script, fuel), { ...options, round });
    return { got: answer, responses: [new TextDecoder().decode(answer)] };
  };
  const { fuel, got } = await fuelToFinish(root.runFor(requestOf(unit, script, 0), options), store, attempt, guess);
  return { fuel, answer: store.put(got), request: requestOf(unit, script, fuel) };
}

// The response a vector carries for a node outcome: "pass" and the core
// outcome Census::renderOutcome writes when the observer returned its text, a
// JS string (Js.Values: adt "string", its length, a Braun tree of its UTF-16
// units, index 0 at the root, odd indices left, even right); "fail" and
// `undefined <construct>` when the model refuses the program.
const UNIT_TYPE = "u" + Uint16Array.BYTES_PER_ELEMENT * BYTE_BITS;
const braun = (units) =>
  units.length === 0 ? "()"
    : `(tuple ${units[0]}${UNIT_TYPE} ${braun(units.filter((_, i) => i % 2 === 1))} ${braun(units.filter((_, i) => i > 0 && i % 2 === 0))})`;
/** The response of a run whose observer returned `text`. */
export const observedResponse = (text) => {
  const units = Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
  return `pass returned (adt string ${units.length} ${braun(units)})`;
};
/** The response of a run the model refuses at `construct`. */
export const refusedResponse = (construct) => `fail undefined ${construct}`;
