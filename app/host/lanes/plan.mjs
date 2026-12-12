// Plans: a guest names a rule by κ, and the host runs it at its own width (docs/completeness.md W3).
//
// A guest never runs a wide rule itself. It answers a plan: the κ of a rule (a value of UorXLanes Rule::Rule) and the
// κ of each channel it runs on (a list of Rule::Cell). The host runs the plan with the executor (lanes/execute.mjs) on
// its widest backend and gives back the κ of each output channel. This is prism-code's WebGPU bridge (src/webgpu.mjs,
// "a guest never calls the GPU; it answers a plan") made general: any backend, any width.
//
// Rules and channels are stored in the one content form (host/blocks/shred.mjs: a value as columns, its κ the channel
// manifest's), so a plan's operands are channels a host lays into its arenas without decoding, and nothing about a
// width enters any κ. An answer is a function of the rule and its channels only, never of the backend or the width,
// so it is kept under the plan's κ and a second host that opens the same plan reads it there.
//
// A backend is an implementation of the rule held to its meaning the way a jet is held to its definition: until a
// lowering family is proved, every run is compared with `reference` (the rule language's own model at width 1,
// lanes/reference.mjs, on Verdant), and a difference refuses the answer.
//
// The round protocol (`withPlans`) is the one library loads already use: the guest's answer carries the plans it
// needs, the host answers them and asks again with the answers appended, so a stock Verdant guest needs no new import.
import { canonicalJson, kappa } from "prism-code";
import { getChannels, putChannels } from "../blocks/content.mjs";
import { shred, unshred } from "../blocks/shred.mjs";
import { execute } from "./execute.mjs";
import { laneTypes } from "./types.mjs";
import { items, list } from "./value.mjs";

export const PLAN_SCHEMA = "uor-x/lanes-plan/2";
export const ANSWER_SCHEMA = "uor-x/lanes-answer/2";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const json = (value) => encoder.encode(canonicalJson(value));

const read = (store, label, what) => {
  const bytes = store.get(label);
  if (!bytes || kappa(bytes) !== label) throw new Error(`the κ store lacks ${what} ${label}`);
  return bytes;
};

/** Store channels (a model-eval List (List Cell)); give [{ kappa, cells }], one per channel. */
export function storeChannels(store, channels) {
  return items(channels).map((cells) => {
    const values = items(cells);
    return { kappa: putChannels(store, shred(laneTypes().cell, values)), cells: values.length };
  });
}

/** The channels `named` ([{ kappa, cells }]) read back from the store as a model-eval List (List Cell). */
export function readChannels(store, named) {
  return list(named.map(({ kappa: label, cells }) => list(unshred(laneTypes().cell, getChannels(store, label), cells))));
}

/** Store a rule (a model-eval Rule::Rule) in the one content form; give its κ. */
export const storeRule = (store, rule) => putChannels(store, shred(laneTypes().rule, [rule]));

/** Store the plan of a rule already stored as `ruleKappa` on channels already stored as `named` ([{ kappa, cells }]). */
export const putPlan = (store, ruleKappa, named) => store.put(json({ schema: PLAN_SCHEMA, rule: ruleKappa, channels: named }));

/** Store a rule and its channels; give the plan's κ. */
export const storePlan = (store, rule, channels) => putPlan(store, storeRule(store, rule), storeChannels(store, channels));

/** Read the plan `label` back: its rule and its channels, every column checked against its κ. */
export function openPlan(store, label) {
  const plan = JSON.parse(decoder.decode(read(store, label, "the plan")));
  if (plan.schema !== PLAN_SCHEMA) throw new Error(`${label} is not a ${PLAN_SCHEMA}`);
  const [rule] = unshred(laneTypes().rule, getChannels(store, plan.rule), 1);
  return { plan, rule, channels: readChannels(store, plan.channels) };
}

/** Whether two answers' channels are the same content, channel by channel. */
const sameChannels = (a, b) => a.length === b.length && a.every((c, i) => c.kappa === b[i].kappa && c.cells === b[i].cells);

/**
 * Answer the plan `label`: execute it on the first backend of `backends` that lowers it, at that backend's own width,
 * and hold it to `reference` ({ name, run(rule, channels) }) unless `proved(rule)`. Gives { answer, label, backend,
 * checkedBy, verdict } and keeps the answer under the plan's κ, so one store never runs a plan twice. A difference
 * throws, and nothing is kept.
 */
export async function answerPlan(store, label, { backends, reference = null, proved = () => false } = {}) {
  const key = kappa(json({ of: ANSWER_SCHEMA, plan: label }));
  const kept = store.bound?.(key);
  if (kept) return { answer: JSON.parse(decoder.decode(read(store, kept, "the answer"))), label: kept, backend: null, checkedBy: null, verdict: "kept" };
  const { rule, channels } = openPlan(store, label);
  const refusals = [];
  for (const backend of backends) {
    let outputs;
    try {
      outputs = storeChannels(store, await execute(backend, rule, channels));
    } catch (error) {
      refusals.push(`${backend.name}: ${error.message}`);
      continue;
    }
    const guard = proved(rule) ? null : reference;
    let verdict = "not-run";
    if (guard) {
      verdict = sameChannels(outputs, storeChannels(store, await guard.run(rule, channels))) ? "agree" : "differ";
      if (verdict === "differ") throw new Error(`${backend.name} and ${guard.name} differ on plan ${label}; nothing is kept`);
    }
    const answer = { schema: ANSWER_SCHEMA, plan: label, channels: outputs };
    const answerLabel = store.put(json(answer));
    store.bind?.(key, answerLabel);
    return { answer, label: answerLabel, backend: backend.name, checkedBy: guard?.name ?? null, verdict };
  }
  throw new Error(`no backend ran plan ${label}: ${refusals.join("; ")}`);
}

/**
 * Drive a guest that asks for plans. `ask(request, answers)` runs the guest on `request` with the answers so far
 * (answer records, in the order they came) and gives { plans: [plan κ], result }; while it names plans this host has
 * not answered, they are answered here (`answerPlan`) and the guest is asked again. Gives the guest's last result and
 * the rounds it took. A round that names no plan left unanswered is the last, so a guest cannot loop on plans it was
 * already answered.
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
