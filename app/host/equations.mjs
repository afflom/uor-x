#!/usr/bin/env node
// A workspace member's equation checks, evaluated on uor-x's evaluator guest: node equations.mjs MEMBER STORE_DIR
//
// A fact that only computes (a closed equation, proved by `reflexivity{}` or `decide{}`) is not left to Lean's kernel,
// whose reduction is not uor-x's runtime: it is a theorem of an equation module, MEMBER/equations/**/*.lex.tex, which
// MEMBER/equations.lexlean.toml (tools/project.py --equations) reads beside the member's src/. LexLean checks that
// scope (types, elaboration, linked IR); nothing kernel-verifies it. This evaluates it on Verdant's runtime instead.
//
// The theorems come from LexLean's semantic snapshot of the scope (host/model.mjs), never from source text. A
// theorem's statement is an equation, or a conjunction of equations, of closed terms; anything else is refused by
// name. Each theorem becomes a κ-root (host/kappa.mjs storeModel) of a module of its own, beside the theorem's module
// and reading what it reads, whose session's initial state is the list of its equations' sides, each a pair. The root's
// objects are the definitions the sides reach, stored by κ as the language roots' are, so objects that roots share
// are stored once. The root folds no call at link (`fold: false`): every call runs on the guest. Its state is read
// from a fresh session on the pinned evaluator guest (app/guest, hologram:guest/core-wasm@3); a state is a pure
// function of its root, so it is kept by κ under the root, and a theorem whose root is unchanged is not run again.
//
// The state's bytes (app/guest/src/state.rs) write each distinct value once, so an equation holds exactly when its
// two sides are written at one position: the guest's own equality of values. Every equation whose sides differ is
// listed with both values (host/term.mjs value), and the command exits 1.
import { kappa } from "prism-code";
import { openRoot, programOf, storeModel } from "./kappa.mjs";
import { snapshot } from "./model.mjs";
import { value } from "./term.mjs";
import { folderStore } from "./verdant.mjs";

/** A member's equation scope: its source root and scope file, as tools/project.py --equations writes them. */
export const EQUATIONS = "equations";
export const SCOPE = `${EQUATIONS}.lexlean.toml`;
// The proofs that say a statement holds by computing it, which is what the guest does.
const COMPUTED = new Set(["reflexivity", "decide"]);

// The state's bytes, as app/guest/src/state.rs writes them: the magic, the SHA-256 of the program, the number of
// values, then each value by its kind.
// A number's magnitude is its bytes, least significant first; every count is LEB128, seven bits a byte and the top
// bit saying another follows. The program's digest is SHA-256's, 256 bits (FIPS 180-4).
const STATE_MAGIC = new TextEncoder().encode("UXS1");
const BYTE = BigInt(8 * Uint8Array.BYTES_PER_ELEMENT);
const SHA256_BYTES = 256 / Number(BYTE);
const KIND = Object.freeze({ number: 0, bytes: 1, string: 2, truth: 3, unit: 4, constructor: 5, record: 6 });
const LEB_BITS = BYTE - 1n;
const LEB_MORE = 1 << Number(LEB_BITS);

/** The values a session's state holds (state.rs), each as host/term.mjs `value` reads them, named by `encoded`'s tables. */
export function stateValues(bytes, encoded) {
  if (STATE_MAGIC.some((b, i) => bytes[i] !== b)) throw new Error("the guest's state is not a uor-x state");
  let at = STATE_MAGIC.length + SHA256_BYTES;
  const leb = () => {
    let n = 0n, shift = 0n, b;
    do { b = bytes[at++]; n |= BigInt(b & (LEB_MORE - 1)) << shift; shift += LEB_BITS; } while (b & LEB_MORE);
    return n;
  };
  const count = () => Number(leb());
  const take = (n) => { const out = bytes.subarray(at, at + n); at += n; return out; };
  const values = [];
  const positions = [];
  for (let i = 0, n = count(); i < n; i += 1) {
    const kind = bytes[at++];
    switch (kind) {
      case KIND.number: {
        const negative = bytes[at++] === 1;
        const magnitude = take(count()).reduceRight((m, b) => (m << BYTE) | BigInt(b), 0n);
        values.push(negative ? -magnitude : magnitude);
        positions.push([]);
        break;
      }
      case KIND.bytes: values.push(new Uint8Array(take(count()))); positions.push([]); break;
      case KIND.string: values.push(new TextDecoder().decode(take(count()))); positions.push([]); break;
      case KIND.truth: values.push(bytes[at++] === 1); positions.push([]); break;
      case KIND.unit: values.push(null); positions.push([]); break;
      case KIND.constructor: {
        const tag = count();
        const parts = Array.from({ length: count() }, count);
        values.push({ c: encoded.constructors[tag], a: parts.map((p) => values[p]) });
        positions.push(parts);
        break;
      }
      case KIND.record: {
        const fields = Array.from({ length: count() }, () => [encoded.fields[count()], count()]);
        values.push({ fields: Object.fromEntries(fields.map(([f, p]) => [f, values[p]])) });
        positions.push(fields.map(([, p]) => p));
        break;
      }
      default: throw new Error(`the guest's state holds a value of kind ${kind}`);
    }
  }
  return { values, positions };
}

/** The equations a statement states, as [{ left, right }], or the kind of the first part that is not one. */
function equationsOf(statement) {
  if (statement.kind === "eq") return { equations: [{ left: statement.left, right: statement.right }] };
  if (statement.kind === "prop_and") {
    const left = equationsOf(statement.left), right = equationsOf(statement.right);
    return left.refused ? left : right.refused ? right : { equations: [...left.equations, ...right.equations] };
  }
  return { refused: statement.kind };
}

/** Every theorem of the scope's equation modules: [{ module, name, equations }] or [{ module, name, refused }]. */
export function theoremsOf(model) {
  const out = [];
  for (const m of model.modules.filter((m) => !m.origin && m.source.path.split("/")[0] === EQUATIONS)) {
    for (const d of m.semantic.declarations) {
      if (d.kind === "definition") continue;
      const at = { module: m.name, name: d.name };
      if (d.kind !== "theorem") out.push({ ...at, refused: `a ${d.kind} is not an equation; an equation module holds theorems` });
      else if (d.parameters.length) out.push({ ...at, refused: `it has parameters (${d.parameters.map((p) => p.name).join(", ")}); an equation check is closed` });
      else if (!COMPUTED.has(d.proof.kind)) out.push({ ...at, refused: `its proof is ${d.proof.kind}, not a computation (${[...COMPUTED].join(" or ")}); a proof by reasoning stays kernel-verified in src/` });
      else {
        const { equations, refused } = equationsOf(d.statement);
        out.push(refused ? { ...at, refused: `its statement is a ${refused}, not an equation; an equation check states equations (=), joined by /\\` } : { ...at, equations });
      }
    }
  }
  return out;
}

// The definitions of a theorem's own module (names no LexLean declaration can have, so none of the module it reads
// is hidden by them): the session's initial state, holding the sides, its step and entry, and its application.
const SIDES = "sides-initial";
const STEP = "sides-step";
const RUN = "sides-run";
const APPLICATION = "sides-application";

/** The module of theorem `t` of module `m`: it imports `m` and nothing else, so its sides read names as `m` does. */
function sidesModule(m, t) {
  const name = `${m.name}.${t.name}`;
  const lean = `${m.lean_module}.${t.name}`;
  const state = { kind: "named", member: { module: name, name: "Sides" }, arguments: [] };
  const bytes = { kind: "bytes" };
  const list = (items, element) => items.reduceRight((tail, head) => ({ kind: "cons", head, tail }), { kind: "nil", element });
  const pairs = t.equations.map((e) => ({ kind: "pair", left: e.left, right: e.right }));
  const declarations = [
    { kind: "definition", name: SIDES, parameters: [], result: state, body: list(pairs, state) },
    {
      kind: "definition", name: STEP, parameters: [{ name: "state", type: state }, { name: "request", type: bytes }],
      result: { kind: "product", left: state, right: bytes },
      body: { kind: "pair", left: { kind: "var", name: "state" }, right: { kind: "var", name: "request" } },
    },
    { kind: "definition", name: RUN, parameters: [{ name: "request", type: bytes }], result: bytes, body: { kind: "var", name: "request" } },
    {
      kind: "definition", name: APPLICATION, parameters: [], result: { kind: "named", member: { name: "TextApplication" }, arguments: [] },
      body: {
        kind: "record", type: { name: "TextApplication" }, fields: [
          { field: "entryRoot", value: { kind: "string", value: `${lean}.${RUN}` } },
          { field: "libraryRoots", value: list([STEP, SIDES].map((n) => ({ kind: "string", value: `${lean}.${n}` })), { kind: "string" }) },
          { field: "acceptanceVectors", value: list([], { kind: "named", member: { name: "AcceptanceVector" }, arguments: [] }) },
        ],
      },
    },
  ];
  return { name, lean_module: lean, imports: [m.name], semantic: { declarations } };
}

const isApplication = (d) => d.kind === "definition" && d.result?.kind === "named" && d.result.member.name === "TextApplication";

/**
 * Evaluate every theorem of `model` (the equation scope's snapshot) on the guest, with objects and states kept in
 * `store`. Returns [{ module, name, refused } | { module, name, trapped } | { module, name, root, results }], `results`
 * one { holds, left, right } per equation, `left` and `right` printed only when it does not hold.
 */
export async function checkEquations(model, store) {
  // A theorem's module is the one text application of its snapshot: the model's own are left out (a side that names
  // one is refused, as LexLean names it).
  const modules = model.modules.map((m) => ({ ...m, semantic: { ...m.semantic, declarations: m.semantic.declarations.filter((d) => !isApplication(d)) } }));
  const byName = new Map(modules.map((m) => [m.name, m]));
  const out = [];
  for (const t of theoremsOf(model)) {
    if (t.refused) { out.push(t); continue; }
    const own = sidesModule(byName.get(t.module), t);
    if (byName.has(own.name)) { out.push({ ...t, refused: `the model has a module ${own.name}, the name its check takes` }); continue; }
    let root;
    try {
      root = storeModel({ ...model, modules: [...modules, own] }, store, { name: `${t.module}::${t.name}`, fold: false }).root;
    } catch (error) {
      out.push({ ...t, refused: `it does not link: ${error.message}` });
      continue;
    }
    const key = kappa(new TextEncoder().encode(`uor-x/equation-state/1\n${root}`));
    let state = store.bound(key) && store.get(store.bound(key));
    if (!state || kappa(state) !== store.bound(key)) {
      try {
        state = (await (await openRoot(root, store)).open()).state();
      } catch (error) {
        out.push({ ...t, root, trapped: error.message });
        continue;
      }
      store.bind(key, store.put(state));
    }
    // The state is the list of pairs, last; each pair's two positions are its sides.
    const layout = stateValues(state, { constructors: {}, fields: {} });
    const pairsOf = (p) => (layout.positions[p].length ? [layout.positions[p][0], ...pairsOf(layout.positions[p][1])] : []);
    const sides = pairsOf(layout.values.length - 1).map((p) => layout.positions[p]);
    const holds = sides.map(([l, r]) => l === r);
    // Values are named (constructors, fields) by the program's tables only when one is printed.
    let named = null;
    const results = sides.map(([l, r], i) => {
      if (holds[i]) return { holds: true };
      named ??= stateValues(state, programOf(root, store).encoded);
      return { holds: false, left: value(named.values[l]), right: value(named.values[r]) };
    });
    out.push({ ...t, root, results });
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [member, storeDir] = process.argv.slice(2);
  const results = await checkEquations(snapshot(member, SCOPE), folderStore(storeDir));
  let failed = 0, equations = 0;
  for (const r of results) {
    const at = `${r.module}::${r.name}`;
    if (r.refused) { failed += 1; console.log(`REFUSED ${at}: ${r.refused}`); continue; }
    if (r.trapped) { failed += 1; console.log(`TRAPS ${at}: the guest trapped: ${r.trapped}`); continue; }
    equations += r.results.length;
    const wrong = r.results.map((x, i) => ({ ...x, i })).filter((x) => !x.holds);
    if (!wrong.length) continue;
    failed += 1;
    for (const w of wrong) {
      const which = r.results.length > 1 ? ` (equation ${w.i + 1} of ${r.results.length})` : "";
      console.log(`DIFFERS ${at}${which}\n  left:  ${w.left}\n  right: ${w.right}`);
    }
  }
  console.log(`${member} ${SCOPE}: ${results.length - failed} of ${results.length} theorems hold on the guest (${equations} equations evaluated)`);
  process.exitCode = failed ? 1 : 0;
}
