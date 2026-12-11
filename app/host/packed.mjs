// A unit's values packed as the guest's decoders read them (App.Decode.Bits, .Core, .Structure, .Mir and .Js, which
// tools/gen_codecs.py generates with packed.json, the layout of their types, from LexLean's snapshot of app/).
//
// A value is packed by its type, so it carries no names: a natural number as unsigned LEB128 (App.Decode.Packed
// natAt), bytes and a string as their length and their bytes (a string's UTF-8), a choice among constructors
// (Bool, Option and every inductive) as the constructor's position and then its fields, a structure as its fields
// in declaration order, and a list as its length and its items. The values are LexLean's linked IR (a snapshot's
// data terms), with a definition a term names (a call with no arguments) taken in its place and `prim append` of two
// lists taken as their items, so the guest resolves no name.
import { readFileSync } from "node:fs";

const LAYOUT_SCHEMA = "uor-x/packed-layout/1";
const layout = JSON.parse(readFileSync(new URL("./packed.json", import.meta.url), "utf8"));
if (layout.schema !== LAYOUT_SCHEMA) throw new Error(`packed.json is not a ${LAYOUT_SCHEMA}`);

// A byte's values; LEB128 keeps a byte's high bit to say that another byte follows, so a byte holds a digit of
// half as many values (App.Decode.Packed digitBase).
const BYTE_VALUES = BigInt(new Uint8Array([-1])[0]) + 1n;
const DIGIT_BASE = BYTE_VALUES >> 1n;
const utf8 = new TextEncoder();

// The layout's name of a named type.
const typeName = (t) => `${t.member.module}::${t.member.name}`;

const refuse = (what, t, type) => { throw new Error(`no packing of a ${t?.kind} term as ${what} (${JSON.stringify(type)})`); };

/**
 * Pack data terms. `defines` are the data definitions a term may name, as { module, name, body } (host/model.mjs
 * definitionsOf); `pack(term, type, module)` gives the bytes of `term` as a value of `type` (a type of the layout,
 * its modules named as packed.json names them), `module` being the module whose unqualified names the term uses.
 */
export function packer(defines = []) {
  const byName = new Map(defines.map((d) => [`${d.module}::${d.name}`, d]));
  const out = [];
  const nat = (value) => {
    let rest = BigInt(value);
    while (rest >= DIGIT_BASE) {
      out.push(Number(rest % DIGIT_BASE + DIGIT_BASE));
      rest /= DIGIT_BASE;
    }
    out.push(Number(rest));
  };
  const bytes = (b) => { nat(b.length); for (const x of b) out.push(x); };
  // The term a term stands for: a named definition's body, followed until it is not a name.
  const resolve = (t, here) => {
    for (const seen = new Set(); t.kind === "call" && t.arguments.length === 0;) {
      const key = `${t.function.module ?? here}::${t.function.name}`;
      const d = byName.get(key);
      if (!d) throw new Error(`a term names ${key}, which the unit does not define`);
      if (seen.has(key)) throw new Error(`${key} names itself`);
      seen.add(key);
      [t, here] = [d.body, d.module];
    }
    return [t, here];
  };
  // A list term's items, each with the module its names are read in.
  const items = (t, here, into = []) => {
    [t, here] = resolve(t, here);
    for (; t.kind === "cons"; [t, here] = resolve(t.tail, here)) into.push([t.head, here]);
    if (t.kind === "nil") return into;
    if (t.kind === "primitive" && t.operation === "append") return items(t.arguments[1], here, items(t.arguments[0], here, into));
    return refuse("a list", t);
  };
  const choice = (positions, wanted, t, type) => {
    const at = positions.indexOf(wanted);
    if (at < 0) refuse(`one of ${positions.join(", ")}`, t, type);
    nat(at);
  };
  const value = (t, type, here) => {
    [t, here] = resolve(t, here);
    switch (type.kind) {
      case "nat": return t.kind === "nat" ? nat(t.value) : refuse("a natural number", t, type);
      case "bool": return t.kind === "bool" ? choice(layout.bool, String(t.value), t, type) : refuse("a truth value", t, type);
      case "string": return t.kind === "string" ? bytes(utf8.encode(t.value)) : refuse("a string", t, type);
      case "bytes":
        if (t.kind === "bytes") return bytes(Buffer.from(t.hex, "hex"));
        if (t.kind === "primitive" && t.operation === "utf8_encode") {
          const [text, at] = resolve(t.arguments[0], here);
          if (text.kind === "string") return bytes(utf8.encode(text.value));
          return refuse("the text of bytes", text, at);
        }
        return refuse("bytes", t, type);
      case "list": {
        const all = items(t, here);
        nat(all.length);
        for (const [item, at] of all) value(item, type.element, at);
        return;
      }
      case "option": {
        if (t.kind !== "constructor") refuse("an option", t, type);
        choice(layout.option.map((c) => `Option.${c}`), t.constructor.name, t, type);
        for (const a of t.arguments) value(a, type.value, here);
        return;
      }
      case "named": {
        const declared = layout.types[typeName(type)] ?? refuse("a type of the layout", t, type);
        if (declared.fields) {
          if (t.kind !== "record") refuse("a record", t, type);
          const given = new Map(t.fields.map((f) => [f.field, f.value]));
          for (const [field, fieldType] of declared.fields) value(given.get(field) ?? refuse(`a record with ${field}`, t, type), fieldType, here);
          return;
        }
        if (t.kind !== "constructor") refuse("a constructor", t, type);
        const names = declared.constructors.map(([c]) => `${type.member.name}.${c}`);
        choice(names, t.constructor.name, t, type);
        const [, fields] = declared.constructors[names.indexOf(t.constructor.name)];
        if (fields.length !== t.arguments.length) refuse(`${t.constructor.name} of ${fields.length} fields`, t, type);
        fields.forEach((f, i) => value(t.arguments[i], f, here));
        return;
      }
    }
    return refuse("a type the layout packs", t, type);
  };
  return {
    pack(term, type, module) {
      out.length = 0;
      value(term, type, module);
      return Uint8Array.from(out);
    },
  };
}
