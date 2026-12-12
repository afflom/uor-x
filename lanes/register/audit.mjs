// The lanes register: every construct of the lane rule language, each with its semantics and its proof of width
// independence, audited in both directions (docs/completeness.md L7).
//
//   node lanes/register/audit.mjs           audit, then write register/constructs.json and REGISTER.md
//   node lanes/register/audit.mjs --check   audit, and fail unless both files equal a fresh run (tools/verify.sh lanes)
//
// Structure comes from LexLean only: the semantic snapshot of lanes (`lexlean snapshot --all`, app/host/model.mjs),
// its linked IR read as data. No LexLean text is read here.
//
// Rows: one for every constructor of every inductive type the lanes modules declare (a structure is a record with no
// alternatives, so it has no rows). For each row, from the IR:
//   semantics    the match branch for the constructor in each meaning definition of its type (MEANING below) and the
//                definitions that branch calls; or, for a type whose meaning is where it is made (a fault, an
//                outcome), every definition that builds it. Every other definition with a branch for it is listed too.
//   width        the branches of Run::widthFree (an induction over Rule::Rule) that make it width-free: a rule
//                constructor's own branch, or for any other construct every branch whose Run::eval case reaches one
//                of its meaning definitions through the call graph; and the theorems those branches cite whose
//                statements reach them (cited theorems are followed through their own proofs).
// The vocabulary the rule language realises is named here, from its sources: prism's seven operators (docs/uor-answers.md
// section 2, ADR-026) and uor-foundation's 18 PrimitiveOps (PRIMITIVE_SOURCE). A PrimitiveOp no construct realises is an
// open row.
//
// The audit fails (exit 1), listing every finding, when: an inductive type of lanes has no MEANING entry or an entry
// names no type; a name here (definition, theorem, constructor) is not in the snapshot or has the wrong kind; a
// meaning definition has no branch for a constructor of its type, or a made-type constructor is built nowhere;
// Run::widthFree is not an induction over Rule::Rule whose branches are exactly its constructors; a construct is
// reached by no branch of Run::widthFree; a proof names something that is neither a declaration nor a binder; or a
// vocabulary entry is named twice or not at all.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { snapshot, WORKSPACE } from "../../app/host/model.mjs";
import { type as typeText } from "../../app/host/term.mjs";

export const MEMBER = "lanes";
export const REGISTER_JSON = fileURLToPath(new URL("constructs.json", import.meta.url));
export const REGISTER_MD = fileURLToPath(new URL("../REGISTER.md", import.meta.url));
const GENERATOR = "lanes/register/audit.mjs";

// What gives each type its meaning. `branches`: the definitions whose match on the type is its semantics; each must
// have a branch for every constructor. `made`: the type means where it is produced, so every constructor must be
// built by some definition.
export const MEANING = {
  "Rule::Rule": { branches: ["Run::eval"] },
  "Rule::Stmt": { branches: ["Lane::statement"] },
  "Rule::Term": { branches: ["Lane::terminate"] },
  "Rule::Unwind": { branches: ["Lane::unwindFrames"] },
  "Rule::Op1": { branches: ["Ops::unaryWord", "Ops::intUnary", "Ops::floatUnary"] },
  "Rule::Op2": { branches: ["Ops::intBinary", "Ops::floatBinary"] },
  "Rule::Op3": { branches: ["Lane::ternaryStep"] },
  "Rule::Ty": { branches: ["Ops::bitsOf", "Ops::wordBinary", "Lane::decodeValue", "Lane::encodeValue"] },
  "Rule::Operand": { branches: ["Lane::operand"] },
  "Rule::IndexMap": { branches: ["Run::pickWork"] },
  "Rule::Status": { branches: ["Lane::isRunning", "Lane::answer"] },
  "Rule::Cell": { branches: ["Run::laneWork", "Run::settleCell", "Run::resumeCell"] },
  "Rule::Value": { branches: ["Lane::wordOperand", "Lane::pointerOperand", "Lane::encodeValue"] },
  "Rule::Byte": { branches: ["Lane::decodeValue"] },
  "Rule::Outcome": { made: true },
  "Rule::Fault": { made: true },
  "Lane::Order": { branches: ["Lane::compareStep"] },
  "Run::Combine": { branches: ["Run::combineCells"] },
  "Run::Work": { branches: ["Run::applyBlock", "Run::finishOne"] },
  "Index::Index": { branches: ["Index::lookup"] },
};

// The theorem that every width computes what width 1 computes, by induction over the rule, and its corollary.
export const WIDTH_FREE = "Run::widthFree";
export const RUN_WIDTH_FREE = "Run::runWidthFree";
// The width-1 reference: Run::reference runs each lane's own block, found through an Index, and is proved equal to
// Run::eval at width 1. A construct only it reaches (the Index it looks blocks up in) is width-free through that theorem.
export const REFERENCE = "Run::reference";
export const REFERENCE_IS_EVAL = "Run::referenceIsEval";
const RULE = "Rule::Rule";

// Prism's seven operators (docs/uor-answers.md section 2, from uor-framework ADR-026) and the rule constructor that
// is each. The other rule constructors are leaves.
export const OPERATORS = {
  compose: "Rule::Rule.compose",
  parallel_compose: "Rule::Rule.parallel",
  partition_product: "Rule::Rule.product",
  partition_coproduct: "Rule::Rule.coproduct",
  fold_n: "Rule::Rule.foldN",
  tree_fold: "Rule::Rule.treeFold",
  first_admit: "Rule::Rule.firstAdmit",
};

// uor-foundation's PrimitiveOp, in its declaration order, each with the construct that realises it lane-wise (or
// none: an open row) and how the two agree.
export const PRIMITIVE_SOURCE = {
  crate: "uor-foundation 0.5.2",
  file: "src/enums.rs (enum PrimitiveOp)",
  sha256: "729dfd0af92185cd4140e09232accd62860f1e5d163a72c34aba9ee7af9cf423",
};
const UNSIGNED = "at an unsigned integer type";
export const PRIMITIVES = [
  { op: "neg", construct: "Rule::Op1.neg", agreement: `(-x) mod 2^n, ${UNSIGNED} or a signed one alike` },
  { op: "bnot", construct: "Rule::Op1.not", agreement: "(2^n - 1) xor x" },
  { op: "succ", construct: "Rule::Op1.succ", agreement: "(x + 1) mod 2^n, equal to prism's neg after bnot" },
  { op: "pred", construct: "Rule::Op1.pred", agreement: "(x + 2^n - 1) mod 2^n, equal to prism's bnot after neg" },
  { op: "add", construct: "Rule::Op2.add", agreement: "(x + y) mod 2^n" },
  { op: "sub", construct: "Rule::Op2.sub", agreement: "(x - y) mod 2^n" },
  { op: "mul", construct: "Rule::Op2.mul", agreement: "(x * y) mod 2^n" },
  { op: "xor", construct: "Rule::Op2.xor", agreement: "bitwise" },
  { op: "and", construct: "Rule::Op2.and", agreement: "bitwise" },
  { op: "or", construct: "Rule::Op2.or", agreement: "bitwise" },
  { op: "le", construct: "Rule::Op2.le", agreement: `0/1 word, ${UNSIGNED} (prism compares unsigned)` },
  { op: "lt", construct: "Rule::Op2.lt", agreement: `0/1 word, ${UNSIGNED}` },
  { op: "ge", construct: "Rule::Op2.ge", agreement: `0/1 word, ${UNSIGNED}` },
  { op: "gt", construct: "Rule::Op2.gt", agreement: `0/1 word, ${UNSIGNED}` },
  { op: "concat", construct: "Rule::Rule.product", agreement: "sequence concatenation: product joins its sides' channels in order (on fixed-width words prism's concat is a composition, not an element op)" },
  { op: "div", construct: "Rule::Op2.div", agreement: `${UNSIGNED} for b > 0; at b = 0 prism has a ShapeViolation, lanes all ones (RISC-V V)` },
  { op: "mod", construct: "Rule::Op2.rem", agreement: `${UNSIGNED} for b > 0; at b = 0 prism has a ShapeViolation, lanes a (RISC-V V)` },
  { op: "pow", construct: "Rule::Op2.pow", agreement: "base^exp mod 2^n by square-and-multiply over the exponent's n binary digits" },
];

// ---- the snapshot as data ----

/** Visit every object in an IR value, depth first, with the binders of the proof branches around it. */
function walk(node, visit, binders = []) {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit, binders);
    return;
  }
  if (node === null || typeof node !== "object") return;
  visit(node, binders);
  const inner = Array.isArray(node.binders) ? binders.concat(node.binders) : binders;
  for (const value of Object.values(node)) walk(value, visit, inner);
}

const qualified = (ref, here) => `${ref.module ?? here}::${ref.name}`;
const sorted = (items) => [...items].sort();

/** The snapshot of lanes read into declarations, constructors, branches, builds, calls and proofs. */
export function model(snap) {
  const own = snap.modules.filter((m) => !m.origin);
  const declarations = new Map();
  for (const m of snap.modules) for (const d of m.declarations) declarations.set(`${m.name}::${d.linked_ir.name}`, { module: m.name, kind: d.kind, ir: d.linked_ir, own: !m.origin });

  const types = new Map(); // "Module::Type" -> [{ key, name, fields }]
  for (const m of own)
    for (const d of m.declarations)
      if (d.kind === "inductive")
        types.set(`${m.name}::${d.linked_ir.name}`, d.linked_ir.constructors.map((c) => ({
          key: `${m.name}::${d.linked_ir.name}.${c.name}`, name: c.name, fields: c.fields.map(typeText),
        })));
  const constructors = new Set([...types.values()].flat().map((c) => c.key));
  const constructorOf = (ref, here) => {
    const key = qualified(ref, here);
    return constructors.has(key) ? key : null;
  };
  const declared = (ref, here) => {
    const key = qualified(ref, here);
    return declarations.has(key) ? key : null;
  };
  const callsIn = (term, here) => {
    const out = new Set();
    walk(term, (n) => { if (n.kind === "call") { const key = declared(n.function, here); if (key) out.add(key); } });
    return out;
  };

  // Every definition of lanes: its branches by constructor (with the calls in each branch), what it builds, what it calls.
  const definitions = new Map();
  for (const [key, d] of declarations) {
    if (!d.own || d.kind !== "definition") continue;
    const branches = new Map();
    const builds = new Set();
    walk(d.ir.body, (n) => {
      if (n.kind === "match")
        for (const b of n.branches) {
          const c = constructorOf(b.constructor, d.module);
          if (c && !branches.has(c)) branches.set(c, sorted(callsIn(b.body, d.module)));
        }
      if (n.kind === "constructor") { const c = constructorOf(n.constructor, d.module); if (c) builds.add(c); }
    });
    definitions.set(key, { module: d.module, branches, builds, calls: callsIn(d.ir.body, d.module) });
  }
  return { declarations, types, constructors, definitions, callsIn };
}

/** Every definition `from` reaches through the call graph, `from` included, without passing through `stop`. */
function reach(m, from, stop = new Set()) {
  const seen = new Set(stop);
  const stack = [...from];
  while (stack.length) {
    const key = stack.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    for (const next of m.definitions.get(key)?.calls ?? []) stack.push(next);
  }
  for (const key of stop) if (!from.includes(key)) seen.delete(key);
  return seen;
}

/** The declarations a proof names (simplify's definitions and the like), checked: a name is a declaration or a binder. */
function proofNames(m, theorem, findings) {
  const { module, ir } = m.declarations.get(theorem);
  const names = new Set();
  walk(ir.proof, (n, binders) => {
    for (const ref of n.definitions ?? []) {
      const key = qualified(ref, module);
      if (m.declarations.has(key)) names.add(key);
      else if (!binders.includes(ref.name)) findings.push(`${theorem}: its proof names ${ref.name}, neither a declaration nor a binder`);
    }
  });
  return names;
}

const theoremsIn = (m, names) => sorted([...names].filter((k) => m.declarations.get(k).kind === "theorem"));

// ---- the register ----

/** The register of `snap` (lanes' snapshot) and the audit's findings. */
export function generate(snap) {
  const m = model(snap);
  const findings = [];
  const need = (key, kind) => {
    const d = m.declarations.get(key);
    if (!d) findings.push(`${key}: not in the snapshot`);
    else if (d.kind !== kind) findings.push(`${key}: a ${d.kind}, not a ${kind}`);
    return d && d.kind === kind;
  };

  // Types: every inductive of lanes has a meaning, every meaning names an inductive of lanes.
  for (const t of m.types.keys()) if (!MEANING[t]) findings.push(`${t}: an inductive type of lanes with no MEANING entry`);
  for (const t of Object.keys(MEANING)) if (!m.types.has(t)) findings.push(`${t}: a MEANING entry for no inductive type of lanes`);

  // The width theorem: an induction over the rule whose branches are exactly its constructors.
  const widthBranches = new Map(); // rule constructor -> the theorems its branch cites
  const hypotheses = new Map(); // rule constructor -> the induction hypotheses its branch uses
  const cites = new Map(); // theorem -> the theorems its proof names
  const citedBy = (theorem) => {
    if (!cites.has(theorem)) cites.set(theorem, theoremsIn(m, proofNames(m, theorem, findings)));
    return cites.get(theorem);
  };
  const closure = (roots) => {
    const seen = new Set();
    const stack = [...roots];
    while (stack.length) {
      const t = stack.pop();
      if (seen.has(t)) continue;
      seen.add(t);
      stack.push(...citedBy(t));
    }
    return seen;
  };
  const ruleCtors = (m.types.get(RULE) ?? []).map((c) => c.key);
  if (need(WIDTH_FREE, "theorem")) {
    const { module, ir } = m.declarations.get(WIDTH_FREE);
    const proof = ir.proof;
    const scrutinee = ir.parameters.find((p) => p.name === proof.scrutinee);
    if (proof.kind !== "induction" || !scrutinee || scrutinee.type.kind !== "named" || qualified(scrutinee.type.member, module) !== RULE)
      findings.push(`${WIDTH_FREE}: not an induction over ${RULE}`);
    else
      for (const b of proof.branches) {
        const key = `${RULE}.${b.constructor}`;
        if (!m.constructors.has(key)) findings.push(`${WIDTH_FREE}: a branch for ${b.constructor}, no constructor of ${RULE}`);
        const names = new Set();
        const used = new Set();
        walk(b.proof, (n) => {
          for (const ref of n.definitions ?? []) {
            const k = qualified(ref, module);
            if (m.declarations.has(k)) names.add(k);
            else if (b.binders.includes(ref.name)) used.add(ref.name);
          }
        });
        widthBranches.set(key, theoremsIn(m, names));
        hypotheses.set(key, b.binders.filter((x) => used.has(x)));
      }
    for (const c of ruleCtors) if (!widthBranches.has(c)) findings.push(`${WIDTH_FREE}: no branch for ${c}`);
    citedBy(WIDTH_FREE); // checks every name its proof gives
    const meanings = MEANING[RULE]?.branches ?? [];
    const statement = m.callsIn(ir.statement, module);
    for (const d of meanings) if (!statement.has(d)) findings.push(`${WIDTH_FREE}: its statement does not name ${d}`);
  }
  if (need(RUN_WIDTH_FREE, "theorem") && !citedBy(RUN_WIDTH_FREE).includes(WIDTH_FREE)) findings.push(`${RUN_WIDTH_FREE}: does not cite ${WIDTH_FREE}`);

  // What each rule constructor's case of Run::eval reaches. A case that runs a rule again (compose's inner and outer)
  // is width-free by the induction's hypotheses, so the call graph is cut where it comes back to Run::eval.
  const evaluator = MEANING[RULE]?.branches?.[0];
  const evalBranches = m.definitions.get(evaluator)?.branches ?? new Map();
  const evalReach = new Map(ruleCtors.map((c) => [c, reach(m, (evalBranches.get(c) ?? []).filter((d) => d !== evaluator), new Set([evaluator]))]));
  // What each theorem's statement reaches.
  const statementReach = new Map();
  const reachOf = (theorem) => {
    if (!statementReach.has(theorem)) {
      const { module, ir } = m.declarations.get(theorem);
      statementReach.set(theorem, reach(m, m.callsIn(ir.statement, module)));
    }
    return statementReach.get(theorem);
  };

  // What the width-1 reference reaches, held to its theorem: the statement names it and Run::eval.
  let referenceReach = new Set();
  if (need(REFERENCE, "definition") && need(REFERENCE_IS_EVAL, "theorem")) {
    const { module, ir } = m.declarations.get(REFERENCE_IS_EVAL);
    const named = m.callsIn(ir.statement, module);
    for (const d of [REFERENCE, ...(MEANING[RULE]?.branches ?? [])]) if (!named.has(d)) findings.push(`${REFERENCE_IS_EVAL}: its statement does not name ${d}`);
    referenceReach = reach(m, [REFERENCE]);
  }

  const rows = [];
  const types = [];
  const order = Object.keys(MEANING);
  const ranked = [...m.types].sort(([a], [b]) => (order.includes(a) ? order.indexOf(a) : order.length) - (order.includes(b) ? order.indexOf(b) : order.length));
  for (const [t, ctors] of ranked) {
    const meaning = MEANING[t] ?? {};
    for (const d of meaning.branches ?? []) need(d, "definition");
    types.push({ type: t, meaning: meaning.made ? "made" : "branches", definitions: meaning.branches ?? [], constructors: ctors.length });
    for (const c of ctors) {
      const readers = sorted([...m.definitions].filter(([, d]) => d.branches.has(c.key)).map(([k]) => k));
      const builders = sorted([...m.definitions].filter(([, d]) => d.builds.has(c.key)).map(([k]) => k));
      const semantics = [];
      for (const d of meaning.branches ?? []) {
        const def = m.definitions.get(d);
        if (!def) continue;
        if (!def.branches.has(c.key)) findings.push(`${c.key}: no branch in ${d}, a meaning definition of ${t}`);
        else semantics.push({ definition: d, calls: def.branches.get(c.key) });
      }
      if (meaning.made && !builders.length) findings.push(`${c.key}: built by no definition, and ${t} means where it is made`);
      const meaningDefs = meaning.made ? builders : semantics.map((s) => s.definition);

      let branchesOf;
      if (t === RULE) branchesOf = widthBranches.has(c.key) ? [c.key] : [];
      else branchesOf = ruleCtors.filter((r) => meaningDefs.some((d) => evalReach.get(r).has(d)));
      const byReference = !branchesOf.length && meaningDefs.some((d) => referenceReach.has(d));
      if (!branchesOf.length && !byReference) findings.push(`${c.key}: reached by no branch of ${WIDTH_FREE}`);
      const lemmas = new Set();
      for (const r of branchesOf) for (const th of closure(widthBranches.get(r) ?? [])) if (t === RULE || meaningDefs.some((d) => reachOf(th).has(d))) lemmas.add(th);
      if (byReference) for (const th of closure([REFERENCE_IS_EVAL])) lemmas.add(th);
      const direct = byReference ? [REFERENCE_IS_EVAL] : sorted(new Set(branchesOf.flatMap((r) => widthBranches.get(r) ?? []).filter((th) => lemmas.has(th))));

      rows.push({
        id: c.key, type: t, constructor: c.name, fields: c.fields,
        operator: Object.keys(OPERATORS).find((o) => OPERATORS[o] === c.key) ?? null,
        primitives: PRIMITIVES.filter((p) => p.construct === c.key).map((p) => p.op),
        semantics, made: meaning.made ? builders : [],
        alsoBranchedBy: readers.filter((r) => !semantics.some((s) => s.definition === r)),
        width: { theorem: byReference ? REFERENCE_IS_EVAL : WIDTH_FREE, branches: branchesOf.map((r) => r.slice(`${RULE}.`.length)), lemmas: direct, through: sorted(lemmas) },
      });
    }
  }

  // The vocabulary: every name is a constructor, each operator and PrimitiveOp once.
  const seen = new Set();
  for (const [o, c] of Object.entries(OPERATORS)) {
    if (!m.constructors.has(c)) findings.push(`operator ${o}: ${c} is no constructor`);
    if (seen.has(c)) findings.push(`operator ${o}: ${c} is named twice`);
    seen.add(c);
  }
  const ops = new Set();
  for (const p of PRIMITIVES) {
    if (ops.has(p.op)) findings.push(`PrimitiveOp ${p.op}: listed twice`);
    ops.add(p.op);
    if (p.construct && !m.constructors.has(p.construct)) findings.push(`PrimitiveOp ${p.op}: ${p.construct} is no constructor`);
  }

  const sources = snap.modules.filter((x) => !x.origin).map((x) => ({ module: x.name, path: `${MEMBER}/${x.source.path}`, sha256: x.source.sha256 }));
  const register = {
    generator: GENERATOR, sources, primitiveSource: PRIMITIVE_SOURCE,
    widthFree: { theorem: WIDTH_FREE, corollary: RUN_WIDTH_FREE, branches: Object.fromEntries([...widthBranches].map(([k, v]) => [k.slice(`${RULE}.`.length), { cites: v, hypotheses: hypotheses.get(k) }])) },
    operators: Object.entries(OPERATORS).map(([operator, construct]) => ({ operator, construct })),
    primitives: PRIMITIVES, types, rows,
  };
  return { register, findings };
}

// ---- output ----

export const serialise = (register) => JSON.stringify(register, null, 1) + "\n";

const code = (s) => `\`${s}\``;
const list = (items) => (items.length ? items.map(code).join(", ") : "none");

/** REGISTER.md, from the register. */
export function markdown(r) {
  const out = [];
  const open = r.primitives.filter((p) => !p.construct);
  out.push("# The lanes register (the rule language's own constructs)", "");
  out.push(`Generated by ${code(`node ${r.generator}`)} from LexLean's snapshot of lanes; do not edit by hand. ${code(`node ${r.generator} --check`)} (run by ${code("sh tools/verify.sh lanes")}) fails when this file or ${code("lanes/register/constructs.json")} differs from a fresh run, or when the audit finds anything (docs/completeness.md L7).`, "");
  out.push("Every constructor of every inductive type of lanes is a row. Its semantics is the match branch for it in its type's meaning definitions, found in the linked IR (or, for a type that means where it is made, the definitions that build it). It is width-free by the branches of " + code(r.widthFree.theorem) + " (an induction over " + code(RULE) + "; " + code(r.widthFree.corollary) + " for every lane active) whose " + code("Run::eval") + " case reaches that semantics through the call graph, and by the theorems those branches cite whose statements reach it. The audit holds every name here to the snapshot, both ways.", "");
  out.push("| Source | SHA-256 |", "|---|---|");
  for (const s of r.sources) out.push(`| ${code(s.path)} | ${code(s.sha256)} |`);
  out.push(`| ${r.primitiveSource.crate}, ${code(r.primitiveSource.file)} | ${code(r.primitiveSource.sha256)} |`, "");
  out.push(`${r.rows.length} rows from ${r.types.length} types. Prism's seven operators are all realised; of uor-foundation's ${r.primitives.length} PrimitiveOps, ${open.length === 0 ? "all are realised" : `${r.primitives.length - open.length} are realised and ${open.length} are open (${open.map((p) => p.op).join(", ")})`}.`, "");

  out.push("## Prism's seven operators", "", "| Operator | Construct |", "|---|---|");
  for (const o of r.operators) out.push(`| ${code(o.operator)} | ${code(o.construct)} |`);
  out.push("", "## uor-foundation's PrimitiveOps", "", "| PrimitiveOp | Construct | Agreement |", "|---|---|---|");
  for (const p of r.primitives) out.push(`| ${code(p.op)} | ${p.construct ? code(p.construct) : "open"} | ${p.agreement} |`);
  out.push("", `## ${code(r.widthFree.theorem)}`, "", "| Branch | Cites | Induction hypotheses |", "|---|---|---|");
  for (const [b, v] of Object.entries(r.widthFree.branches)) out.push(`| ${code(b)} | ${list(v.cites)} | ${v.hypotheses.length ? v.hypotheses.map(code).join(", ") : "none"} |`);

  for (const t of r.types) {
    out.push("", `## ${code(t.type)}`, "");
    const rows = r.rows.filter((x) => x.type === t.type);
    const through = sorted(new Set(rows.flatMap((x) => x.width.through.filter((th) => !x.width.lemmas.includes(th)))));
    out.push(t.meaning === "made" ? "Means where it is made: each constructor is built by the definitions listed." : `Meaning: ${list(t.definitions)}.`);
    out.push(through.length ? `The lemmas below rest on ${list(through)}: the theorems they cite, directly or through each other${t.type === RULE ? "" : ", whose statements reach this type's semantics"}.` : "", "");
    out.push("| Constructor | Fields | Realises | Semantics | Also branched on by | Width-free by |", "|---|---|---|---|---|---|");
    for (const row of rows) {
      const realises = [row.operator, ...row.primitives].filter(Boolean);
      const semantics = row.semantics.length
        ? row.semantics.map((s) => `${code(s.definition)}${s.calls.length ? ` → ${list(s.calls)}` : ""}`).join("; ")
        : `built by ${list(row.made)}`;
      const width = row.width.branches.length ? `${code(row.width.theorem)} (${row.width.branches.join(", ")})${row.width.lemmas.length ? ` by ${list(row.width.lemmas)}` : ""}` : `${code(row.width.theorem)} (the width-1 reference, equal to \`Run::eval\` at width 1)`;
      out.push(`| ${code(row.constructor)} | ${row.fields.length ? row.fields.map(code).join(" ") : ""} | ${realises.length ? list(realises) : ""} | ${semantics} | ${list(row.alsoBranchedBy)} | ${width} |`);
    }
  }
  return out.join("\n") + "\n";
}

function main() {
  const check = process.argv.includes("--check");
  const { register, findings } = generate(snapshot(MEMBER));
  if (findings.length) {
    console.error(findings.join("\n"));
    console.error(`the lanes register: ${findings.length} findings`);
    process.exit(1);
  }
  const files = [[REGISTER_JSON, serialise(register)], [REGISTER_MD, markdown(register)]];
  if (check) {
    const stale = files.filter(([path, text]) => { try { return readFileSync(path, "utf8") !== text; } catch { return true; } });
    if (stale.length) {
      console.error(`${stale.map(([p]) => p.slice(WORKSPACE.length)).join(", ")}: stale; run node ${GENERATOR}`);
      process.exit(1);
    }
    console.log(`the lanes register: ${register.rows.length} rows, audited, fresh`);
    return;
  }
  for (const [path, text] of files) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  console.log(`the lanes register: ${register.rows.length} rows, audited, written`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
