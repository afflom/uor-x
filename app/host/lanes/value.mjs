// Lane rules and channels as values, in one form for every reader.
//
// In memory a rule, a kernel or a channel is a value as prism-code's reference evaluator holds it (model-eval.mjs): a
// natural number is a bigint, a String a string, a Bool a boolean, a constructor `{ c, a }` by its qualified name (as
// the lanes snapshot names it), a structure `{ fields }`, and a list `List.cons`/`List.nil` constructors. That is
// what `Run::run 0` consumes, so the compile, the reference and every backend read the same value with nothing
// between them.
//
// On disk and for κ the value is canonical JSON: a natural number as its decimal digits (a JSON string), a String as
// `{ "text": ... }`, a Bool as true/false, a constructor `{ "c", "a" }`, a structure `{ "fields" }`, and a list as a
// JSON array. Nothing in the form bounds a number or a length.
import { kappa } from "prism-code";
import { canonicalText, fold } from "./walk.mjs";

const CONS = "List.cons";
const NIL = "List.nil";

/** A model-eval value as plain JSON (see above). */
export function toJson(root) {
  return fold(root, (v) => {
    if (typeof v === "bigint") return { value: v.toString() };
    if (typeof v === "string") return { value: { text: v } };
    if (typeof v === "boolean") return { value: v };
    if (v?.c === CONS || v?.c === NIL) return { parts: items(v), make: (done) => done };
    if (v && typeof v.c === "string") return { parts: v.a, make: (a) => ({ c: v.c, a }) };
    if (v && v.fields) {
      const keys = Object.keys(v.fields);
      return { parts: keys.map((k) => v.fields[k]), make: (done) => ({ fields: Object.fromEntries(keys.map((k, i) => [k, done[i]])) }) };
    }
    throw new TypeError(`not a lane value: ${String(v)}`);
  });
}

/** The model-eval value a JSON form reads as. */
export function fromJson(root) {
  return fold(root, (j) => {
    if (typeof j === "string") return { value: BigInt(j) };
    if (typeof j === "boolean") return { value: j };
    if (Array.isArray(j)) return { parts: j, make: list };
    if (j && typeof j.text === "string" && Object.keys(j).length === 1) return { value: j.text };
    if (j && typeof j.c === "string") return { parts: j.a, make: (a) => ({ c: j.c, a }) };
    if (j && j.fields) {
      const keys = Object.keys(j.fields);
      return { parts: keys.map((k) => j.fields[k]), make: (done) => ({ fields: Object.fromEntries(keys.map((k, i) => [k, done[i]])) }) };
    }
    throw new TypeError(`not a lane value's JSON: ${canonicalText(j)}`);
  });
}

const encoder = new TextEncoder();
/** A value's canonical bytes and κ. */
export const valueBytes = (v) => encoder.encode(canonicalText(toJson(v)));
export const valueKappa = (v) => kappa(valueBytes(v));
export const valueFromBytes = (bytes) => fromJson(JSON.parse(new TextDecoder().decode(bytes)));

// Building values, for tools and tests: `ctor("Rule::Rule.start", kernel, args)`, `list([..])`, `nat(3)`.
export const ctor = (c, ...a) => ({ c, a });
export const list = (items) => items.reduceRight((tail, head) => ({ c: CONS, a: [head, tail] }), { c: NIL, a: [] });
export const nat = (n) => BigInt(n);
export const record = (fields) => ({ fields });
/** A list value's items as an array. */
export function items(v) {
  const out = [];
  let at = v;
  for (; at.c === CONS; at = at.a[1]) out.push(at.a[0]);
  if (at.c !== NIL) throw new TypeError(`a list ends in ${at.c}`);
  return out;
}
