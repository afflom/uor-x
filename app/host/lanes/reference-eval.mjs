// The reference application's model as prism-code's model-eval runs it (reference.mjs), prepared once so that a drive's
// requests do not repeat work whose result cannot change. Nothing here changes what the model computes: model-eval
// still evaluates every term the model's meaning reaches; what is prepared is only where a value is known to be the
// same value already computed.
//
// * Every name a call or a constructor reaches is written with its module, as model-eval resolves it, so it is not
//   searched for through the imports on each evaluation.
// * A `bytes` literal is decoded from its hex once, not on every evaluation (model-eval decodes it each time).
// * A definition of no parameters is a constant: each place that calls it is evaluated once, then answers the value.
// * A definition whose one parameter is the kernel (Run::linked, Run::placed, Run::entryBlock) or a list of blocks
//   (Run::blockCount, which every sweep asks of the linked blocks) is evaluated once per value of it, and answers the
//   same result again for the same value (the same object: a value is never changed).
// * The codec's decoder of a kernel answers the kernel it last decoded when it is given the same bytes, with at least
//   the fuel that decoded it (a decoder's fuel only bounds its recursion, so more fuel decodes the same value), so
//   every round of a drive reaches the one kernel value, and the memos above.
//
// Each is a rewrite of a private copy of the snapshot into terms model-eval already runs: a `primitive` whose
// operation is one of the four below (named as no LexLean primitive can be, so never the model's own), its state held
// in the term's `result`, which model-eval hands a primitive and otherwise does not read. The Verdant guest is given
// the snapshot as LexLean wrote it.
import { journey } from "../prism.mjs";
import { ctor } from "./value.mjs";

const { modelProgram, PRIMITIVES, TERMS } = await journey("model-eval.mjs");

// The operations of the prepared terms.
const LITERAL = "uor-x literal";
const CONSTANT = "uor-x constant";
const RECALL = "uor-x recall";
const KEEP = "uor-x keep";
// The name a recalled value is bound to in a memoized body: no LexLean binder is spelled so.
const HIT = "uor-x hit";

// Where model-eval reads a term's parts (its uncovered walk): lists of terms, and single terms.
const PARTS = ["arguments", "fields", "branches"];
const PART = ["head", "tail", "value", "condition", "then_value", "else_value", "scrutinee", "left", "right", "body"];
const TERM_KINDS = new Set(TERMS);

// What joins a module's name and a declaration's in a resolved name (model-eval's).
const QUALIFIER = "::";

// The kernel's type and a block's, as the snapshot writes them.
const KERNEL = { module: "Rule", name: "Kernel" };
const BLOCK = { module: "Rule", name: "Block" };
const isNamed = (type, { module, name }) => type?.kind === "named" && type.member.module === module && type.member.name === name;
const isKernel = (type) => isNamed(type, KERNEL);
// What a drive's rounds and a round's sweeps are given again and again as the same value: the kernel, and its linked
// blocks (Run::linked's, the same value every sweep, and every round through the memo of Run::linked).
const isKept = (type) => isKernel(type) || (type?.kind === "list" && isNamed(type.element, BLOCK));
// The codec's decoder of a kernel: (source : Bytes, fuel : Nat, offset : Nat) to Option (Kernel × Nat).
const DECODER_PARAMETERS = ["bytes", "nat", "nat"];
const isKernelDecoder = (d) =>
  d.result?.kind === "option" && d.result.value.kind === "product" && isKernel(d.result.value.left) && d.result.value.right.kind === "nat"
  && d.parameters.length === DECODER_PARAMETERS.length && d.parameters.every((p, i) => p.type.kind === DECODER_PARAMETERS[i]);

const SOME = "Option.some";
const NONE = "Option.none";
const none = ctor(NONE);
const some = (v) => ctor(SOME, v);
const pair = (a, b) => ctor("Prod.mk", a, b);

/** Every term of `body` (a definition's). */
function termsOf(body) {
  const out = [];
  const stack = [body];
  while (stack.length) {
    const t = stack.pop();
    if (Array.isArray(t)) {
      stack.push(...t);
      continue;
    }
    if (t === null || typeof t !== "object") continue;
    if (TERM_KINDS.has(t.kind)) out.push(t);
    for (const key of PARTS) if (t[key]) stack.push(t[key]);
    for (const key of PART) if (t[key] && typeof t[key] === "object") stack.push(t[key]);
  }
  return out;
}

/** Make the term `t` the term `as`, in place: its parent reaches it by reference. */
function become(t, as) {
  for (const key of Object.keys(t)) delete t[key];
  Object.assign(t, as);
}

/** A hex text's bytes, refusing any text that is not whole hex digit pairs. */
function hexBytes(hex) {
  const bytes = new Uint8Array(Buffer.from(hex, "hex"));
  if (bytes.length * 2 !== hex.length) throw new Error(`a bytes literal that is not hex: ${hex}`);
  return bytes;
}

// The prepared operations. `held` is the term's `result`, which carries each one's state.
const PREPARED = {
  // A decoded literal.
  [LITERAL]: (_, held) => held.bytes,
  // A constant's call: its value, given by its one evaluation, after which the call is dropped from the term.
  [CONSTANT]: (given, held) => {
    if (given.length) {
      held.value = given[0];
      held.term.arguments = [];
    }
    return held.value;
  },
  // A memoized definition's earlier result for these arguments (Option.some), or Option.none.
  [RECALL]: (given, held) => {
    const found = held.memo.recall(given);
    return found === undefined ? none : some(found);
  },
  // A memoized definition's result (the last argument), kept for its arguments (the others).
  [KEEP]: (given, held) => {
    const result = given[given.length - 1];
    held.memo.keep(given.slice(0, -1), result);
    return result;
  },
};

// A memo keyed by the identity of its one argument: a value is never changed, so the same object is the same value.
function byIdentity() {
  const kept = new WeakMap();
  return {
    recall: ([key]) => kept.get(key),
    keep: ([key], result) => kept.set(key, result),
  };
}

// The kernel decoder's memo: the bytes it last decoded a kernel from, the fuel that took, and the kernel.
function lastKernel() {
  let last = null;
  const sameAt = (source, offset, bytes) => {
    if (offset + bytes.length > source.length) return false;
    for (let i = 0; i < bytes.length; i++) if (source[offset + i] !== bytes[i]) return false;
    return true;
  };
  return {
    recall: ([source, fuel, offset]) => {
      if (!last || fuel < last.fuel) return undefined;
      const at = Number(offset);
      if (!sameAt(source, at, last.bytes)) return undefined;
      return some(pair(last.kernel, offset + BigInt(last.bytes.length)));
    },
    keep: ([source, fuel, offset], result) => {
      if (result.c !== SOME) return;
      const [kernel, end] = result.a[0].a;
      last = { bytes: source.slice(Number(offset), Number(end)), fuel, kernel };
    },
  };
}

/** The body of definition `d` memoized by `memo`, keyed on its parameters. */
function memoized(d, memo) {
  const keys = d.parameters.map((p) => ({ kind: "var", name: p.name }));
  const held = { memo };
  return {
    kind: "match",
    scrutinee: { kind: "primitive", operation: RECALL, arguments: keys, result: held },
    branches: [
      { constructor: { name: SOME }, binders: [HIT], body: { kind: "var", name: HIT } },
      { constructor: { name: NONE }, binders: [], body: { kind: "primitive", operation: KEEP, arguments: [...keys, d.body], result: held } },
    ],
  };
}

/**
 * model-eval's program of the reference application's snapshot `model`, prepared as above; `options` are
 * modelProgram's. `model` itself is not changed.
 */
export function referenceProgram(model, options = {}) {
  const prepared = structuredClone(model);
  // The names a call or a constructor reaches, as model-eval resolves them.
  const { resolve, constructorName, declared } = modelProgram(prepared, options).reach;
  // `member` written with the module of the declaration `name` (a resolved name: `module::name`).
  const qualified = (name) => {
    const { module } = declared.get(name);
    return { module, name: name.slice(module.length + QUALIFIER.length) };
  };
  // A constructor's name with its module, unless it is one of model-eval's builtin types, which it names without one.
  const constructorOf = (here, member) => {
    const name = constructorName(here, member);
    return declared.has(name) ? qualified(name) : member;
  };
  for (const m of prepared.modules) {
    for (const d of m.semantic.declarations) {
      if (d.kind !== "definition") continue;
      for (const t of termsOf(d.body)) {
        switch (t.kind) {
          case "bytes":
            become(t, { kind: "primitive", operation: LITERAL, arguments: [], result: { bytes: hexBytes(t.hex) } });
            break;
          case "constructor":
            t.constructor = constructorOf(m.name, t.constructor);
            break;
          case "match":
            for (const branch of t.branches) branch.constructor = constructorOf(m.name, branch.constructor);
            break;
          case "call": {
            const name = resolve(m.name, t.function);
            t.function = qualified(name);
            if (t.arguments.length > 0 || declared.get(name).d.parameters.length > 0) break;
            const call = { kind: "call", function: t.function, arguments: [] };
            become(t, { kind: "primitive", operation: CONSTANT, arguments: [call], result: { term: t } });
          }
        }
      }
      if (d.parameters.length === 1 && isKept(d.parameters[0].type)) d.body = memoized(d, byIdentity());
      else if (isKernelDecoder(d)) d.body = memoized(d, lastKernel());
    }
  }
  return modelProgram(prepared, { ...options, primitives: { ...PRIMITIVES, ...PREPARED } });
}
