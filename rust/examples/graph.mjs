#!/usr/bin/env node
// A Rust program of several crates as a κ module graph: each crate compiled to its own κ module, the modules linked
// by κ (app/host/modules.mjs), and the program's tests run on the Verdant guest through the rust κ-root, loading
// every crate's bodies from the graph, and compared with what rustc's own build of the same crates gives.
//
//   node rust/examples/graph.mjs embed WORKSPACE [CORE_DUMPS]
//   node rust/examples/graph.mjs run CATALOG STORE [WORKSPACE...]
//
// `embed` reads the cargo workspace WORKSPACE through `cargo metadata`: its entry is the one member no other member
// depends on, and its crates are the members the entry reaches through its dependencies, each after the crates it
// depends on. It dumps each crate's MIR (`uorx-mir dump`, the entry's with its tests) and embeds them together
// (`uorx-mir modules`): each crate's bodies as its own body modules in rust/src (`<Crate>Mir/`), their paths
// qualified by the crate's name; the core bodies they reach as RustLibrary modules; and WORKSPACE/modules.json and
// WORKSPACE/structure.json. CORE_DUMPS is core's MIR (fixtures/link.sh passes the dump it made); without it core is
// dumped here. fixtures/link.sh runs it for every workspace here, so RustLibrary holds the bodies they reach.
//
// `run` takes each WORKSPACE (default: every directory here with a modules.json) and, from LexLean's snapshot of
// the fixtures project (each body packed from its IR, as library bodies are: app/host/library.mjs bodiesOfModules),
// stores each crate as a module (app/host/modules.mjs storeModule): its bodies, the bodies each calls (the callee
// paths of its MIR calls, read from the IR) and the crates it imports (modules.json, from cargo metadata). It links
// the modules from the entry against the catalog's rust library (tools/roots.sh's RustLibrary index), so a crate's
// call into another resolves by κ, and runs the entry's tests on the guest as one unit whose program holds no body:
// each test's body and everything it reaches load from the graph (app/host/library.mjs withLibrary). Each test's
// verdict is compared with `cargo test`'s on the same workspace (the pinned toolchain's libtest, its JSON events).
// Exits 1 when any test's verdict differs or the guest traps.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { container } from "../../app/host/unit.mjs";
import { bodiesOfModules } from "../../app/host/library.mjs";
import { definitionsOf, snapshot, vectorsOf } from "../../app/host/model.mjs";
import { linkModules, openModuleGraph, storeModule } from "../../app/host/modules.mjs";
import { build as b } from "../../app/host/term.mjs";
import { folderStore, openCatalog } from "../../app/host/verdant.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const RUST = resolve(here, "..");
const FRONTEND = join(RUST, "frontend");
const PORT = join(FRONTEND, "target", "release", "uorx-mir");
const SCOPE = "fixtures.lexlean.toml";
const LANGUAGE = "rust";
const MODULES = "modules.json";
const STRUCTURE = "structure.json";
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options });

// --- embed ---------------------------------------------------------------------------------------------------------

/** The workspace's crates from `cargo metadata`: its entry and its members in dependency order, each with its dir. */
function cratesOf(workspace, toolchain) {
  const meta = JSON.parse(run("cargo", [`+${toolchain}`, "metadata", "--format-version", "1"], { cwd: workspace }));
  const members = new Set(meta.workspace_members);
  const packages = new Map(meta.packages.map((p) => [p.id, p]));
  const deps = new Map(meta.resolve.nodes.map((n) => [n.id, n.dependencies]));
  const outside = [...members].flatMap((id) => deps.get(id).filter((d) => !members.has(d)).map((d) => `${packages.get(id).name} -> ${packages.get(d).name}`));
  if (outside.length) throw new Error(`${workspace}: a crate depends on one outside the workspace (${outside.join(", ")})`);
  const used = new Set([...members].flatMap((id) => deps.get(id)));
  const entries = [...members].filter((id) => !used.has(id));
  if (entries.length !== 1) throw new Error(`${workspace}: ${entries.length} members no other depends on; a graph has one entry`);
  // Each crate after the crates it depends on: the entry's dependencies, depth first.
  const order = [];
  const visit = (id) => {
    if (order.includes(id)) return;
    for (const d of deps.get(id)) visit(d);
    order.push(id);
  };
  visit(entries[0]);
  return {
    root: meta.workspace_root,
    entry: packages.get(entries[0]).name,
    crates: order.map((id) => ({ name: packages.get(id).name, dir: dirname(packages.get(id).manifest_path) })),
  };
}

function embed(workspace, coreDumps) {
  workspace = resolve(workspace);
  run("cargo", ["build", "--release", "-q"], { cwd: FRONTEND });
  const toolchain = run(PORT, ["toolchain"]).trim();
  const { root, entry, crates } = cratesOf(workspace, toolchain);
  const rs = join(run("rustc", [`+${toolchain}`, "--print", "sysroot"]).trim(), "lib", "rustlib", "src", "rust", "library");
  const work = mkdtempSync(join(tmpdir(), "uorx-graph-"));
  try {
    // The sources as the embedding reads them: rust-src's crates and each crate under library/, as fixtures/link.sh
    // lays them out; and each crate where its spans name it, its path from the workspace root (rustc is run there).
    const library = join(work, "library");
    mkdirSync(library);
    for (const k of ["core", "alloc", "std"]) symlinkSync(join(rs, k), join(library, k));
    for (const { name, dir } of crates) {
      symlinkSync(dir, join(library, name));
      const at = join(work, relative(root, dir));
      mkdirSync(dirname(at), { recursive: true });
      if (!existsSync(at)) symlinkSync(dir, at);
    }
    let core = coreDumps && resolve(coreDumps);
    if (!core) {
      // core, built from its own workspace (a copy: cargo writes beside it), as fixtures/link.sh dumps it: from a
      // directory named library, so its spans read `library/core/...` (uorx-mir dump's sysroot remap).
      const copy = join(work, "core", "library");
      mkdirSync(dirname(copy), { recursive: true });
      run("cp", ["-r", rs, copy]);
      core = join(work, "core-mir");
      run(PORT, ["dump", "core", core], { cwd: copy });
    }
    const dumps = crates.map(({ name, dir }) => {
      const out = join(work, "mir", name);
      run(PORT, ["dump", ...(name === entry ? ["--tests"] : []), dir, out]);
      return `${name}=${out}`;
    });
    process.stdout.write(run(PORT, ["modules", library, workspace, "--src", join(RUST, "src"), "--link", `core=${core}`, ...dumps.flatMap((d) => ["--crate", d])]));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// --- run -----------------------------------------------------------------------------------------------------------

// The Mir constructors whose first field is the path of a body the term calls or names (the front end writes a body's
// callees there, rust/frontend/src/embed.rs rename_strings).
const NAMES_BODY = new Set(["Callee.body", "Callee.instance", "Callee.constant", "Const.function"]);

/** The paths of the bodies `t` (a body's linked IR) calls or names. */
function calleesOf(t, out = new Set()) {
  if (Array.isArray(t)) for (const x of t) calleesOf(x, out);
  else if (t && typeof t === "object") {
    const first = t.kind === "constructor" && NAMES_BODY.has(t.constructor.name) ? t.arguments[0] : null;
    if (first?.kind === "string") out.add(first.value);
    for (const v of Object.values(t)) calleesOf(v, out);
  }
  return out;
}

/** Each crate of `graph` (modules.json) stored as a module; gives their κ labels. */
function storeCrates(graph, store) {
  const model = snapshot(LANGUAGE, SCOPE);
  return graph.crates.map(({ name, namespace, imports }) => {
    const calls = new Map(definitionsOf(model, [namespace]).filter(({ body }) => body.kind === "record").map(({ body }) => [body.fields.find((f) => f.field === "path").value.value, [...calleesOf(body)]]));
    const bodies = bodiesOfModules(LANGUAGE, SCOPE, [namespace]).map(({ path, bytes }) => ({ path, bytes, loads: calls.get(path) }));
    return storeModule({ language: LANGUAGE, name, bodies, imports }, store);
  });
}

// The unit's program: no body of its own, the parameters the entry's dumps record.
const MIR = "UorXRust.Mir";
function programOf({ pointerWidth, bigEndian, globals, overflowChecks, ubChecks, contractChecks }) {
  const body = b.record(MIR, "Program", {
    bodies: b.list(b.type(MIR, "Body"), []),
    dictionary: b.list(b.type(MIR, "Binding"), []),
    ubChecks: b.bool(ubChecks),
    contractChecks: b.bool(contractChecks),
    overflowChecks: b.bool(overflowChecks),
    pointerWidth: b.nat(pointerWidth),
    bigEndian: b.bool(bigEndian),
    globals: b.list(b.stringType, globals.map(b.string)),
  });
  return { module: MIR, name: "program", body, type: b.type(MIR, "Program") };
}

/** Each test of the entry and whether rustc's build passes it, from libtest's JSON events. */
function nativeVerdicts(workspace, entry, toolchain) {
  const target = mkdtempSync(join(tmpdir(), "uorx-graph-target-"));
  try {
    const out = spawnSync("cargo", [`+${toolchain}`, "test", "-q", "-p", entry, "--lib", "--", "-Zunstable-options", "--format", "json"], {
      cwd: workspace, encoding: "utf8", env: { ...process.env, RUSTC_BOOTSTRAP: "1", CARGO_TARGET_DIR: target }, stdio: ["ignore", "pipe", "inherit"],
    });
    // libtest's JSON format: one event object per line.
    const events = out.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const VERDICTS = { ok: "pass", failed: "fail" };
    return new Map(events.filter((e) => e.type === "test" && Object.hasOwn(VERDICTS, e.event)).map((e) => [e.name, VERDICTS[e.event]]));
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
}

const VECTORS = "text/x-lexlean;facet=vectors";
// A vector's request is the test request `test <name>` (App.Export).
const TEST = "test ";

async function runGraphs(catalogPath, storeDir, workspaces) {
  const store = folderStore(storeDir);
  const catalog = readJson(catalogPath);
  const base = catalog.libraries?.[LANGUAGE];
  if (!base) throw new Error(`${catalogPath} names no ${LANGUAGE} library to link against`);
  const root = await openCatalog(catalogPath, store).rootFor(LANGUAGE);
  const toolchain = run(PORT, ["toolchain"]).trim();
  let bad = 0;
  for (const workspace of workspaces) {
    const graph = readJson(join(workspace, MODULES));
    const modules = storeCrates(graph, store);
    const linked = linkModules({ language: LANGUAGE, entry: graph.entry, modules, base }, store);
    const library = openModuleGraph(linked.label, store);
    console.log(`${graph.name}: ${modules.length} modules (${graph.crates.map((c) => c.name).join(", ")}) linked as ${linked.label}, ${linked.graph.unresolved.length} paths unresolved`);
    const bytes = container({
      name: graph.module, language: LANGUAGE, program: "program", defines: [programOf(graph.program)],
      structureJson: join(workspace, STRUCTURE), testList: graph.tests,
    });
    const request = new Uint8Array(Buffer.concat([Buffer.from(VECTORS + "\n"), bytes]));
    const started = Date.now();
    let answer;
    try {
      // Every test's body comes in the first round, with all it reaches; nothing of the program is in the unit.
      answer = Buffer.from(await root.answer(request, { library, preload: graph.tests.map((t) => t.body) }));
    } catch (error) {
      bad += 1;
      console.log(`${graph.name}: the guest trapped (${error.message})`);
      continue;
    }
    const got = new Map(vectorsOf(answer, graph.module).map((v) => [v.request.startsWith(TEST) ? v.request.slice(TEST.length) : v.request, v.response]));
    const native = nativeVerdicts(workspace, graph.entry, toolchain);
    let differs = 0;
    for (const { name } of graph.tests) {
      const response = got.get(name);
      const verdict = response?.split(" ")[0];
      const ok = verdict !== undefined && verdict === native.get(name);
      if (!ok) differs += 1;
      console.log(`  ${ok ? "same" : "DIFFERS"} ${name}: guest ${response ?? "(no answer)"}, rustc ${native.get(name) ?? "(no test)"}`);
    }
    bad += differs ? 1 : 0;
    console.log(`${graph.name}: ${graph.tests.length} tests on the guest from the module graph, ${differs} differ from rustc's (${Date.now() - started} ms)`);
  }
  process.exitCode = bad ? 1 : 0;
}

const [command, ...args] = process.argv.slice(2);
if (command === "embed" && args.length >= 1) embed(args[0], args[1]);
else if (command === "run" && args.length >= 2) {
  const [catalogPath, storeDir, ...named] = args;
  const workspaces = named.length ? named.map((w) => resolve(w))
    : readdirSync(here, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(here, d.name, MODULES))).map((d) => join(here, d.name));
  await runGraphs(catalogPath, storeDir, workspaces);
} else {
  console.error("usage: graph.mjs embed WORKSPACE [CORE_DUMPS] | graph.mjs run CATALOG STORE [WORKSPACE...]");
  process.exitCode = 2;
}
