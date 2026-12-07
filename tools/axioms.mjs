// Set the axiom policies of a proof scope's declarations from LexLean's own structured outputs:
//   node tools/axioms.mjs MEMBER SCOPE.toml VERDICT.json TRIED.json
//
// VERDICT.json is `lexlean --diagnostic-format json verify`'s command result, every diagnostic of it an LLV7005 (a
// declaration whose observed axioms differ from its exact policy). Only the structured fields of a diagnostic are
// read: its code and its primary span. The observed set is not in a structured field of a failed verification (it
// is written only into the attestation of one that passes), so it is found by verifying: each round gives every
// rejected declaration the next policy it has not been refused, and LexLean accepts the one that is its observed set.
//
// Every policy is a set of Lean's standard axioms, as prism-code names them (`STANDARD_AXIOMS`, the axioms its own
// kernel path admits). A declaration observes every axiom its references observe (Lean's axiom collection is
// transitive), so the sets that include its references' are tried first; among them, the sets more declarations
// of the scope already hold come first. A declaration's references are LexLean's (the build's declaration
// records), and a reference not rejected this round observes its policy exactly.
//
// The policy is written into the source LexLean read, at the declaration's span. A diagnostic's span is matched
// to a declaration through the build's source maps: LexLean maps each semantic declaration's generated Lean to its
// source range, in declaration order (the order of the build's declaration records), which is how it gives the
// span itself. The policy is the declaration's last member, as tools/gen_codecs.py and js/authoring write it:
// `, axioms: [..]` before the closing brace of a declaration on one line, `,\n  axioms: [..]` before the
// closing line of one on several. The bytes the current policy (the snapshot's) occupies there are computed and
// compared, never searched for: a declaration whose policy is written otherwise is named and left.
//
// TRIED.json (created when absent) keeps the policies each declaration was refused in earlier rounds. Prints how
// many policies it set; exits 1 when it set none, or left one it could not set (another member's, or written
// otherwise), or when VERDICT.json holds no diagnostic or one that is not an LLV7005 (and then sets nothing).
//
// LexLean computes every declaration's observed set in the verification that refuses it (its verify/mod.rs policy
// stage builds the same `declarations` rows the attestation of a passing one carries), but returns only the
// diagnostics. Were those rows in the failed command result, one round would set every policy and nothing here
// would be tried.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS = dirname(fileURLToPath(import.meta.url));
const { journey } = await import(join(TOOLS, "..", "app", "host", "prism.mjs"));
const { STANDARD_AXIOMS } = await journey("prove-core.mjs");

const POLICY_CODE = "LLV7005";
const MEMBER = "axioms";
const enc = new TextEncoder();
const dec = new TextDecoder();

/** `lexlean ARGS` in a member's scope, through tools/lx.sh (which locks it first): the parsed JSON it prints. */
export function lexlean(member, scope, args) {
  const out = execFileSync("sh", [join(TOOLS, "lx.sh"), member, "--project", scope, ...args], { maxBuffer: Infinity, stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(dec.decode(out));
}

const key = (axioms) => JSON.stringify([...axioms].sort());
const spanKey = (path, start, end) => JSON.stringify([path, start, end]);

/** Every subset of `names`, each sorted. */
function subsets(names) {
  return names.reduce((sets, name) => sets.concat(sets.map((set) => [...set, name])), [[]]).map((set) => set.sort());
}

/**
 * Every declaration of the scope's build: `{ name, lean, path, start, end, policy, references }`, keyed by its
 * full Lean name, and the same rows keyed by their source span.
 */
export function declarations(root, build, snapshot) {
  const manifest = JSON.parse(readFileSync(join(root, build, "manifest.json"), "utf8"));
  const leanOf = new Map(manifest.modules.map((m) => [m.module, m.lean_module]));
  const read = (kind) => new Map(manifest.outputs.filter((o) => o.kind === kind).map((o) => {
    const document = JSON.parse(readFileSync(join(root, build, o.path), "utf8"));
    return [document.module, document];
  }));
  const maps = read("map"), records = read("declarations");
  const snapshotOf = new Map(snapshot.modules.map((m) => [m.lean_module, m]));
  const byName = new Map(), bySpan = new Map();
  for (const module of manifest.modules) {
    const lean = module.lean_module, map = maps.get(module.module), record = records.get(module.module);
    const semantic = snapshotOf.get(lean).linked_ir.semantic.declarations;
    const leanArtifacts = new Set(map.artifacts.filter((a) => a.kind === "lean").map((a) => a.id));
    const kinds = new Map(map.nodes.map((n) => [n.id, n.kind]));
    const ranges = map.mappings.filter((m) => leanArtifacts.has(m.artifact) && kinds.get(m.node) === "semantic-declaration");
    const path = map.sources[0].path;
    if (ranges.length !== record.declarations.length || semantic.length !== record.declarations.length
        || record.declarations.some((d, i) => d.name !== semantic[i].name)) {
      throw new Error(`${lean}: the build's declaration records, source map and the snapshot disagree`);
    }
    record.declarations.forEach((d, i) => {
      const row = {
        name: `${lean}.${d.name}`, lean, path, start: ranges[i].src_start, end: ranges[i].src_end,
        policy: semantic[i][MEMBER] ?? [],
        references: d.references.map((r) => `${r.module ? leanOf.get(r.module) : lean}.${r.name}`),
      };
      byName.set(row.name, row);
      bySpan.set(spanKey(path, row.start, row.end), row);
    });
  }
  return { byName, bySpan, own: new Set(snapshot.modules.filter((m) => !("origin" in m)).map((m) => m.lean_module)) };
}

/** The policy `row` is to be given next: the first candidate not refused it, in the order the header states. */
function nextPolicy(row, guess, tried, held) {
  const covered = new Set(row.references.flatMap((r) => guess(r) ?? []));
  const includes = (set) => [...covered].every((a) => set.includes(a));
  const candidates = subsets([...STANDARD_AXIOMS]).filter((set) => !tried.has(key(set)));
  candidates.sort((a, b) => (includes(b) - includes(a)) || ((held.get(key(b)) ?? 0) - (held.get(key(a)) ?? 0))
    || (a.length - b.length) || key(a).localeCompare(key(b)));
  return candidates[0] ?? null;
}

/** The source bytes with `row`'s policy field (as the snapshot states it) replaced by `policy`'s. */
export function withPolicy(bytes, row, oneLine, policy) {
  const separator = oneLine ? ", " : ",\n  ";
  const closing = enc.encode(oneLine ? "}" : "\n}");
  const field = (axioms) => enc.encode(axioms.length ? `${separator}${MEMBER}: [${axioms.join(", ")}]` : "");
  const before = field(row.policy);
  const closeAt = row.end - closing.length, fieldAt = closeAt - before.length;
  const same = (at, expected) => expected.every((b, i) => bytes[at + i] === b);
  if (!same(closeAt, closing) || !same(fieldAt, before)) return null;
  const after = field(policy);
  const out = new Uint8Array(bytes.length - before.length + after.length);
  out.set(bytes.subarray(0, fieldAt), 0);
  out.set(after, fieldAt);
  out.set(bytes.subarray(closeAt), fieldAt + after.length);
  return out;
}

function main(member, scope, verdictPath, triedPath) {
  const root = dirname(join(TOOLS, "..", member, scope));
  const verdict = JSON.parse(readFileSync(verdictPath, "utf8"));
  if (!verdict.diagnostics.length || verdict.diagnostics.some((d) => d.code !== POLICY_CODE)) {
    console.log(`LexLean refused more than axiom policies (${POLICY_CODE}): nothing to set`);
    return 1;
  }
  const rejected = verdict.diagnostics;
  const built = lexlean(member, scope, ["--diagnostic-format", "json", "build"]);
  const snapshot = lexlean(member, scope, ["snapshot"]);
  const { byName, bySpan, own } = declarations(root, built.artifacts[0], snapshot);

  const found = [];
  let refused = 0;
  for (const d of rejected) {
    const p = d.primary, row = p && bySpan.get(spanKey(p.path, p.byte_start, p.byte_end));
    if (!row) { console.log("not a declaration's span:", JSON.stringify(p)); refused++; continue; }
    if (!own.has(row.lean)) {
      console.log("another member's policy:", row.name, "at", row.path); refused++; continue;
    }
    found.push({ row, oneLine: p.line_start === p.line_end });
  }

  const tried = existsSync(triedPath) ? JSON.parse(readFileSync(triedPath, "utf8")) : {};
  const rejectedNames = new Set(found.map((f) => f.row.name));
  for (const { row } of found) tried[row.name] = [...new Set([...(tried[row.name] ?? []), key(row.policy)])];
  const held = new Map();
  for (const row of byName.values()) if (!rejectedNames.has(row.name)) held.set(key(row.policy), (held.get(key(row.policy)) ?? 0) + 1);

  // A rejected declaration's policy is chosen after those of the rejected declarations it references.
  const chosen = new Map();
  const guess = (name) => (rejectedNames.has(name) ? chosen.get(name) ?? choose(byName.get(name)) : byName.get(name)?.policy);
  const visiting = new Set();
  function choose(row) {
    if (chosen.has(row.name)) return chosen.get(row.name);
    if (visiting.has(row.name)) return null;  // a recursive group: its members' policies are not yet chosen
    visiting.add(row.name);
    const policy = nextPolicy(row, guess, new Set(tried[row.name]), held);
    visiting.delete(row.name);
    chosen.set(row.name, policy);
    return policy;
  }

  // The last declaration of each file first, so every span LexLean gave still holds when it is edited.
  found.sort((a, b) => a.row.path.localeCompare(b.row.path) || b.row.start - a.row.start);
  const files = new Map();
  let set = 0;
  for (const { row, oneLine } of found) {
    const policy = choose(row);
    if (!policy) { console.log(`${row.name}: LexLean refused every set of ${STANDARD_AXIOMS.join(", ")}`); refused++; continue; }
    const file = join(root, row.path);
    const bytes = files.get(file) ?? new Uint8Array(readFileSync(file));
    const edited = withPolicy(bytes, row, oneLine, policy);
    if (!edited) { console.log(`${row.name}: its policy is not its last member as tools/axioms.mjs writes it; set it by hand`); refused++; continue; }
    files.set(file, edited);
    set++;
  }
  for (const [file, bytes] of files) writeFileSync(file, bytes);
  writeFileSync(triedPath, JSON.stringify(tried));
  console.log("set", set, "axiom policies");
  return set > 0 && refused === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(...process.argv.slice(2));
