// The width-1 reference runner of the lane rule language: `Run::run 0 rule channels`, the model's own meaning of a
// rule, which every SIMD backend is checked against.
//
// The model is lanes' reference application (lanes/reference: Reference.Holo, a scope of the lanes member that reads
// UorXLanes with facets' text application). Its dispatch takes a packed Reference.Request::Request (a rule and its
// channels) and answers a packed Reference.Request::Answer (the channels the rule gives), or no bytes for a request it
// cannot read. Its decoders and encoders, and the layout this file packs and unpacks by (reference.json), are generated
// from LexLean's snapshot by tools/gen_codecs.py (tools/codecs.sh lanes).
//
// It answers on prism-code's reference evaluator (model-eval.mjs, always available) and, unless told not to, on Verdant:
// the scope's model stored as κ objects with its κ-root (host/kappa.mjs storeModel) and run by uor-x's evaluator guest
// (host/verdant.mjs openKappa). Both must answer the same bytes; a difference is an error, never a choice.
//
// Values are as host/lanes/value.mjs fixes them: prism-code model-eval values, constructors named as the lanes
// snapshot names them (`Rule::Cell.outcome`, `Rule::Value.word`, ...).
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { kappa } from "prism-code";
import { storeModel } from "../kappa.mjs";
import { WORKSPACE } from "../model.mjs";
import { folderStore, openKappa } from "../verdant.mjs";
import { referenceProgram } from "./reference-eval.mjs";
import { lanesSnapshot } from "./types.mjs";
import { ctor, items, list, nat } from "./value.mjs";
import { canonicalText } from "./walk.mjs";

// The name its κ-root records.
const ROOT_NAME = "uor-x-lanes-reference";
// The store a Verdant run keeps its objects and answers in, unless given another: the workspace's (gitignored), as
// tools/equations.sh uses.
const STORE = join(WORKSPACE, "store");

// The packed layout of the rule language's types and the request's (tools/gen_codecs.py layout).
const LAYOUT_SCHEMA = "uor-x/packed-layout/1";
const layout = JSON.parse(readFileSync(new URL("./reference.json", import.meta.url), "utf8"));
if (layout.schema !== LAYOUT_SCHEMA) throw new Error(`reference.json is not a ${LAYOUT_SCHEMA}`);
// The types a request and an answer are, as the layout names them.
const REQUEST = { kind: "named", member: { module: "Reference.Request", name: "Request" }, arguments: [] };
const ANSWER = { kind: "named", member: { module: "Reference.Request", name: "Answer" }, arguments: [] };

// A byte's values; LEB128 keeps a byte's high bit to say that another byte follows, so a byte holds a digit of half as
// many values (Reference.Packed digitBase, as host/packed.mjs derives it).
const BYTE_VALUES = BigInt(new Uint8Array([-1])[0]) + 1n;
const DIGIT_BASE = BYTE_VALUES >> 1n;
// The builtin choice types, as model-eval names their constructors.
const OPTION = "Option";

const typeName = (t) => `${t.member.module}::${t.member.name}`;
const declaredOf = (t) => {
  const declared = layout.types[typeName(t)];
  if (!declared) throw new Error(`the packed layout has no type ${typeName(t)}`);
  return declared;
};
// A value as an error shows it (written with its own stack, so a deep value shows too).
const describe = (v) => (typeof v === "bigint" ? `${v}n` : canonicalText(v, (x) => (typeof x === "bigint" ? `${x}n` : x)));

// Each sum type's constructors, read from the layout once: in position order, each { name, at, fields } (`name` as a
// value names it, `Rule::Term.goto`; `fields` its fields' types), and `named`, each by its name.
const constructorTables = new Map();
function constructorsOf(t) {
  const type = typeName(t);
  if (!constructorTables.has(type)) {
    const ordered = declaredOf(t).constructors.map(([c, fields], at) => ({ name: `${type}.${c}`, at, fields }));
    constructorTables.set(type, { ordered, named: new Map(ordered.map((c) => [c.name, c])) });
  }
  return constructorTables.get(type);
}
const OPTIONS = layout.option.map((c) => `${OPTION}.${c}`);

// The kernel is the part of a request that every round of a drive repeats whole, so its packed bytes are kept by its
// value's identity (a value is never changed) and copied, not packed again.
const KERNEL = { kind: "named", member: { module: "Rule", name: "Kernel" }, arguments: [] };
const KERNEL_NAME = typeName(KERNEL);
const packedKernels = new WeakMap();
function packedKernel(kernel) {
  if (!packedKernels.has(kernel)) packedKernels.set(kernel, packValue(kernel, KERNEL, { keep: false }));
  return packedKernels.get(kernel);
}

/**
 * The packed bytes of the model-eval value `value` of the layout's type `type`. A value nests as deep as the rule or
 * channel it is, so the walk keeps its own stack: each value is written when it is taken off it, its parts put back
 * on it last first. A kernel inside `value` is packed once and its bytes kept (unless `keep` is false).
 */
export function packValue(value, type, { keep = true } = {}) {
  // The bytes written so far: pieces (a kept kernel's bytes, and the bytes between), then the bytes after the last.
  const pieces = [];
  let out = [];
  const piece = (bytes) => {
    pieces.push(Uint8Array.from(out), bytes);
    out = [];
  };
  const nat = (n) => {
    if (typeof n !== "bigint" || n < 0n) throw new TypeError(`not a natural number: ${describe(n)}`);
    for (; n >= DIGIT_BASE; n /= DIGIT_BASE) out.push(Number((n % DIGIT_BASE) + DIGIT_BASE));
    out.push(Number(n));
  };
  const bytes = (b) => {
    nat(BigInt(b.length));
    for (const x of b) out.push(x);
  };
  const position = (names, name, v) => {
    const at = names.indexOf(name);
    if (at < 0) throw new TypeError(`${describe(v)} is not one of ${names.join(", ")}`);
    nat(BigInt(at));
  };
  // Write `v` of type `t`; gives its parts still to write, each [value, type], in order.
  const write = (v, t) => {
    switch (t.kind) {
      case "nat":
        nat(v);
        return [];
      case "bool":
        if (typeof v !== "boolean") throw new TypeError(`not a truth value: ${describe(v)}`);
        position(layout.bool, String(v), v);
        return [];
      case "string":
        if (typeof v !== "string") throw new TypeError(`not a string: ${describe(v)}`);
        bytes(new TextEncoder().encode(v));
        return [];
      case "bytes":
        if (!(v instanceof Uint8Array)) throw new TypeError(`not bytes: ${describe(v)}`);
        bytes(v);
        return [];
      case "list": {
        const all = items(v);
        nat(BigInt(all.length));
        return all.map((item) => [item, t.element]);
      }
      case "option":
        position(OPTIONS, v?.c, v);
        return v.a.map((a) => [a, t.value]);
      case "named": {
        if (keep && typeName(t) === KERNEL_NAME && v !== null && typeof v === "object") {
          piece(packedKernel(v));
          return [];
        }
        const declared = declaredOf(t);
        if (declared.fields) {
          if (!v?.fields) throw new TypeError(`not a ${typeName(t)} record: ${describe(v)}`);
          return declared.fields.map(([field, fieldType]) => {
            if (!(field in v.fields)) throw new TypeError(`a ${typeName(t)} record without ${field}`);
            return [v.fields[field], fieldType];
          });
        }
        const { named } = constructorsOf(t);
        const given = named.get(v?.c);
        if (!given) throw new TypeError(`${describe(v)} is not one of ${[...named.keys()].join(", ")}`);
        nat(BigInt(given.at));
        if (given.fields.length !== v.a.length) throw new TypeError(`${v.c} takes ${given.fields.length} fields, given ${v.a.length}`);
        return given.fields.map((f, i) => [v.a[i], f]);
      }
    }
    throw new TypeError(`no packing of the type ${JSON.stringify(t)}`);
  };
  const stack = [[value, type]];
  while (stack.length) {
    const parts = write(...stack.pop());
    for (let i = parts.length - 1; i >= 0; i--) stack.push(parts[i]);
  }
  pieces.push(Uint8Array.from(out));
  const packed = new Uint8Array(pieces.reduce((total, p) => total + p.length, 0));
  pieces.reduce((at, p) => {
    packed.set(p, at);
    return at + p.length;
  }, 0);
  return packed;
}

/**
 * The model-eval value of the layout's type `type` packed in all of `bytes`. The bytes are read in order on a stack of
 * the values still being read, so a value may nest to any depth.
 */
export function unpackValue(bytes, type) {
  let at = 0;
  const nat = () => {
    let value = 0n;
    for (let scale = 1n; ; scale *= DIGIT_BASE) {
      if (at >= bytes.length) throw new RangeError("the packed bytes end inside a number");
      const digit = BigInt(bytes[at++]);
      if (digit < DIGIT_BASE) return value + digit * scale;
      value += (digit - DIGIT_BASE) * scale;
    }
  };
  const raw = () => {
    const count = Number(nat());
    if (at + count > bytes.length) throw new RangeError("the packed bytes end inside a byte string");
    const part = bytes.slice(at, at + count);
    at += count;
    return part;
  };
  const choose = (choices) => {
    const index = nat();
    if (index >= BigInt(choices.length)) throw new RangeError(`constructor position ${index} of ${choices.length}`);
    return choices[Number(index)];
  };
  // Begin reading a value of type `t`: gives `{ value }`, or `{ count, part, make }`: `count` parts (a BigInt), the
  // type of part i, and the value made from the parts once they are read.
  const begin = (t) => {
    switch (t.kind) {
      case "nat": return { value: nat() };
      case "bool": return { value: choose(layout.bool) === "true" };
      case "string": return { value: new TextDecoder("utf-8", { fatal: true }).decode(raw()) };
      case "bytes": return { value: raw() };
      case "list": return { count: nat(), part: () => t.element, make: list };
      case "option": {
        const c = choose(layout.option);
        const some = c !== layout.option[0];
        return { count: some ? 1n : 0n, part: () => t.value, make: (a) => ctor(`${OPTION}.${c}`, ...a) };
      }
      case "named": {
        const declared = declaredOf(t);
        if (declared.fields) {
          const { fields } = declared;
          return { count: BigInt(fields.length), part: (i) => fields[i][1], make: (a) => ({ fields: Object.fromEntries(fields.map(([field], i) => [field, a[i]])) }) };
        }
        const { name, fields } = choose(constructorsOf(t).ordered);
        return { count: BigInt(fields.length), part: (i) => fields[i], make: (a) => ctor(name, ...a) };
      }
    }
    throw new TypeError(`no unpacking of the type ${JSON.stringify(t)}`);
  };
  // The values being read, innermost last; the outermost reads the one value of `type`.
  const reading = [{ count: 1n, part: () => type, make: ([v]) => v, parts: [] }];
  for (;;) {
    const top = reading[reading.length - 1];
    if (BigInt(top.parts.length) < top.count) {
      const started = begin(top.part(top.parts.length));
      if ("value" in started) top.parts.push(started.value);
      else reading.push({ ...started, parts: [] });
      continue;
    }
    reading.pop();
    const value = top.make(top.parts);
    if (reading.length > 0) {
      reading[reading.length - 1].parts.push(value);
      continue;
    }
    if (at !== bytes.length) throw new RangeError(`${bytes.length - at} bytes follow the packed value`);
    return value;
  }
}

/** The packed request to run `rule` on `channels` (model-eval values: a Rule::Rule, a list of lists of Rule::Cell). */
export const packRequest = (rule, channels) => packValue({ fields: { rule, channels } }, REQUEST);

/** The channels a packed answer holds, as a model-eval value. No bytes is the model's refusal of a request it cannot read. */
export function unpackChannels(bytes) {
  if (bytes.length === 0) throw new Error("the reference refused the request: it is not a packed Reference.Request::Request");
  return unpackValue(bytes, ANSWER).fields.channels;
}

const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Open the reference runner: `{ name: "reference", run(rule, channels) }`, `run` giving (a promise of) the channels
 * `Run::run 0 rule channels` gives. It answers on model-eval and, with `verdant`, on the Verdant evaluator guest through
 * the scope's κ-root, kept in `store` (a folder), and refuses when the two answer different bytes.
 */
export async function openReference({ verdant = true, store = STORE } = {}) {
  // The reference application's scope of the lanes member, which the rule language's types are read from too.
  const model = lanesSnapshot();
  // A comparison runs to the end: the evaluator's default step limit is a number of its own (host/reference.mjs).
  const evaluator = referenceProgram(model, { stepLimit: Infinity });
  let guest = null;
  if (verdant) {
    const kept = folderStore(store);
    guest = await openKappa(storeModel(model, kept, { name: ROOT_NAME }).root, kept);
  }
  return {
    name: "reference",
    async run(rule, channels) {
      const request = packRequest(rule, channels);
      const answer = evaluator.dispatch(request);
      if (guest) {
        const onGuest = await guest.dispatch(request);
        if (!sameBytes(answer, onGuest)) {
          throw new Error(`the Verdant guest and model-eval answer request ${kappa(request)} differently: ${kappa(onGuest)} and ${kappa(answer)}`);
        }
      }
      return unpackChannels(answer);
    },
  };
}

// Constructors the drive reads and builds, as the lanes snapshot names them.
const RULE = (name, ...a) => ctor(`Rule::Rule.${name}`, ...a);
const LANE = "Rule::Cell.lane";
const WAITING = "Rule::Status.waiting";
const okCell = (value) => ctor("Rule::Cell.outcome", ctor("Rule::Outcome.ok", value));
// The reply a lane that is not waiting is given: resume leaves such a lane as it is whatever its reply, so it is the
// pad Run itself fills an empty cell with (Run::pad).
const IGNORED = okCell(ctor("Rule::Value.word", 0n));

let shared = null;
/**
 * The host's drive (lanes/INTERFACE.md, "Hosts and effects"), run by the reference: start a lane per element of
 * `argChannels` (a list of channels, each lane's registers read from them in order), then repeatedly apply sweeps of
 * `kernel` (Rule::Rule.foldN), answer each waiting lane through Rule::Rule.resume, until Rule::Rule.settle leaves no
 * lane unfinished. Gives the settled channels (one channel of outcomes). `count` is the host's slice, the most sweeps
 * a round applies, and changes no bit of the result: the first round sweeps once and each round after twice as many
 * as the one before, up to `count`, so a lane that finishes in a few sweeps is not swept on to `count` (a sweep of a
 * finished lane changes nothing, but costs a sweep), and a long run reaches rounds of `count` in as many rounds as
 * `count` has bits. `reference` is an opened runner (openReference), by default one opened once for every drive.
 *
 * `answer(operation, args, lane, index)` is given the operation, its arguments (an array of Rule::Value), the waiting
 * lane's state (a Rule::State, whose memory an answer may read) and the lane's index, and gives a Rule::Value (the
 * effect's result) or `{ outcome }`, a Rule::Outcome the lane resumes with (`raised` unwinds, `faulted` ends it).
 */
export async function drive(kernel, argChannels, { count, answer, reference = null } = {}) {
  if (typeof count !== "bigint" && !Number.isInteger(count)) throw new TypeError("a drive needs its slice: count, the sweeps per round");
  reference ??= await (shared ??= openReference());
  const lanesOf = (channels) => items(channels)[0];
  const sources = items(argChannels).map((_, i) => nat(i));
  let lanes = lanesOf(await reference.run(RULE("start", kernel, list(sources)), argChannels));
  const SOURCE = nat(0);
  const REPLIES = nat(1);
  const slice = nat(count);
  let sweeps = slice < 1n ? slice : 1n;
  for (;; sweeps = sweeps + sweeps < slice ? sweeps + sweeps : slice) {
    lanes = lanesOf(await reference.run(RULE("foldN", sweeps, kernel, SOURCE), list([lanes])));
    const cells = items(lanes);
    const waiting = cells.map((cell) => cell.c === LANE && cell.a[0].fields.status.c === WAITING);
    if (waiting.some(Boolean)) {
      const replies = cells.map((cell, i) => {
        if (!waiting[i]) return IGNORED;
        const [operation, args] = cell.a[0].fields.status.a;
        const reply = answer(operation, items(args), cell.a[0], i);
        return reply?.outcome ? ctor("Rule::Cell.outcome", reply.outcome) : okCell(reply);
      });
      lanes = lanesOf(await reference.run(RULE("resume", SOURCE, REPLIES), list([lanes, list(replies)])));
      continue;
    }
    const settled = await reference.run(RULE("settle", SOURCE), list([lanes]));
    if (items(lanesOf(settled)).every((cell) => cell.c !== LANE)) return settled;
  }
}
