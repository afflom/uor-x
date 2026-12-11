// The native backend: the CPU's own vectors (AVX-512, AVX2, SSE2, NEON, SVE, RVV), through the Rust binary
// `uorx-lanes` in ./native. The binary reads its width from the CPU at run time and runs a rule by strip-mining; its
// hot loops are compiled for each instruction level (AVX-512, AVX2, SVE; the baseline elsewhere, RVV included until
// stable Rust enables the "v" target feature) and the widest one the CPU has is picked when it starts.
//
// The crate is built on demand (cargo build --release, into ./native/target or $UORX_LANES_TARGET); cargo's own
// cache makes a second build a no-op. A host without cargo and without a built binary lacks this backend: openNative
// resolves to null.
//
// The wire format (both directions are frames: a little-endian u64 byte length, then that many bytes):
//   `uorx-lanes width`  prints {"vectorBytes", "source", "l1dBytes", "words"} as JSON on stdout.
//   `uorx-lanes run`    stdin:  frame 1   the rule as ruleBytes(rule) (canonical JSON; BigInts as {"integer": "<decimal>"})
//                               frame 2   canonical JSON {"lengths": {column: elements}, "take": T}
//                               frames 3… each input column's canonical bytes, in rule.inputs order
//                       stdout: one frame per output column's canonical bytes, in rule.outputs order
//   T is null (the host's own width), a strip size k, a list of sizes taken in turn (cycling, restarted per
//   statement), or {"statements": [[sizes…], …]}: every statement's strips in full. A take function given to run()
//   is asked ahead of time for every statement's strips and sent in that last form.
// A failed run exits non-zero with its reason on stderr; run() rejects with that reason.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson } from "prism-code";
import { checkRule, elementBytes, ruleBytes, strips } from "./rule.mjs";

const CRATE = fileURLToPath(new URL("./native/", import.meta.url));
const TARGET = process.env.UORX_LANES_TARGET ?? join(CRATE, "target");
const BINARY = join(TARGET, "release", process.platform === "win32" ? "uorx-lanes.exe" : "uorx-lanes");
const LENGTH_BYTES = BigUint64Array.BYTES_PER_ELEMENT;

// Run a program; resolve to { code, stdout, stderr } (stdout as bytes).
function execute(command, args, input = null, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], ...options });
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout: new Uint8Array(Buffer.concat(out)), stderr: Buffer.concat(err).toString("utf8") }));
    child.stdin.on("error", () => {}); // a child that fails early closes its stdin; its exit code says why
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}

let built = null;
/** Build the crate once per process; resolves to the binary's path, or null when it cannot be built or found. */
export function buildNative() {
  built ??= (async () => {
    try {
      const { code, stderr } = await execute("cargo", ["build", "--release", "--quiet", "--manifest-path", join(CRATE, "Cargo.toml"), "--target-dir", TARGET]);
      if (code !== 0) throw new Error(`cargo build failed:\n${stderr}`);
    } catch (error) {
      // No cargo here: a binary built earlier still serves.
      if (error.code === "ENOENT") return existsSync(BINARY) ? BINARY : null;
      throw error;
    }
    return BINARY;
  })();
  return built;
}

const frame = (bytes) => {
  const head = new Uint8Array(LENGTH_BYTES);
  new DataView(head.buffer).setBigUint64(0, BigInt(bytes.length), true);
  return [head, bytes];
};

function unframe(bytes, count) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frames = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + LENGTH_BYTES > bytes.length) throw new Error("native: the output ends early");
    const length = Number(view.getBigUint64(at, true));
    at += LENGTH_BYTES;
    frames.push(bytes.subarray(at, at + length));
    at += length;
  }
  if (at !== bytes.length) throw new Error("native: the output has bytes after its last column");
  return frames;
}

// The element count of every column, as the statements define them: an assign or scan has its `length.of`
// column's count, a reduce one element. Gives the count each statement runs over, in body order.
function statementCounts(rule, types, operands) {
  const lengths = new Map(rule.inputs.map(({ column, type }) => [column, operands.get(column).length / elementBytes(type)]));
  const counts = [];
  for (const statement of rule.body) {
    const [kind] = Object.keys(statement);
    const s = statement[kind];
    const n = lengths.get(s.length.of);
    counts.push(n);
    lengths.set(s.column, kind === "reduce" ? 1 : n);
  }
  return counts;
}

// The take a caller gave, in the wire form.
function wireTake(take, rule, types, operands) {
  if (take === undefined || take === null) return null;
  if (typeof take === "number" || Array.isArray(take)) return take;
  if (typeof take === "function") return { statements: statementCounts(rule, types, operands).map((n) => [...strips(n, take)].map(({ count }) => count)) };
  throw new TypeError("native: take is a function, a strip size or a list of strip sizes");
}

/**
 * Open the native backend: { name, vectorBytes, source, take(n, type), run(rule, operands, { take }) }, or null
 * when this host can neither build nor find the binary.
 */
export async function openNative() {
  const binary = await buildNative();
  if (!binary) return null;
  const { code, stdout, stderr } = await execute(binary, ["width"]);
  if (code !== 0) throw new Error(`native: width query failed: ${stderr.trim()}`);
  const width = JSON.parse(new TextDecoder().decode(stdout));
  const { vectorBytes, source, words } = width;

  // An element is held in the smallest machine word its bytes fit, or in whole widest words above that.
  const wordBytes = (type) => {
    const bytes = elementBytes(type);
    const widest = Math.max(...words);
    return words.filter((w) => w >= bytes).sort((a, b) => a - b)[0] ?? Math.ceil(bytes / widest) * widest;
  };

  return {
    name: "native",
    // readAt's gather index map runs natively (vector gathers where the ISA has them), so execute.mjs passes it through.
    gather: true,
    vectorBytes,
    source,
    l1dBytes: width.l1dBytes,
    /**
     * vsetvli's question for one register: n elements of `type` remain, how many does a register take? A run with
     * no take of its own groups as many registers per strip as the statement's buffers keep in the level-1 cache.
     */
    take(n, type) {
      return Math.min(n, Math.max(1, Math.floor(vectorBytes / wordBytes(type))));
    },
    /** Run `rule` on `operands` (Map column -> canonical bytes); gives Map output column -> canonical bytes. */
    async run(rule, operands, { take } = {}) {
      const types = checkRule(rule);
      const lengths = {};
      for (const { column, type } of rule.inputs) {
        const bytes = operands.get(column);
        if (!bytes) throw new Error(`native: no operand for ${column}`);
        lengths[column] = bytes.length / elementBytes(type);
      }
      const header = new TextEncoder().encode(canonicalJson({ lengths, take: wireTake(take, rule, types, operands) }));
      const input = Buffer.concat([...frame(ruleBytes(rule)), ...frame(header), ...rule.inputs.flatMap(({ column }) => frame(operands.get(column)))]);
      const result = await execute(binary, ["run"], input);
      if (result.code !== 0) {
        const reason = result.stderr.trim();
        const prefix = "uorx-lanes: ";
        throw new Error(`native: ${reason.startsWith(prefix) ? reason.slice(prefix.length) : reason}`);
      }
      const frames = unframe(result.stdout, rule.outputs.length);
      return new Map(rule.outputs.map((column, i) => [column, frames[i]]));
    },
  };
}
