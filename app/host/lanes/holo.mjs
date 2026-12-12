// A holo of compiled lane rules (docs/completeness.md P1) and a computation as an object (P5).
//
// A holo is one small κ object that names its parts by κ and inlines none of them:
//     { schema: "uor-x/lanes-holo/1", kernel, entries, data, targets }
// * `kernel`: the stored kernel's root (kernel-store.mjs storeKernel or putKernel), its functions and statics each
//   their own κ object;
// * `entries`: a κ object { schema: "uor-x/lanes-entries/1", requestChannels, entries: [{ name, should_panic, rule,
//   arguments }] }: how many channels a request adds, and per entry the κ of the rule that starts the kernel there
//   (stored as plans' rules are, plan.mjs storeRule: its kernel a reference to the holo's `kernel`, so the rule holds
//   no function) and the channels it starts from ([{ kappa, cells }], plan.mjs storeChannels; for a compiled
//   package, one cell holding the entry's index, which the kernel's entry block switches on);
// * `data`: the channel manifest (host/blocks/content.mjs putChannels) of the data the holo carries, or null;
// * `targets`: a κ object { schema: "uor-x/lanes-targets/1", backends, guest }: the backends and widths the holo was
//   checked on (width.mjs backendWidths) and the guest profile it was compiled for.
// `openHolo` checks the holo and the small objects it names against their κ, and reads nothing else (no function, no
// static, no entry rule, no data column) until it is asked for.
//
// A computation is one closed κ object: a holo's entry and a request linked together (straight-wasm's `linkRequest`):
//     { schema: "uor-x/lanes-computation/1", holo, entry, request }
// where `request` is the κ of { schema: "uor-x/lanes-request/1", channels, effects }: the channels the entry's rule
// reads after the entry's own ([{ kappa, cells }]) and, for a package that reaches its host's imports, the κ of what
// the host answers them from (imports.mjs openImports: args, env, stdin, clock, utc_offset, seed), or null.
// `openComputation` computes its answer as the host's drive (lanes/INTERFACE.md, "Hosts and effects"), every step a
// plan (plan.mjs): run on a backend at its full width, held to the width-1 reference, each answer kept by κ. The
// settled channels and what each lane wrote are stored as blocks, and the answer is bound under the computation's κ,
// so opening it again reads the kept answer and runs nothing.
import { canonicalJson, kappa } from "prism-code";
import { getChannels } from "../blocks/content.mjs";
import { openImports } from "./imports.mjs";
import { answerPlan, openRule, openStored, putPlan, readChannels, storeChannels, storeRule } from "./plan.mjs";
import { ctor, items, list, nat, record } from "./value.mjs";
import { backendWidths } from "./width.mjs";

export const HOLO_SCHEMA = "uor-x/lanes-holo/1";
export const ENTRIES_SCHEMA = "uor-x/lanes-entries/1";
export const TARGETS_SCHEMA = "uor-x/lanes-targets/1";
export const COMPUTATION_SCHEMA = "uor-x/lanes-computation/1";
export const REQUEST_SCHEMA = "uor-x/lanes-request/1";
export const EFFECTS_SCHEMA = "uor-x/lanes-effects/1";
export const OUTCOME_SCHEMA = "uor-x/lanes-outcome/1";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const putJson = (store, value) => store.put(encoder.encode(canonicalJson(value)));

/** The canonical JSON object `store` holds as `label`, checked against its κ and its schema. */
function readJson(store, label, schema) {
  const bytes = store.get(label);
  if (!bytes) throw new Error(`the κ store holds no ${schema} ${label}`);
  if (kappa(bytes) !== label) throw new Error(`the κ store's ${schema} ${label} hashes to ${kappa(bytes)}`);
  const value = JSON.parse(decoder.decode(bytes));
  if (value.schema !== schema) throw new Error(`${label} is a ${value.schema}, not a ${schema}`);
  return value;
}

/** That `store` holds `label` as bytes whose κ it is, without decoding them. */
function checkHeld(store, label, what) {
  const bytes = store.get(label);
  if (!bytes) throw new Error(`the κ store holds no ${what} ${label}`);
  if (kappa(bytes) !== label) throw new Error(`the κ store's ${what} ${label} hashes to ${kappa(bytes)}`);
}

// Constructors the drive reads and builds, as the lanes snapshot names them (reference.mjs `drive`, whose steps these
// are, each run as a plan).
const RULE = (name, ...a) => ctor(`Rule::Rule.${name}`, ...a);
const LANE = "Rule::Cell.lane";
const WAITING = "Rule::Status.waiting";
const okCell = (value) => ctor("Rule::Cell.outcome", ctor("Rule::Outcome.ok", value));
const wordCell = (n) => okCell(ctor("Rule::Value.word", nat(n)));
// The reply a lane that is not waiting is given: resume leaves it as it is whatever its reply (Run::pad).
const IGNORED = wordCell(0);
// The channels a drive step reads: the lanes, and for `resume` the replies after them.
const LANES = 0;
const REPLIES = 1;

/**
 * Store a holo. `kernel` is a stored kernel's root κ; `entries` (by default the kernel's own, each started from a
 * channel holding its index) is [{ name, should_panic, arguments }] with `arguments` a model-eval List (List Cell),
 * every entry started by `Rule.start kernel [0 .. n)`, its lanes' registers read from its own `arguments` (as many
 * channels for every entry) and then the `requestChannels` channels each request adds; `data` a channel manifest's κ
 * or null; `backends` the opened backends (width.mjs) the holo was checked on; `guest` the profile it was compiled for
 * ({ target, ... }, e.g. the target tuple and its features). Gives the holo's κ.
 */
export function storeHolo(store, { kernel, entries = null, requestChannels = 0, data = null, backends, guest }) {
  if (!guest?.target) throw new Error("a holo names the guest profile it was compiled for: { target, ... }");
  if (!Array.isArray(backends)) throw new Error("a holo names the backends it was checked on");
  if (data !== null) checkHeld(store, data, "data channel manifest");
  const opened = openStored(store, kernel);
  const given = entries ?? opened.entries.map(({ name, index, should_panic }) => ({ name, should_panic, arguments: list([list([wordCell(index)])]) }));
  const names = new Set(given.map((e) => e.name));
  if (names.size !== given.length) throw new Error("a holo's entries are named once each");
  const table = given.map((e) => ({ name: e.name, should_panic: e.should_panic ?? null, arguments: storeChannels(store, e.arguments) }));
  const own = new Set(table.map((e) => e.arguments.length));
  if (own.size > 1) throw new Error(`a holo's entries start from as many channels each, not ${[...own].join(" and ")}`);
  const sources = (table[0]?.arguments.length ?? 0) + requestChannels;
  // Every entry starts the same kernel from the same channels, so their rule is one object, naming the kernel by κ.
  const { rule } = storeRule(store, RULE("start", opened, list(Array.from({ length: sources }, (_, i) => nat(i)))));
  for (const e of table) e.rule = rule;
  return putJson(store, {
    schema: HOLO_SCHEMA,
    kernel,
    entries: putJson(store, { schema: ENTRIES_SCHEMA, requestChannels, entries: table }),
    data,
    targets: putJson(store, { schema: TARGETS_SCHEMA, backends: backendWidths(backends), guest }),
  });
}

/**
 * Open the holo `label`: the holo, its entries table, its targets, its kernel's root and its data's manifest are
 * checked against their κ; nothing else is read until asked. Gives { label, holo, kernel (kernel-store.mjs
 * openKernel), entries ([{ name, should_panic, rule, arguments }], κ only), requestChannels, entry(name), targets,
 * rule(name) (the entry's rule, read and checked, over the opened kernel), arguments(name) (its channels, read and
 * checked), data() (the data's columns) }.
 */
export function openHolo(store, label) {
  const holo = readJson(store, label, HOLO_SCHEMA);
  const { entries, requestChannels } = readJson(store, holo.entries, ENTRIES_SCHEMA);
  const targets = readJson(store, holo.targets, TARGETS_SCHEMA);
  const kernel = openStored(store, holo.kernel);
  if (holo.data !== null) checkHeld(store, holo.data, "data channel manifest");
  const entry = (name) => {
    const found = entries.find((e) => e.name === name);
    if (!found) throw new Error(`the holo ${label} has no entry ${name}`);
    return found;
  };
  return {
    label,
    holo,
    kernel,
    entries,
    requestChannels,
    entry,
    targets,
    rule: (name) => openRule(store, entry(name).rule, [holo.kernel]).rule,
    arguments: (name) => readChannels(store, entry(name).arguments),
    data: () => (holo.data === null ? null : getChannels(store, holo.data)),
  };
}

/** What a host answers a package's imports from (imports.mjs), as JSON: strings and decimal digits, no bytes. */
function effectsOf(given) {
  const text = new TextEncoder();
  return {
    args: given.args ?? [],
    env: given.env ?? [],
    stdin: text.encode(given.stdin ?? ""),
    clock: Object.fromEntries(Object.entries(given.clock ?? {}).map(([k, v]) => [k, BigInt(v)])),
    seed: text.encode(given.seed ?? ""),
    utcOffset: given.utc_offset ?? 0,
  };
}

/**
 * Link a holo's entry and a request into one computation; give its κ. `channels` (a model-eval List (List Cell),
 * empty by default) follow the entry's own; `effects` ({ args, env, stdin, clock, utc_offset, seed }, as
 * rust/intake/tests/lanes.mjs takes them) or null. The holo and the entry are checked to exist.
 */
export function storeComputation(store, holo, entry, { channels = list([]), effects = null } = {}) {
  const opened = openHolo(store, holo);
  opened.entry(entry);
  const named = storeChannels(store, channels);
  if (named.length !== opened.requestChannels) throw new Error(`the holo's entries read ${opened.requestChannels} request channels, not ${named.length}`);
  const request = putJson(store, {
    schema: REQUEST_SCHEMA,
    channels: named,
    effects: effects === null ? null : putJson(store, { schema: EFFECTS_SCHEMA, ...effects }),
  });
  return putJson(store, { schema: COMPUTATION_SCHEMA, holo, entry, request });
}

const answerKey = (label) => kappa(encoder.encode(canonicalJson({ of: OUTCOME_SCHEMA, computation: label })));

const show = (v) => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() : x)));

/**
 * Open the computation `label`: give its answer, computing it the first time. `backends`, `reference` and `proved` are
 * answerPlan's; `slice` is the host's sweeps per round (Rule.foldN's count), which changes no bit of the answer (a
 * finished lane is untouched by further sweeps), so it is the host's to pick and enters no κ. Gives { answer, label,
 * verdict ("kept" or "computed"), plans (each step's plan κ and how it was answered) }. The answer is
 *     { schema: "uor-x/lanes-outcome/1", computation, channels, lanes: [{ stdout, stderr, ended }] }
 * with `channels` the settled outcomes ([{ kappa, cells }]) and each lane's output bytes stored by κ.
 */
export async function openComputation(store, label, { backends, reference = null, proved, slice } = {}) {
  const kept = store.bound?.(answerKey(label));
  if (kept) return { answer: readJson(store, kept, OUTCOME_SCHEMA), label: kept, verdict: "kept", plans: [] };
  if (typeof slice !== "bigint" && !Number.isInteger(slice)) throw new TypeError("a computation's drive needs its slice: the sweeps per round");
  const computation = readJson(store, label, COMPUTATION_SCHEMA);
  const request = readJson(store, computation.request, REQUEST_SCHEMA);
  const holo = openHolo(store, computation.holo);
  const entry = holo.entry(computation.entry);
  const effects = request.effects === null ? {} : readJson(store, request.effects, EFFECTS_SCHEMA);

  // The executor is given the opened stored kernel, which loads each function when a lane first reaches it; the
  // plans name it by its root.
  const kernel = holo.kernel;
  const steps = {
    start: { rule: entry.rule, kernels: [holo.holo.kernel] },
    fold: storeRule(store, RULE("foldN", nat(slice), kernel, nat(LANES))),
    resume: storeRule(store, RULE("resume", nat(LANES), nat(REPLIES))),
    settle: storeRule(store, RULE("settle", nat(LANES))),
  };
  // The host's answers to waiting lanes, opened when a lane first waits.
  let imports = null;
  let statics = null;
  const host = async () => {
    // The imports read only the kernel's statics (what an argument may point into).
    statics ??= record({ statics: list(await Promise.all(Array.from({ length: kernel.counts.statics }, (_, i) => kernel.static(i)))) });
    return (imports ??= openImports(kernel.host, statics, effectsOf(effects)));
  };

  const plans = [];
  const step = async (rule, named) => {
    const plan = putPlan(store, rule, named);
    const done = await answerPlan(store, plan, { backends, reference, proved });
    plans.push({ plan, backend: done.backend, checkedBy: done.checkedBy, verdict: done.verdict });
    return done.answer.channels;
  };
  const cellsOf = (named) => items(items(readChannels(store, named))[0]);

  let [lanes] = await step(steps.start, [...entry.arguments, ...request.channels]);
  let settled;
  for (;;) {
    [lanes] = await step(steps.fold, [lanes]);
    const cells = cellsOf([lanes]);
    const waiting = cells.map((cell) => cell.c === LANE && cell.a[0].fields.status.c === WAITING);
    if (waiting.some(Boolean)) {
      const answerer = await host();
      const replies = cells.map((cell, i) => {
        if (!waiting[i]) return IGNORED;
        const [operation, args] = cell.a[0].fields.status.a;
        const reply = answerer.answer(operation, items(args), cell.a[0], i);
        return reply?.outcome ? ctor("Rule::Cell.outcome", reply.outcome) : okCell(reply);
      });
      [lanes] = await step(steps.resume, [lanes, ...storeChannels(store, list([list(replies)]))]);
      continue;
    }
    settled = await step(steps.settle, [lanes]);
    if (cellsOf(settled).every((cell) => cell.c !== LANE)) break;
  }

  const outputs = cellsOf(settled).map((_, i) => {
    const { stdout, stderr, ended } = imports ? imports.report(i) : { stdout: new Uint8Array(), stderr: new Uint8Array(), ended: null };
    return { stdout: store.put(stdout), stderr: store.put(stderr), ended: ended && show(ended) };
  });
  const answer = { schema: OUTCOME_SCHEMA, computation: label, channels: settled, lanes: outputs };
  const answerLabel = putJson(store, answer);
  store.bind?.(answerKey(label), answerLabel);
  return { answer, label: answerLabel, verdict: "computed", plans };
}
