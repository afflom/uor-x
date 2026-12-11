#!/usr/bin/env node
// Assemble a uor-x unit container: the bytes App.Export::run reads after its first line.
//
//   node app/host/unit.mjs --name NAME --language core|rust|javascript|none \
//     [--member MEMBER [--scope SCOPE.toml] --module MODULE ...] [--program DEF] [--structure DEF | --structure-json FILE] \
//     [--tests DEF] [--manifest PATH ...] [--fuel N] > unit.bin
//
// A unit's definitions are LexLean's: the data definitions (no parameters) of each --module of the workspace
// member's project (lexlean snapshot, host/model.mjs), as LexLean's IR. A --module names a module and every module
// inside it. --program and --structure name the definitions that hold the program (a core Program, a Rust MIR
// Program for --language rust, a JavaScript Script) and the Structure; --tests names a (List Structure::Test) that
// replaces the structure's tests. Each is packed by its type (host/packed.mjs), with every definition it names in
// its place, so the unit carries values, not names. A --manifest is carried with its path, for the SPDX reader
// (Cargo.toml, Cargo.lock, package.json, package-lock.json, yarn.lock, pnpm-lock.yaml, tsconfig.json). The first
// Cargo.toml is the unit's own; every further one is a dependency's, read for its licence (app/README.md).
//
// Format: "uor-x-unit 1\n", then records "<tag> <byte length>\n<payload>\n". The host appends `body`
// records (library bodies) and `absent` records (paths no library holds) when a run asks for them
// (host/library.mjs); a unit never carries them itself.
import { readFileSync } from "node:fs";
import { definitionsOf, PROJECT, snapshot } from "./model.mjs";
import { packer } from "./packed.mjs";
import { build as b, strings } from "./term.mjs";

/**
 * A unit's definitions from LexLean: the data definitions of `modules` in the snapshot of `member`'s project
 * `scope`, as { module, name, body, type } (the `defines` of container()), and `names`, every string literal they
 * hold (the library paths a host can send with the first round).
 */
export function definesOf(member, scope = PROJECT, modules = []) {
  const defines = definitionsOf(snapshot(member, scope), modules);
  return { defines, names: [...new Set(defines.flatMap((d) => strings(d.body)))] };
}

// A Structure from the front end's structure.json (uorx-mir dump / embed).
const S = "UorXBase.Structure";
const STRUCTURE = b.type(S, "Structure");
const TESTS = b.listType(b.type(S, "Test"));
const hexOf = (text) => b.bytes(Buffer.from(text ?? "", "utf8"));
const list = (name, items) => b.list(b.type(S, name), items);
function structureValue(j) {
  const checksum = (c) => (!c || c.kind === "none" ? b.ctor(S, "Checksum.none") : b.ctor(S, `Checksum.${c.kind}`, [b.bytes(Buffer.from(c.hex, "hex"))]));
  const pkg = (p) => b.record(S, "Package", { name: hexOf(p.name), version: hexOf(p.version), ecosystem: b.ctor(S, `Ecosystem.${p.ecosystem}`), source: hexOf(p.source), checksum: checksum(p.checksum), license: hexOf(p.license), dependencies: b.list(b.natType, (p.dependencies || []).map(b.nat)), local: b.bool(!!p.local) });
  const target = (t) => b.record(S, "Target", { name: hexOf(t.name), kind: hexOf(t.kind), roots: b.list(b.bytesType, (t.roots || []).map(hexOf)), settings: list("Setting", (t.settings || []).map((x) => b.record(S, "Setting", { key: hexOf(x.key), value: hexOf(x.value) }))) });
  const mod = (m) => b.record(S, "Module", { path: hexOf(m.path), package: b.nat(m.package), target: b.nat(m.target), bodies: b.list(b.stringType, (m.bodies || []).map(b.string)) });
  const effect = (e) => b.record(S, "Effect", { body: b.string(e.body), operation: b.string(e.operation) });
  return b.record(S, "Structure", { name: hexOf(j.name), version: hexOf(j.version), namespace: hexOf(j.namespace), created: hexOf(j.created), root: b.nat(j.root ?? 0), packages: list("Package", (j.packages || []).map(pkg)), targets: list("Target", (j.targets || []).map(target)), modules: list("Module", (j.modules || []).map(mod)), effects: list("Effect", (j.effects || []).map(effect)), tests: testsValue(j.tests || []) });
}

/** A (List Structure::Test) from test records { name, body, expectsPanic }. */
const testsValue = (tests) => list("Test", tests.map((t) => b.record(S, "Test", { name: b.string(t.name), body: b.string(t.body), expectsPanic: b.bool(!!t.expectsPanic) })));

export function container({ name, language = "core", defines = [], program, structure, structureJson, tests, testList, manifests = [], fuel }) {
  const parts = [Buffer.from("uor-x-unit 1\n")];
  const record = (tag, payload) => {
    const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    parts.push(Buffer.from(`${tag} ${bytes.length}\n`), bytes, Buffer.from("\n"));
  };
  const { pack } = packer(defines);
  // The definition `wanted` names, packed by its type.
  const packed = (wanted) => {
    const found = defines.filter((d) => d.name === wanted);
    if (found.length !== 1) throw new Error(`the unit has ${found.length} definitions named ${wanted}`);
    return pack(found[0].body, found[0].type, found[0].module);
  };
  record("name", name);
  record("language", language);
  if (fuel !== undefined) record("fuel", String(fuel));
  if (program) record("program", packed(program));
  if (structure) record("structure", packed(structure));
  else if (structureJson) record("structure", pack(structureValue(JSON.parse(readFileSync(structureJson, "utf8"))), STRUCTURE, S));
  if (tests) record("tests", packed(tests));
  else if (testList) record("tests", pack(testsValue(testList), TESTS, S));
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
