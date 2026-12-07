// The end-to-end check a root passes before the catalog names it: real units of its languages, run on
// the evaluator guest, with library bodies loaded from the κ store as the runs ask for them. Acceptance
// vectors only show that the guest links and answers. These show that it runs programs.
//
// examples/checks.json lists the units, in a plan's fields (host/convert.mjs), each with what it must show:
//   "expect": "pass"                every test of the unit passes
//   "expect": {"same": {...}}       its answer is byte-identical to the answer for the same unit with these
//                                   fields replaced (a unit of its own bodies against the whole linked program)
// "cases": FILE takes the tests from a fixture's cases file: each case of no arguments whose body is not a
// library body (a unit's tests name its own functions). examples/core-accept/behaviour.lex.tex is the
// rust `accept` unit's behaviour facet, a core program: write it again with convert.mjs --types
// text/x-lexlean;facet=behaviour when core's Syntax changes. A `modules` entry that is a folder means every
// module in it. When a guest traps, the reference evaluator (host/reference.mjs) answers the same request,
// to compare with.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { container } from "./unit.mjs";
import { withLibrary } from "./library.mjs";
import { literalAfter } from "./scan.mjs";
import { referenceAnswer } from "./reference.mjs";

export const CHECKS = new URL("./examples/checks.json", import.meta.url);
const VECTORS = "text/x-lexlean;facet=vectors";
const PASS = "pass ";
// An answer is reported by its first line: a refusal or a facet's header.
const firstLine = (answer) => Buffer.from(answer).toString().split("\n")[0];
/** Every vector response a vectors facet holds: the literal of each "response := (prim utf8_encode "...")". */
function responses(facet) {
  const KEY = "response := (prim utf8_encode ";
  const out = [];
  for (let at = facet.indexOf(KEY); at >= 0; at = facet.indexOf(KEY, at + KEY.length)) {
    const found = literalAfter(facet, KEY, at);
    if (found) out.push(JSON.parse(found.literal));
  }
  return out;
}

const modulesOf = (paths, base) => paths.flatMap((p) => {
  const at = resolve(base, p);
  return statSync(at).isDirectory() ? readdirSync(at).filter((f) => f.endsWith(".lex.tex")).sort().map((f) => join(at, f)) : [at];
});

/** The vectors request for a checks.json `unit`, its paths relative to `base`. */
export function requestOf(unit, base, library) {
  const cases = unit.cases && JSON.parse(readFileSync(resolve(base, unit.cases), "utf8"));
  const testList = cases?.filter((c) => c.args.length === 0 && !library?.body(c.body)).map((c) => ({ name: c.body, body: c.body, expectsPanic: false }));
  const bytes = container({
    ...unit,
    modules: modulesOf(unit.modules ?? [], base),
    manifests: (unit.manifests ?? []).map((p) => resolve(base, p)),
    manifestBase: base,
    structureJson: unit.structureJson && resolve(base, unit.structureJson),
    testList,
  });
  return new Uint8Array(Buffer.concat([Buffer.from(VECTORS + "\n"), bytes]));
}

/** Run `request` through `dispatch` with `library`; give { answer } or { trapped, request } (the round that trapped). */
async function answerOf(dispatch, library, request) {
  let last = request;
  try {
    return { answer: Buffer.from(await withLibrary((r) => dispatch((last = r)), library, request)) };
  } catch (error) {
    return { trapped: error.message, request: last };
  }
}

/**
 * Check `units` (checks.json entries of the languages `root` reads) on the opened root. `libraryFor(language)`
 * gives a language's opened library or null; `snapshot` is the root's LexLean snapshot, for the reference
 * evaluator. Returns one { unit, ok, detail } per unit.
 */
export async function checkUnits(units, base, { root, libraryFor, snapshot }) {
  const results = [];
  for (const unit of units) {
    const library = libraryFor(unit.language);
    const run = (u) => answerOf(root.dispatch, library, requestOf(u, base, library));
    const got = await run(unit);
    let detail = null;
    if (got.trapped) {
      detail = `the guest trapped (${got.trapped})`;
      try {
        const answer = referenceAnswer(snapshot, got.request);
        detail += `; the reference evaluator answers "${firstLine(answer)}"`;
      } catch (error) {
        detail += `; the reference evaluator refuses it too (${error.message})`;
      }
    } else if (unit.expect === "pass") {
      const answered = responses(got.answer.toString());
      const failed = answered.filter((r) => !r.startsWith(PASS));
      if (!answered.length) detail = `no test ran: ${firstLine(got.answer)}`;
      else if (failed.length) detail = `${failed.length} of ${answered.length} tests fail: ${failed[0]}`;
    } else if (unit.expect?.same) {
      const other = await run({ ...unit, ...unit.expect.same });
      if (other.trapped) detail = `the guest trapped on the unit it is compared with (${other.trapped})`;
      else if (!got.answer.equals(other.answer)) detail = `its answer differs from the one with ${Object.keys(unit.expect.same).join(", ")} replaced`;
    } else detail = `checks.json gives ${unit.name} no expectation`;
    results.push({ unit: unit.name, ok: detail === null, detail });
  }
  return results;
}
