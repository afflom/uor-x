// Plans end to end: a rule and its channels stored by κ, answered on each backend this host has, held to the width-1
// reference, kept under the plan's κ, and asked for by a guest in rounds. Run from app/host with LEXLEAN set (the
// reference and the content form read the lanes snapshot):  node lanes/plan-test.mjs
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { folderStore } from "../verdant.mjs";
import { answerPlan, openPlan, readChannels, storePlan, withPlans } from "./plan.mjs";
import { openReference } from "./reference.mjs";
import { ctor, list, nat, record, valueKappa } from "./value.mjs";
import { closeBackends, openBackends } from "./width.mjs";

const R = (name, ...a) => ctor(`Rule::${name}`, ...a);
const word = (n) => R("Value.word", nat(n));
const ok = (n) => R("Cell.outcome", R("Outcome.ok", word(n)));
const u32 = R("Ty.integer", nat(32), false);
const reg = (i) => R("Operand.register", nat(i));

// One lane per element: r1 = r0 * r0 + lane, then the lanes settle and a tree sums them.
const kernel = record({
  functions: list([
    record({
      blocks: list([
        record({
          statements: list([
            R("Stmt.binary", nat(1), R("Op2.mul"), u32, reg(0), reg(0)),
            R("Stmt.binary", nat(1), R("Op2.add"), u32, reg(1), R("Operand.lane")),
          ]),
          terminator: R("Term.return", reg(1)),
        }),
      ]),
    }),
  ]),
  entry: nat(0),
  statics: list([]),
});
const squares = R("Rule.compose", R("Rule.start", kernel, list([nat(0)])), R("Rule.compose", R("Rule.foldN", nat(1), kernel, nat(0)), R("Rule.settle", nat(0))));
const rule = R("Rule.product", R("Rule.columns", list([nat(0)])), R("Rule.compose", squares, R("Rule.treeFold", R("Op2.add"), u32, nat(0))));
const elements = Array.from({ length: 37 }, (_, i) => ok(i * 3 + 1));
const channels = list([list(elements)]);

const store = folderStore(mkdtempSync(join(tmpdir(), "lanes-plan-")));
const reference = await openReference({ verdant: false });
const { backends, missing } = await openBackends((process.env.BACKENDS ?? "native,wasm-simd128,webgpu").split(","));
for (const { name, reason } of missing) console.log(`${name}: absent (${reason})`);
let failed = 0;
const check = (holds, what) => {
  console.log(`${holds ? "ok" : "FAIL"} ${what}`);
  if (!holds) failed += 1;
};
try {
  const label = storePlan(store, rule, channels);
  const back = openPlan(store, label);
  check(valueKappa(await back.value()) === valueKappa(rule), "the rule reads back from its κ");
  check(back.plan.kernels.length === 1 && back.rule.a[1].a[0].a[0].a[0] === back.rule.a[1].a[0].a[1].a[0].a[1] && typeof back.rule.a[1].a[0].a[0].a[0].function === "function", "the plan names its kernel by root, and the rule's kernels resolve to one opened kernel");
  const expected = await reference.run(rule, channels);
  for (const backend of backends) {
    const fresh = folderStore(mkdtempSync(join(tmpdir(), `lanes-plan-${backend.name}-`)));
    const again = storePlan(fresh, rule, channels);
    check(again === label, `${backend.name}: the plan's κ is the same in every store`);
    const first = await answerPlan(fresh, again, { backends: [backend], reference });
    check(first.verdict === "agree" && first.backend === backend.name, `${backend.name} answers the plan and agrees with the reference`);
    const read = readChannels(fresh, first.answer.channels);
    check(JSON.stringify(read, (k, v) => (typeof v === "bigint" ? `${v}` : v)) === JSON.stringify(expected, (k, v) => (typeof v === "bigint" ? `${v}` : v)), `${backend.name}: the answer's channels are the reference's`);
    const second = await answerPlan(fresh, again, { backends: [backend], reference });
    check(second.verdict === "kept" && second.label === first.label, `${backend.name}: a second ask reads the kept answer`);
  }
  // A guest that needs the plan: it asks until its answer is given, then reads it.
  const guest = async (request, answers) => (answers.length ? { plans: [label], result: answers[0].channels } : { plans: [label] });
  const { rounds, result } = await withPlans(store, guest, null, { backends, reference });
  check(rounds === 2 && result.length === 2, "a guest asking for the plan is answered in two rounds");
} finally {
  await closeBackends(backends);
}
console.log(failed ? `${failed} failed` : "every plan check holds");
process.exitCode = failed ? 1 : 0;
