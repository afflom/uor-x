// uor-x's model as LexLean reads it: the semantic snapshot of app/, which takes in every member it imports
// (core, facets, rust, js) as a source package, so every declaration has its own module's name. Nothing here
// reads LexLean source text: the snapshot is LexLean's own output (`lexlean snapshot --all`, run by
// tools/lx.sh with the LexLean prism-code pins).
import { execFileSync } from "node:child_process";
import os from "node:os";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getEnvironmentData, setEnvironmentData } from "node:worker_threads";
import { data } from "./term.mjs";

export const WORKSPACE = fileURLToPath(new URL("../..", import.meta.url));
const APP = join(WORKSPACE, "app");

/** Run LexLean (tools/lx.sh: lock, then the command) on the project `scope` of the workspace member `member`. */
function lexlean(member, scope, args) {
  return execFileSync("sh", [join(WORKSPACE, "tools/lx.sh"), member, "--project", scope, ...args], { maxBuffer: Infinity, stdio: ["ignore", "pipe", "inherit"] });
}

/** A member's own project file, the scope a unit's modules are read in unless it names another. */
export const PROJECT = "lexlean.toml";

const snapshots = new Map();
/**
 * The semantic snapshot of every module of `member`'s project `scope` (`lexlean snapshot --all`), read once in a
 * process: a thread that reads one with LexLean leaves its text as worker_threads environment data, which every worker
 * it starts after is given, so a worker parses it instead of running LexLean again.
 */
export function snapshot(member, scope = PROJECT) {
  const key = `uor-x snapshot ${member}/${scope}`;
  if (!snapshots.has(key)) {
    let text = getEnvironmentData(key);
    if (text === undefined) {
      text = lexlean(member, scope, ["snapshot", "--all"]).toString("utf8");
      setEnvironmentData(key, text);
    }
    snapshots.set(key, JSON.parse(text));
  }
  return snapshots.get(key);
}

// The host's own LexLean project: the example units host/examples/checks.json runs, and the modules answers
// carry, which it reads against core, facets and js.
export const HOST = "app/host/lexlean";

// This process's own scope of the host's project (tools/project.py --beside): the project's sources and one source
// root of its own, with its own lock file and build root, so readers in other processes share no file with it.
const READER = `reading-${process.pid}`;
let reader = null;
function readerScope() {
  if (!reader) {
    const project = join(WORKSPACE, HOST);
    const scope = `${READER}.toml`;
    const files = [join(project, READER), join(project, scope), join(project, `${READER}.lock`), join(project, `.lexlean-${READER}`)];
    process.on("exit", () => { for (const f of files) rmSync(f, { recursive: true, force: true }); });
    // An interrupted process removes them too (a killed one leaves them, gitignored, for the next to ignore).
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(128 + os.constants.signals[signal]));
    mkdirSync(join(project, READER), { recursive: true });
    execFileSync("python3", [join(WORKSPACE, "tools/project.py"), "--beside", join(project, PROJECT), join(project, scope), READER], { stdio: ["ignore", "ignore", "inherit"] });
    reader = scope;
  }
  return reader;
}

/**
 * The modules that `held` hold ({ name, bytes }: LexLean modules answers carry, their names distinct), as LexLean
 * reads them: each written under its module path into this process's own source root of the host's project, all
 * snapshotted in one LexLean run (its start and lock paid once), and removed.
 */
export function readModules(held) {
  const scope = readerScope();
  const paths = held.map(({ name }) => join(READER, ...name.split(".")) + ".lex.tex");
  if (new Set(paths).size !== paths.length) throw new Error("two modules to read have one name");
  const files = paths.map((path) => join(WORKSPACE, HOST, path));
  try {
    held.forEach(({ bytes }, i) => {
      mkdirSync(dirname(files[i]), { recursive: true });
      writeFileSync(files[i], bytes);
    });
    const read = new Map(JSON.parse(lexlean(HOST, scope, ["snapshot", ...paths])).modules.map((m) => [m.name, m]));
    return held.map(({ name }) => {
      if (!read.has(name)) throw new Error(`LexLean read no module ${name}`);
      return read.get(name);
    });
  } finally {
    for (const file of files) rmSync(file, { force: true });
  }
}

/** The module `name` that `bytes` hold, as LexLean reads it (readModules). */
export const readModule = (name, bytes) => readModules([{ name, bytes }])[0];

// The acceptance vectors of a vectors module LexLean read, as [{ request, response }] texts.
function vectorsIn(module) {
  const definition = module.declarations.find((d) => d.kind === "definition" && d.linked_ir.name === "acceptanceVectors");
  if (!definition) throw new Error(`${module.name} holds no acceptanceVectors`);
  return data(definition.linked_ir.body).map((v) => ({ request: v.request.toString(), response: v.response.toString() }));
}
/** The module that the vectors facet answer of the unit `unit` holds: App.Generate names it `<unit>.Vectors`, for a unit named in module form. */
const vectorsModule = (unit) => `${unit}.Vectors`;

/**
 * The acceptance vectors a vectors facet answer holds, as [{ request, response }] texts: its module read by LexLean,
 * and its acceptanceVectors evaluated as data.
 */
export const vectorsOf = (answer, unit) => vectorsIn(readModule(vectorsModule(unit), answer));

/** The acceptance vectors of each of `answers` ({ answer, unit }, the units' names distinct), read in one LexLean run (vectorsOf). */
export const vectorsOfAnswers = (answers) => readModules(answers.map(({ answer, unit }) => ({ name: vectorsModule(unit), bytes: answer }))).map(vectorsIn);

/**
 * The bytes of every source the snapshot's modules `names` were read from, keyed as LexLean names them
 * (`src/...` in app, `<package>:src/...` in a source package), each checked against the SHA-256 LexLean
 * recorded for it. `packages` maps each source package of app/lexlean.toml to its workspace path.
 */
export function sourcesOf(snapshot, names, packages) {
  const out = [];
  for (const m of snapshot.modules.filter((m) => names.has(m.name))) {
    const { path, sha256 } = m.source;
    // A module of a source package names its package (`origin`), and its path is that package's, after `<origin>:`.
    const file = m.origin ? join(WORKSPACE, packages[m.origin], path.slice(`${m.origin}:`.length)) : join(APP, path);
    const bytes = readFileSync(file);
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`${path} changed since LexLean read it`);
    out.push({ path, bytes });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * The snapshot with module `from` read as module `to`: `to` is dropped and `from` takes its name, so every
 * reference to `to` reaches `from`'s declarations. App.Language is the one module that names the languages,
 * and each of its variants (App.Language.Rust, ...) declares the same names for one language, so a root
 * linked from App.Language.Rust in its place reaches no other language's objects.
 */
export function substitute(snapshot, from, to) {
  const variant = snapshot.modules.find((m) => m.name === from);
  if (!variant) throw new Error(`the snapshot has no module ${from}`);
  const original = snapshot.modules.find((m) => m.name === to);
  const renamed = {
    ...variant, name: to, lean_module: original.lean_module,
    linked_ir: { ...variant.linked_ir, name: to, lean_module: original.lean_module },
  };
  return { ...snapshot, modules: snapshot.modules.filter((m) => m.name !== from && m.name !== to).concat([renamed]) };
}

/** Whether module `name` is `wanted` or inside it (`AcceptMir` holds `AcceptMir.B<hex>`). */
const within = (name, wanted) => name === wanted || name.startsWith(wanted + ".");

/**
 * The Lean module of the module `name` of `member`'s project `scope`: the project's module prefix before its name
 * (tools/project.py --prefix), as LexLean names it, and the app's snapshot, and so the packed layout (host/packed.mjs).
 */
export function leanModuleOf(member, name, scope = PROJECT) {
  const prefix = execFileSync("python3", [join(WORKSPACE, "tools/project.py"), "--prefix", join(WORKSPACE, member, scope)], { encoding: "utf8" }).trim();
  return `${prefix}.${name}`;
}

/**
 * A type as the snapshot's module `here` writes it, with each named type's module its Lean module (the name the
 * app's snapshot, and so the packed layout, gives it: host/packed.mjs).
 */
export function leanType(snapshot, t, here) {
  const lean = (name) => {
    const found = snapshot.modules.find((m) => m.name === name);
    if (!found) throw new Error(`the snapshot has no module ${name}`);
    return found.lean_module;
  };
  switch (t.kind) {
    case "named": return { ...t, member: { ...t.member, module: lean(t.member.module ?? here) }, arguments: t.arguments.map((a) => leanType(snapshot, a, here)) };
    case "list": return { ...t, element: leanType(snapshot, t.element, here) };
    case "option": return { ...t, value: leanType(snapshot, t.value, here) };
  }
  return t;
}

/**
 * The data definitions of the snapshot's modules `wanted` (a module, or a module and every module inside it),
 * each as { module, name, body, type }: its body term and its type (leanType). The definitions a unit carries, or a
 * library's bodies. A definition with parameters is not data and is left out. Modules come in the order `wanted`
 * names them, each in LexLean's order.
 */
export function definitionsOf(snapshot, wanted) {
  const out = [];
  for (const w of wanted) {
    const modules = snapshot.modules.filter((m) => within(m.name, w));
    if (!modules.length) throw new Error(`the snapshot has no module ${w}`);
    for (const m of modules)
      for (const d of m.declarations)
        if (d.kind === "definition" && d.linked_ir.parameters.length === 0)
          out.push({ module: m.name, name: d.linked_ir.name, body: d.linked_ir.body, type: leanType(snapshot, d.linked_ir.result, m.name) });
  }
  return out;
}
