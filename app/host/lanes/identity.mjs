// Byte identity at every width (docs/completeness.md W7): every rule, run on every backend this host has, at every
// width a strip can take, gives the same bytes. Any difference fails.
//
// The widths tried come from the operand length n, never from a list: 1, every power of two up to n and its two
// neighbours (so both aligned runs and tails of every size meet the reduction tree), n itself, and each backend's own
// width (its default take). Run as a tool:
//   node lanes/identity.mjs [backend...]     (all backends by default; exits 1 on any difference)
import { blake3 } from "prism-code";
import { BITS_PER_BYTE, columnBytes, elementBits, elementBytes, checkRule } from "./rule.mjs";
import { CORPUS } from "./corpus.mjs";
import { closeBackends, openBackends } from "./width.mjs";

/** Compare two runs' outputs: the verdict and the first differing column, if any. */
export function compareOutputs(rule, ours, theirs) {
  for (const column of rule.outputs) {
    const a = ours.get(column);
    const b = theirs.get(column);
    if (!a || !b || a.length !== b.length || a.some((byte, i) => byte !== b[i])) return { verdict: "differ", column };
  }
  return { verdict: "agree" };
}

/** The strip sizes tried for n elements: 1, each power of two up to n with its neighbours, and n. */
export function widthsFor(n) {
  const widths = new Set([1, n]);
  for (let w = 1; w <= n; w *= 2) for (const v of [w - 1, w, w + 1]) if (v >= 1 && v <= n) widths.add(v);
  return [...widths].sort((a, b) => a - b);
}

/**
 * Operand columns for `rule` with n elements each, drawn from BLAKE3's extendable output keyed by the rule's column
 * name, so every run of every backend reads the same bytes and no seed is chosen. `special` values (a type's corner
 * cases, as the corpus gives them) are laid in first, so they meet every op.
 */
export function operandsFor(rule, n, special = {}) {
  const operands = new Map();
  for (const { column, type } of rule.inputs) {
    const bits = elementBits(type);
    const bytesPer = elementBytes(type);
    const stream = blake3(new TextEncoder().encode(`${column}:${n}`), n * bytesPer);
    const mask = (1n << BigInt(bits)) - 1n;
    const values = [];
    for (let i = 0; i < n; i++) {
      let v = 0n;
      for (let b = bytesPer - 1; b >= 0; b--) v = (v << BigInt(BITS_PER_BYTE)) | BigInt(stream[i * bytesPer + b]);
      values.push(v & mask);
    }
    (special[column] ?? []).forEach((value, i) => i < n && (values[i] = BigInt(value) & mask));
    operands.set(column, columnBytes(type, values));
  }
  return operands;
}

/**
 * Run every case of `corpus` ({ name, rule, lengths: [n], special }) on every backend at every width for its n.
 * Gives { runs, failures: [{ case, n, backend, take, column | error }] }. The first backend's run at width 1 is the
 * baseline; with `reference` (the model at width 1) it is the baseline instead, and every backend is held to it.
 */
export async function checkIdentity(backends, corpus = CORPUS, { reference = null, told = () => {} } = {}) {
  const failures = [];
  let runs = 0;
  for (const { name, rule, lengths, special } of corpus) {
    checkRule(rule);
    for (const n of lengths) {
      const operands = operandsFor(rule, n, special);
      let baseline = reference ? await reference.run(rule, operands) : null;
      for (const backend of backends) {
        for (const width of [...widthsFor(n), null]) {
          const take = width === null ? undefined : (remaining) => Math.min(width, remaining);
          let outputs;
          try {
            outputs = await backend.run(rule, operands, take ? { take } : {});
          } catch (error) {
            failures.push({ case: name, n, backend: backend.name, take: width ?? "host", error: error.message });
            continue;
          }
          runs += 1;
          if (!baseline) baseline = outputs;
          const { verdict, column } = compareOutputs(rule, outputs, baseline);
          if (verdict !== "agree") failures.push({ case: name, n, backend: backend.name, take: width ?? "host", column });
        }
      }
      told({ case: name, n, failures: failures.length, runs });
    }
  }
  return { runs, failures };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const names = process.argv.slice(2);
  const { backends, missing } = await openBackends(names.length ? names : undefined);
  for (const { name, reason } of missing) console.log(`${name}: absent (${reason})`);
  for (const { name, vectorBytes, source } of backends) console.log(`${name}: ${vectorBytes} bytes per vector (${source})`);
  try {
    const { runs, failures } = await checkIdentity(backends, CORPUS, { told: ({ case: c, n, runs }) => console.log(`  ${c} n=${n}: ${runs} runs so far`) });
    for (const f of failures) console.log(`DIFFER ${JSON.stringify(f)}`);
    console.log(`${runs} runs, ${failures.length} failures`);
    process.exitCode = failures.length ? 1 : 0;
  } finally {
    await closeBackends(backends);
  }
}
