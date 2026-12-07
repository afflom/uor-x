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
// that replaces the structure's tests. A --manifest is carried with its path relative to `manifestBase`
// (the plan's folder; the working folder for this command), so a unit's bytes do not depend on where the
// workspace lies. It is for
// the SPDX reader (Cargo.toml, Cargo.lock, package.json, package-lock.json, tsconfig.json).
//
// Format: "uor-x-unit 1\n", then records "<tag> <byte length>\n<payload>\n". The host appends `body`
// records (library bodies) and `absent` records (paths no library holds) when a run asks for them
// (host/library.mjs); a unit never carries them itself.
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { identEnd, stringEnd } from "./scan.mjs";

const isFieldChar = (c) => c === "_" || (c >= "a" && c <= "z");
// Where a multi-line definition's body ends: before the next ",\n  <field>: " or the closing "\n}" line.
function bodyEnd(text, i) {
  for (let j = i; j < text.length; ) {
    if (text[j] === '"') { j = stringEnd(text, j); continue; }
    if (text.startsWith(",\n  ", j)) {
      let k = j + ",\n  ".length;
      while (isFieldChar(text[k])) k += 1;
      if (k > j + ",\n  ".length && text.startsWith(": ", k)) return j;
    }
    if (text.startsWith("\n}", j) && (j + 2 === text.length || text[j + 2] === "\n")) return j;
    j += 1;
  }
  return text.length;
}
// The fields a one-line definition may carry after its body.
const TRAILING = [", axioms: ", ", executable: ", ", recursive_argument: "];

/**
 * Every definition of a LexLean module as [name, body term], as it is written: the multi-line ones
 * ("definition{\n  name: N,\n ... \n  body: B" up to the next field or the closing brace), then the one-line ones
 * of no parameters ("definition{name: N, parameters: [], result: R, body: B[, <field>: ...]}").
 */
export function definitions(text) {
  const lines = text.split("\n");
  const multi = [], one = [];
  let at = 0;
  for (const line of lines) {
    if (line === "definition{") {
      const head = "definition{\n  name: ";
      if (text.startsWith(head, at)) {
        const nameAt = at + head.length, nameEnd = identEnd(text, nameAt);
        const bodyAt = text.indexOf("\n  body: ", nameEnd);
        if (text[nameEnd] === "," && bodyAt >= 0) {
          const start = bodyAt + "\n  body: ".length;
          multi.push([text.slice(nameAt, nameEnd), text.slice(start, bodyEnd(text, start))]);
        }
      }
    } else if (line.startsWith("definition{name: ") && line.endsWith("}")) {
      const nameAt = "definition{name: ".length, nameEnd = identEnd(line, nameAt);
      const rest = line.slice(nameEnd);
      const bodyAt = rest.indexOf(", body: ");
      if (nameEnd > nameAt && rest.startsWith(", parameters: [], result: ") && bodyAt >= 0) {
        const body = rest.slice(bodyAt + ", body: ".length, -1);
        const cut = Math.min(...TRAILING.map((t) => body.indexOf(t)).filter((i) => i >= 0), body.length);
        one.push([line.slice(nameAt, nameEnd), body.slice(0, cut)]);
      }
    }
    at += line.length + 1;
  }
  return [...multi, ...one];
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

export function container({ name, language = "core", modules = [], program, structure, structureJson, tests, testList, manifests = [], manifestBase = process.cwd(), fuel }) {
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
  for (const path of manifests) record("manifest", Buffer.concat([Buffer.from(relative(manifestBase, path) + "\n"), readFileSync(path)]));
  return Buffer.concat(parts);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = { modules: [], manifests: [] };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) {
    const [k, v] = [argv[i].startsWith("--") ? argv[i].slice(2) : argv[i], argv[i + 1]];
    if (k === "module") a.modules.push(v);
    else if (k === "manifest") a.manifests.push(v);
    else if (k === "structure-json") a.structureJson = v;
    else a[k] = v;
  }
  process.stdout.write(container(a));
}
