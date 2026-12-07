#!/usr/bin/env node
// Assemble a uor-x unit container: the bytes App.Export::run reads after its first line.
//
//   node app/host/unit.mjs --name NAME --language core|rust|javascript|none \
//     [--member MEMBER [--scope SCOPE.toml] --module MODULE ...] [--program DEF] [--structure DEF | --structure-json FILE] \
//     [--tests DEF] [--manifest PATH ...] [--fuel N] > unit.bin
//
// A unit's definitions are LexLean's: every data definition (no parameters) of each --module of the workspace
// member's project (lexlean snapshot, host/model.mjs) becomes a `define` record, its name and its body printed
// from LexLean's IR (host/term.mjs), so a term may name another definition as `(name)` or `(Module::name)`. A
// --module names a module and every module inside it. --program and --structure name the definitions that hold
// the program (a core Program, a Rust MIR Program for --language rust, a JavaScript Script) and the Structure;
// --tests names a (List Structure::Test) that replaces the structure's tests. A --manifest is carried with its
// path, for the SPDX reader (Cargo.toml, Cargo.lock, package.json, package-lock.json, tsconfig.json).
//
// Format: "uor-x-unit 1\n", then records "<tag> <byte length>\n<payload>\n". The host appends `body`
// records (library bodies) and `absent` records (paths no library holds) when a run asks for them
// (host/library.mjs); a unit never carries them itself.
import { readFileSync } from "node:fs";
import { definitionsOf, PROJECT, snapshot } from "./model.mjs";
import { string as str, strings } from "./term.mjs";

/**
 * A unit's definitions from LexLean: the data definitions of `modules` in the snapshot of `member`'s project
 * `scope`, as { name, text } (the `defines` of container()), and `names`, every string literal they hold (the
 * library paths a host can send with the first round).
 */
export function definesOf(member, scope = PROJECT, modules = []) {
  const found = definitionsOf(snapshot(member, scope), modules);
  return { defines: found.map(({ name, text }) => ({ name, text })), names: [...new Set(found.flatMap((d) => strings(d.body)))] };
}

// A Structure term from the front end's structure.json (uorx-mir dump / embed).
const S = "UorXCore.Structure";
const hexOf = (text) => "0x" + Buffer.from(text ?? "", "utf8").toString("hex");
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

export function container({ name, language = "core", defines = [], program, structure, structureJson, tests, testList, manifests = [], fuel }) {
  const parts = [Buffer.from("uor-x-unit 1\n")];
  const record = (tag, payload) => {
    const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    parts.push(Buffer.from(`${tag} ${bytes.length}\n`), bytes, Buffer.from("\n"));
  };
  record("name", name);
  record("language", language);
  if (fuel !== undefined) record("fuel", String(fuel));
  for (const { name: def, text } of defines) record("define", `${def}\n${text}`);
  if (program) record("program", `(${program})`);
  if (structure) record("structure", `(${structure})`);
  else if (structureJson) record("structure", structureTerm(JSON.parse(readFileSync(structureJson, "utf8"))));
  if (tests) record("tests", `(${tests})`);
  else if (testList) record("tests", testsTerm(testList));
  // A manifest is { path, bytes }, its path as the unit names it (the SPDX namespace digests it), or a file path.
  for (const m of manifests) {
    const { path, bytes } = typeof m === "string" ? { path: m, bytes: readFileSync(m) } : m;
    record("manifest", Buffer.concat([Buffer.from(path + "\n"), bytes]));
  }
  return Buffer.concat(parts);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = { modules: [], manifests: [], scope: PROJECT };
  const argv = process.argv.slice(2);
  const FLAG = "--";
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith(FLAG)) throw new Error(`${argv[i]} is not a --flag`);
    const [k, v] = [argv[i].slice(FLAG.length), argv[i + 1]];
    if (k === "module") a.modules.push(v);
    else if (k === "manifest") a.manifests.push(v);
    else if (k === "structure-json") a.structureJson = v;
    else a[k] = v;
  }
  const defines = a.modules.length ? definesOf(a.member, a.scope, a.modules).defines : [];
  process.stdout.write(container({ ...a, defines }));
}
