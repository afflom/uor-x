// Plans: a guest names a rule by κ, and the host runs it at its own width.
//
// A guest never runs a wide rule itself. It answers a plan, the κ of a rule and the κ of each operand column, and the
// host runs the plan on its widest backend and gives back the κ of each output column. This is prism-code's WebGPU
// bridge (src/webgpu.mjs, "a guest never calls the GPU; it answers a plan") made general: any backend, any width.
//
// An answer is a function of the rule and its operands only, never of the backend or the width, so it is kept in the
// κ store under the plan's κ and a second host that opens the same plan reads it there. A backend is an implementation
// of the rule held to its meaning the way a jet is held to its definition: until a lowering family is proved, every
// run is compared byte for byte with a reference (`reference`), and a difference refuses the answer. The reference is
// the rule language's model run at width 1 on Verdant; until that is wired, another backend (a second, independent
// lowering) stands in, and the answer says which one checked it.
//
// The round protocol (`withPlans`) is the one library loads already use: the guest's answer carries the plans it needs,
// the host answers them and asks again with the answers appended, so a stock Verdant guest needs no new import.
import { canonicalJson, kappa } from "prism-code";
import { columnValues, elementBytes, ruleFromBytes, ruleKappa, ruleBytes, checkRule } from "./rule.mjs";

export const PLAN_SCHEMA = "uor-x/lanes-plan/1";
export const ANSWER_SCHEMA = "uor-x/lanes-answer/1";
export const VERDICTS = Object.freeze(["agree", "differ", "not-run"]);

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const json = (value) => encoder.encode(canonicalJson(value));
const parse = (bytes) => JSON.parse(decoder.decode(bytes));

const read = (store, label, what) => {
  const bytes = store.get(label);
  if (!bytes || kappa(bytes) !== label) throw new Error(`the κ store lacks ${what} ${label}`);
  return bytes;
};

/** Store a rule and its operand columns (Map column -> canonical bytes); give the plan's bytes and κ. */
export function storePlan(store, rule, operands) {
  const plan = { schema: PLAN_SCHEMA, rule: store.put(ruleBytes(rule)), operands: Object.fromEntries([...operands].map(([column, bytes]) => [column, store.put(bytes)])) };
  const bytes = json(plan);
  return { bytes, label: store.put(bytes) };
}

/** Read the plan `label` back: its rule (checked) and its operands, each read from the store and checked against κ. */
export function openPlan(store, label) {
  const plan = parse(read(store, label, "the plan"));
  if (plan.schema !== PLAN_SCHEMA) throw new Error(`${label} is not a ${PLAN_SCHEMA}`);
  const rule = ruleFromBytes(read(store, plan.rule, "the rule"));
  if (ruleKappa(rule) !== plan.rule) throw new Error(`the rule ${plan.rule} does not read back as itself`);
  const types = checkRule(rule);
  const operands = new Map();
  for (const { column } of rule.inputs) {
    if (!(column in plan.operands)) throw new Error(`the plan gives no operand for ${column}`);
    const bytes = read(store, plan.operands[column], `the operand ${column}`);
    if (bytes.length % elementBytes(types.get(column)) !== 0) throw new Error(`the operand ${column} is not whole elements`);
    operands.set(column, bytes);
  }
  return { label, plan, rule, types, operands };
}

/** Compare two runs' outputs: the verdict and the first differing column, if any. */
export function compareOutputs(rule, ours, theirs) {
  if (!theirs) return { verdict: "not-run" };
  for (const column of rule.outputs) {
    const a = ours.get(column);
    const b = theirs.get(column);
    if (!a || !b || a.length !== b.length || a.some((byte, i) => byte !== b[i])) return { verdict: "differ", column };
  }
  return { verdict: "agree" };
}

/**
 * Answer the plan `label`: run it on the first backend of `backends` that takes it, at that backend's own width, and
 * check the result against `reference` ({ name, run(rule, operands) }) unless the rule's lowering is in `proved`.
 * Gives { answer: { schema, plan, outputs: {column: κ} }, label, backend, checkedBy, verdict }, and keeps the answer
 * under the plan's κ, so the same plan is never run twice in one store. A differing run throws: nothing is kept.
 */
export async function answerPlan(store, label, { backends, reference = null, proved = () => false } = {}) {
  const key = kappa(json({ of: ANSWER_SCHEMA, plan: label }));
  const kept = store.bound?.(key);
  if (kept) {
    const answer = parse(read(store, kept, "the answer"));
    return { answer, label: kept, backend: null, checkedBy: null, verdict: "kept" };
  }
  const { rule, operands } = openPlan(store, label);
  const refusals = [];
  for (const backend of backends) {
    let outputs;
    try {
      outputs = await backend.run(rule, operands);
    } catch (error) {
      refusals.push(`${backend.name}: ${error.message}`);
      continue;
    }
    const guard = proved(rule) ? null : reference && reference.name !== backend.name ? reference : null;
    const { verdict, column } = guard ? compareOutputs(rule, outputs, await guard.run(rule, operands)) : { verdict: "not-run" };
    if (verdict === "differ") throw new Error(`${backend.name} and ${guard.name} differ on ${column} for plan ${label}; nothing is kept`);
    const answer = { schema: ANSWER_SCHEMA, plan: label, outputs: Object.fromEntries(rule.outputs.map((column) => [column, store.put(outputs.get(column))])) };
    const answerLabel = store.put(json(answer));
    store.bind?.(key, answerLabel);
    return { answer, label: answerLabel, backend: backend.name, checkedBy: guard?.name ?? null, verdict };
  }
  throw new Error(`no backend ran plan ${label}: ${refusals.join("; ")}`);
}

/** The values of an answer's output column, read from the store (for tools and tests). */
export function answerValues(store, answer, rule, column) {
  const types = checkRule(rule);
  return columnValues(types.get(column), read(store, answer.outputs[column], `the output ${column}`));
}

/**
 * Drive a guest that asks for plans. `ask(request, answers)` runs the guest on `request` with the answers so far
 * (canonical answer records, in the order they came) and gives { plans: [plan κ], result }; while it names plans this
 * host has not answered, they are answered here (`answerPlan`) and the guest is asked again. Gives the guest's last
 * result and the rounds it took. A round that names no plan left unanswered is the last, so a guest cannot loop on
 * plans it was already answered.
 */
export async function withPlans(store, ask, request, options) {
  const answers = new Map();
  for (let rounds = 1; ; rounds += 1) {
    const { plans, result } = await ask(request, [...answers.values()]);
    const fresh = plans.filter((plan) => !answers.has(plan));
    if (fresh.length === 0) return { result, rounds, answers: [...answers.values()] };
    for (const plan of fresh) answers.set(plan, (await answerPlan(store, plan, options)).answer);
  }
}
