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
import { canonicalJson, kappa } from "prism-code";

const CONS = "List.cons";
const NIL = "List.nil";

/** A model-eval value as plain JSON (see above). */
export function toJson(v) {
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "string") return { text: v };
  if (typeof v === "boolean") return v;
  if (v && v.c === CONS || v?.c === NIL) {
    const items = [];
    let at = v;
    for (; at.c === CONS; at = at.a[1]) items.push(toJson(at.a[0]));
    if (at.c !== NIL) throw new TypeError(`a list ends in ${at.c}`);
    return items;
  }
  if (v && typeof v.c === "string") return { c: v.c, a: v.a.map(toJson) };
  if (v && v.fields) return { fields: Object.fromEntries(Object.entries(v.fields).map(([k, x]) => [k, toJson(x)])) };
  throw new TypeError(`not a lane value: ${String(v)}`);
}

/** The model-eval value a JSON form reads as. */
export function fromJson(j) {
  if (typeof j === "string") return BigInt(j);
  if (typeof j === "boolean") return j;
  if (Array.isArray(j)) return j.reduceRight((tail, head) => ({ c: CONS, a: [fromJson(head), tail] }), { c: NIL, a: [] });
  if (j && typeof j.text === "string" && Object.keys(j).length === 1) return j.text;
  if (j && typeof j.c === "string") return { c: j.c, a: j.a.map(fromJson) };
  if (j && j.fields) return { fields: Object.fromEntries(Object.entries(j.fields).map(([k, x]) => [k, fromJson(x)])) };
  throw new TypeError(`not a lane value's JSON: ${JSON.stringify(j)}`);
}

const encoder = new TextEncoder();
/** A value's canonical bytes and κ. */
export const valueBytes = (v) => encoder.encode(canonicalJson(toJson(v)));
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
  return out;
}
