// LexLean terms printed from LexLean's own linked IR (a semantic snapshot's `linked_ir`), and data terms built in
// the same IR (`build`, what a front end gives a unit: host/packed.mjs packs them). The host never reads LexLean
// source text: definitions come from `lexlean snapshot`. Only data terms have a spelling here (what a front end
// writes into a LexLean module); any other kind is refused by name.
const named = (m) => (m.module ? `${m.module}::${m.name}` : m.name);
// Escaped as Facets.Print escapes: TeX's comment sign, the C0 controls (below " "), DEL and the C1 controls, each
// as \u and the digits Facets.Text::shortEscape spells; and the Unicode line and paragraph separators, which LexLean
// refuses in a literal (ECMA-262's LineTerminator names them).
const CODE = (glyph) => glyph.codePointAt(0);
const HEX = "0123456789abcdef".length;
const ESCAPE_DIGITS = "XXXX".length;
const SEPARATORS = new Set(["\u2028", "\u2029"]);
/** A LexLean string literal: only \" \\ and \uXXXX escapes. */
export function string(text) {
  let out = '"';
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (ch === '"' || ch === "\\") out += "\\" + ch;
    else if (ch === "%" || c < CODE(" ") || (c >= CODE("\x7f") && c <= CODE("\x9f")) || SEPARATORS.has(ch)) out += "\\u" + c.toString(HEX).padStart(ESCAPE_DIGITS, "0");
    else out += ch;
  }
  return out + '"';
}
// LexLean's fixed-width numbers: the IR kind (or an integer literal's representation) and its type's spelling.
const WIDTHS = { uint8: "UInt8", uint16: "UInt16", uint32: "UInt32", uint64: "UInt64", int8: "Int8", int16: "Int16", int32: "Int32", int64: "Int64" };
const SIMPLE = { nat: "Nat", integer: "Int", bool: "Bool", string: "String", bytes: "Bytes", unit: "Unit", ...WIDTHS };
// A term is named by its kind and the fields it has, not printed whole: a term can be as large as a program.
const refuse = (what, t) => { throw new Error(`no spelling for the ${what} of kind ${t?.kind} (fields ${Object.keys(t ?? {}).join(", ")})`); };
const spaced = (items, print) => items.map((a) => " " + print(a)).join("");

/** A type's spelling. */
export function type(t) {
  switch (t.kind) {
    case "named": return t.arguments.length ? `(${named(t.member)}${spaced(t.arguments, type)})` : named(t.member);
    case "list": return `(List ${type(t.element)})`;
    case "option": return `(Option ${type(t.value)})`;
    case "product": return `(${type(t.first)} * ${type(t.second)})`;
    case "parameter": return `'${t.name}`;
  }
  return SIMPLE[t.kind] ?? refuse("type", t);
}

/** A data term's spelling. */
export function term(t) {
  switch (t.kind) {
    case "var": return t.name;
    case "nat": return t.value;
    case "bool": return t.value ? "true" : "false";
    case "string": return string(t.value);
    case "bytes": return "0x" + t.hex;
    case "integer": return WIDTHS[t.representation] ? `(${t.value} : ${WIDTHS[t.representation]})` : refuse("term", t);
    case "cons": return `(cons ${term(t.head)} ${term(t.tail)})`;
    case "nil": return `(nil ${type(t.element)})`;
    case "pair": return `(pair ${term(t.first)} ${term(t.second)})`;
    case "record": return `(record ${named(t.type)} {${t.fields.map((f) => `${f.field} := ${term(f.value)}`).join(", ")}})`;
    case "constructor": return `(ctor ${named(t.constructor)}${t.type_arguments?.length ? ` [${t.type_arguments.map(type).join(", ")}]` : ""}${spaced(t.arguments, term)})`;
    case "call": return `(${named(t.function)}${spaced(t.arguments, term)})`;
    case "primitive": return `(prim ${t.operation}${spaced(t.arguments, term)} : ${type(t.result)})`;
  }
  return refuse("term", t);
}

const member = (module, name) => (module ? { module, name } : { name });
/** Data terms and their types in LexLean's linked IR, as a snapshot gives them. */
export const build = {
  nat: (value) => ({ kind: "nat", value: String(value) }),
  bool: (value) => ({ kind: "bool", value }),
  string: (value) => ({ kind: "string", value }),
  bytes: (data) => ({ kind: "bytes", hex: Buffer.from(data).toString("hex") }),
  /** The record of type `module::name` with `fields` ({ field: term }) in their order. */
  record: (module, name, fields) => ({ kind: "record", type: member(module, name), fields: Object.entries(fields).map(([field, value]) => ({ field, value })) }),
  /** The constructor `module::name` (`name` as Type.constructor) of `args`, with explicit `typeArguments`. */
  ctor: (module, name, args = [], typeArguments = []) => ({ kind: "constructor", constructor: member(module, name), type_arguments: typeArguments, arguments: args }),
  /** The list of `items` of the type `element`. */
  list: (element, items) => items.reduceRight((tail, head) => ({ kind: "cons", head, tail }), { kind: "nil", element }),
  /** The named type `module::name`. */
  type: (module, name) => ({ kind: "named", member: member(module, name), arguments: [] }),
  natType: { kind: "nat" },
  stringType: { kind: "string" },
  bytesType: { kind: "bytes" },
  listType: (element) => ({ kind: "list", element }),
};

/** Every string literal `t` holds, in order (what a body names: a Mir call names its callee's path). */
export function strings(t, out = []) {
  if (Array.isArray(t)) for (const x of t) strings(x, out);
  else if (t && typeof t === "object") {
    if (t.kind === "string" && typeof t.value === "string") out.push(t.value);
    else for (const v of Object.values(t)) strings(v, out);
  }
  return out;
}

/**
 * A data term's value: a string literal is its text, `prim utf8_encode` of one its bytes, a list an array, a
 * record an object of its fields, a number its decimal digits. What a host reads back from a LexLean module
 * an answer carries (the vectors facet's acceptance vectors).
 */
export function data(t) {
  switch (t.kind) {
    case "string": case "nat": case "bool": return t.value;
    case "bytes": return Buffer.from(t.hex, "hex");
    case "nil": return [];
    case "cons": {
      const out = [];
      let at = t;
      for (; at.kind === "cons"; at = at.tail) out.push(data(at.head));
      return at.kind === "nil" ? out : refuse("data term", at);
    }
    case "record": return Object.fromEntries(t.fields.map((f) => [f.field, data(f.value)]));
    case "primitive": if (t.operation === "utf8_encode") return Buffer.from(data(t.arguments[0]), "utf8");
  }
  return refuse("data term", t);
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
/** Bytes as text when they are UTF-8 (`UorXBase.Bits::bytes`, as a source writes text), else in hex. */
function bytesTerm(bytes) {
  try {
    return `(UorXBase.Bits::bytes ${string(utf8.decode(bytes))})`;
  } catch {
    return "0x" + Buffer.from(bytes).toString("hex");
  }
}

/**
 * A value's spelling, for a person to read: a value as prism-code's reference evaluator holds it (model-eval.mjs: a
 * number is a bigint, bytes a Uint8Array, a constructor `{ c, a }` by its qualified name, a record `{ fields }`), what
 * host/equations.mjs reads back from the guest. A value carries no types, so a type the term spelling names (an empty
 * list's element, a record's) is written `_`.
 */
export function value(v) {
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "string") return string(v);
  if (v === null) return "()";
  if (v instanceof Uint8Array) return bytesTerm(v);
  if (v.fields) return `(record _ {${Object.entries(v.fields).map(([f, x]) => `${f} := ${value(x)}`).join(", ")}})`;
  switch (v.c) {
    case "List.nil": return "(nil _)";
    case "List.cons": return `(cons ${value(v.a[0])} ${value(v.a[1])})`;
    case "Prod.mk": return `(pair ${value(v.a[0])} ${value(v.a[1])})`;
  }
  return `(ctor ${v.c}${spaced(v.a, value)})`;
}
