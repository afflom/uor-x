#!/usr/bin/env node
// Assemble a uor-x unit container: the bytes App.Export::run reads after its first line.
//
//   node app/host/unit.mjs --name NAME --language core|rust|none \
//     [--module FILE.lex.tex ...] [--program DEF] [--structure DEF | --structure-json FILE] [--tests DEF] \
//     [--manifest PATH ...] [--fuel N] > unit.bin
//
// Every definition of every --module becomes a `define` record (its name and its body term),
// so a term may name another definition as `(name)` or `(Module::name)`. --program and
// --structure name the definitions that hold the program (a core Program, or a Rust MIR
// Program for --language rust) and the Structure; --tests names a (List Structure::Test)
// that replaces the structure's tests. A --manifest is carried with its path, for
// the SPDX reader (Cargo.toml, Cargo.lock, package.json, package-lock.json, tsconfig.json).
//
// Format: "uor-x-unit 1\n", then records "<tag> <byte length>\n<payload>\n". The host appends `body`
// records (library bodies) and `absent` records (paths no library holds) when a run asks for them
// (host/library.mjs); a unit never carries them itself.
import { readFileSync } from "node:fs";

export function definitions(text) {
  const out = [];
  const re = /^definition\{\n  name: (\w+),\n[\s\S]*?\n  body: ([\s\S]*?)(?=,\n  [a-z_]+: |\n\}$)/gm;
  for (const m of text.matchAll(re)) out.push([m[1], m[2]]);
  const one = /^definition\{name: (\w+), parameters: \[\], result: [^\n]*?, body: (.*?)(?:, (?:axioms|executable|recursive_argument): [^\n]*)?\}$/gm;
  for (const m of text.matchAll(one)) out.push([m[1], m[2]]);
  return out;
}

// A Structure term from the front end's structure.json (uorx-mir dump / embed).
const S = "UorXCore.Structure";
const hexOf = (text) => "0x" + Buffer.from(text ?? "", "utf8").toString("hex");
// Escaped as Facets.Print escapes: TeX's comment sign, the C0 controls (below " "), DEL and the C1 controls,
// each as \u and the digits Facets.Text::shortEscape spells.
const CODE = (glyph) => glyph.codePointAt(0);
const HEX = "0123456789abcdef".length;
const ESCAPE_DIGITS = "XXXX".length;
// A LexLean string literal, as App.Decode.Term reads it back: only \" \\ and \uXXXX escapes.
const str = (text) => '"' + [...(text ?? "")].map((ch) => {
  const c = ch.codePointAt(0);
  if (ch === '"' || ch === "\\") return "\\" + ch;
  if (ch === "%" || c < CODE(" ") || (c >= CODE("\x7f") && c <= CODE("\x9f"))) return "\\u" + c.toString(HEX).padStart(ESCAPE_DIGITS, "0");
  return ch;
}).join("") + '"';
const list = (type, items) => items.reduceRight((rest, item) => `(cons ${item} ${rest})`, `(nil ${type})`);
export function structureTerm(j) {
  const checksum = (c) => (!c || c.kind === "none" ? `(ctor ${S}::Checksum.none)` : `(ctor ${S}::Checksum.${c.kind} 0x${c.hex})`);
  const pkg = (p) => `(record ${S}::Package {name := ${hexOf(p.name)}, version := ${hexOf(p.version)}, ecosystem := (ctor ${S}::Ecosystem.${p.ecosystem}), source := ${hexOf(p.source)}, checksum := ${checksum(p.checksum)}, license := ${hexOf(p.license)}, dependencies := ${list("Nat", (p.dependencies || []).map(String))}, local := ${p.local ? "true" : "false"}})`;
  const target = (t) => `(record ${S}::Target {name := ${hexOf(t.name)}, kind := ${hexOf(t.kind)}, roots := ${list("Bytes", (t.roots || []).map(hexOf))}, settings := ${list(`${S}::Setting`, (t.settings || []).map((x) => `(record ${S}::Setting {key := ${hexOf(x.key)}, value := ${hexOf(x.value)}})`))}})`;
  const mod = (m) => `(record ${S}::Module {path := ${hexOf(m.path)}, package := ${m.package}, target := ${m.target}, bodies := ${list("String", (m.bodies || []).map(str))}})`;
  const effect = (e) => `(record ${S}::Effect {body := ${str(e.body)}, operation := ${str(e.operation)}})`;
  return `(record ${S}::Structure {name := ${hexOf(j.name)}, version := ${hexOf(j.version)}, namespace := ${hexOf(j.namespace)}, created := ${hexOf(j.created)}, root := ${j.root ?? 0}, packages := ${list(`${S}::Package`, (j.packages || []).map(pkg))}, targets := ${list(`${S}::Target`, (j.targets || []).map(target))}, modules := ${list(`${S}::Module`, (j.modules || []).map(mod))}, effects := ${list(`${S}::Effect`, (j.effects || []).map(effect))}, tests := ${testsTerm(j.tests || [])}})`;
}

/** A (List Structure::Test) term from test records { name, body, expectsPanic }. */
export const testsTerm = (tests) => list(`${S}::Test`, tests.map((t) => `(record ${S}::Test {name := ${str(t.name)}, body := ${str(t.body)}, expectsPanic := ${t.expectsPanic ? "true" : "false"}})`));

export function container({ name, language = "core", modules = [], program, structure, structureJson, tests, testList, manifests = [], fuel }) {
  const parts = [Buffer.from("uor-x-unit 1\n")];
  const record = (tag, payload) => {
    const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    parts.push(Buffer.from(`${tag} ${bytes.length}\n`), bytes, Buffer.from("\n"));
  };
  record("name", name);
  record("language", language);
  if (fuel !== undefined) record("fuel", String(fuel));
  for (const file of modules)
    for (const [def, body] of definitions(readFileSync(file, "utf8"))) record("define", `${def}\n${body}`);
  if (program) record("program", `(${program})`);
  if (structure) record("structure", `(${structure})`);
  else if (structureJson) record("structure", structureTerm(JSON.parse(readFileSync(structureJson, "utf8"))));
  if (tests) record("tests", `(${tests})`);
  else if (testList) record("tests", testsTerm(testList));
  for (const path of manifests) record("manifest", Buffer.concat([Buffer.from(path + "\n"), readFileSync(path)]));
  return Buffer.concat(parts);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = { modules: [], manifests: [] };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) {
    const [k, v] = [argv[i].replace(/^--/, ""), argv[i + 1]];
    if (k === "module") a.modules.push(v);
    else if (k === "manifest") a.manifests.push(v);
    else if (k === "structure-json") a.structureJson = v;
    else a[k] = v;
  }
  process.stdout.write(container(a));
}
