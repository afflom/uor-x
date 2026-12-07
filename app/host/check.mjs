// The end-to-end check a root passes before the catalog names it: real units of its languages, run on
// the evaluator guest, with library bodies loaded from the κ store as the runs ask for them. Acceptance
// vectors only show that the guest links and answers. These show that it runs programs.
//
// examples/checks.json lists the units, in a plan's fields (host/convert.mjs), each with what it must show:
//   "expect": "pass"                every test of the unit passes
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
// same request, to compare with.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { container, definesOf } from "./unit.mjs";
import { withLibrary } from "./library.mjs";
import { vectorsOf } from "./model.mjs";
import { referenceAnswer } from "./reference.mjs";

export const CHECKS = new URL("./examples/checks.json", import.meta.url);
const VECTORS = "text/x-lexlean;facet=vectors";
const PASS = "pass ";
// An answer is reported by its first line: a refusal or a facet's header.
const firstLine = (answer) => Buffer.from(answer).toString().split("\n")[0];

/** The vectors request for a checks.json `unit` (its file paths relative to `base`), and the library paths it names. */
export function requestOf(unit, base, library) {
  const cases = unit.cases && JSON.parse(readFileSync(resolve(base, unit.cases), "utf8"));
  const testList = cases?.filter((c) => c.args.length === 0 && !library?.has(c.body)).map((c) => ({ name: c.body, body: c.body, expectsPanic: false }));
  const { defines, names } = definesOf(unit.member, unit.scope ?? "lexlean.toml", unit.modules ?? []);
  const bytes = container({
    ...unit,
    defines,
    manifests: (unit.manifests ?? []).map((path) => ({ path, bytes: readFileSync(resolve(base, path)) })),
    structureJson: unit.structureJson && resolve(base, unit.structureJson),
    testList,
  });
  return { request: new Uint8Array(Buffer.concat([Buffer.from(VECTORS + "\n"), bytes])), preload: names };
}

/** Run `request` through `dispatch` with `library`; give { answer } or { trapped, request } (the round that trapped). */
async function answerOf(dispatch, library, { request, preload }) {
  let last = request;
  try {
    return { answer: Buffer.from(await withLibrary((r) => dispatch((last = r)), library, request, preload)) };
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
      const responses = vectorsOf(got.answer, unit.name).map((v) => v.response);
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
