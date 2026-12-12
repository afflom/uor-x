// The native backend: the CPU's own vectors (AVX-512, AVX2, SSE2, NEON, SVE, RVV), through the Rust binary
// `uorx-lanes` in ./native. The binary reads its width from the CPU at run time and runs a rule by strip-mining; its
// hot loops are compiled for each instruction level (AVX-512, AVX2, SVE; the baseline elsewhere, RVV included until
// stable Rust enables the "v" target feature) and the widest one the CPU has is picked when it starts.
//
// The crate is built on demand (cargo build --release, into ./native/target or $UORX_LANES_TARGET); cargo's own
// cache makes a second build a no-op. A host without cargo and without a built binary lacks this backend: openNative
// resolves to null.
//
// The wire format. A frame is a little-endian u64 byte length, then that many bytes.
//   `uorx-lanes width`  prints {"vectorBytes", "source", "l1dBytes", "words"} as JSON on stdout.
//   `uorx-lanes serve`  runs plans until its stdin ends. Each request is one frame holding a plan:
//                         frame 1   the rule as ruleBytes(rule) (canonical JSON; BigInts as {"integer": "<decimal>"})
//                         frame 2   canonical JSON {"lengths": {column: elements}, "take": T}
//                         frames 3… each input column's canonical bytes, in rule.inputs order
//                       Each answer is one frame holding a frame of the error text (empty when the plan ran), then
//                       one frame per output column's canonical bytes, in rule.outputs order.
//   T is null (the host's own width), a strip size k, a list of sizes taken in turn (cycling, restarted per
//   statement), or {"statements": [[sizes…], …]}: every statement's strips in full. A take function given to run()
//   is asked ahead of time for every statement's strips and sent in that last form.
// The backend keeps one `serve` child for its lifetime and sends it one request at a time, in the order run() was
// called. A failed plan answers its reason and run() rejects with it; the child carries on. A child that dies fails
// the request it was running, and the next request starts a new one. close() ends the child.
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

// A frame's length, as its first bytes.
const lengthHead = (length) => {
  const head = new Uint8Array(LENGTH_BYTES);
  new DataView(head.buffer).setBigUint64(0, BigInt(length), true);
  return head;
};
const frame = (bytes) => [lengthHead(bytes.length), bytes];

// The frames `bytes` holds, all of it.
function unframe(bytes) {
  const frames = [];
  let rest = bytes;
  while (rest.length) {
    const cut = cutFrame(rest);
    if (!cut) throw new Error("native: an answer ends inside a frame");
    frames.push(cut.body);
    rest = cut.rest;
  }
  return frames;
}

// The first whole frame of `bytes` and what follows it, or null while it is not all there.
function cutFrame(bytes) {
  if (bytes.length < LENGTH_BYTES) return null;
  const length = Number(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true));
  if (bytes.length < LENGTH_BYTES + length) return null;
  return { body: bytes.subarray(LENGTH_BYTES, LENGTH_BYTES + length), rest: bytes.subarray(LENGTH_BYTES + length) };
}

// A `uorx-lanes serve` child, started again when it has died: ask(parts) sends one request (the frame of its parts,
// written one part after another, never joined) and resolves to its answer's bytes. Requests go one at a time, in order. The child holds the event loop open only while it is asked.
function server(binary) {
  let current = null;
  let queue = Promise.resolve();
  let closed = false;

  const start = () => {
    const child = spawn(binary, ["serve"], { stdio: ["pipe", "pipe", "pipe"] });
    const state = { child, buffered: new Uint8Array(), stderr: [], waiting: null };
    state.hold = (held) => {
      for (const target of [child, child.stdin, child.stdout, child.stderr]) held ? target.ref() : target.unref();
    };
    child.stdout.on("data", (chunk) => {
      state.buffered = state.buffered.length ? Buffer.concat([state.buffered, chunk]) : chunk;
      const cut = cutFrame(state.buffered);
      if (!cut || !state.waiting) return;
      // An empty rest still holds the answer's buffer; let it go with the answer.
      state.buffered = cut.rest.length ? cut.rest : new Uint8Array();
      const { resolve } = state.waiting;
      state.waiting = null;
      resolve(cut.body);
    });
    child.stderr.on("data", (chunk) => state.stderr.push(chunk));
    child.stdin.on("error", () => {}); // a child that dies closes its stdin; its exit says why
    state.exited = new Promise((resolve) => {
      const end = (reason) => {
        if (current === state) current = null;
        state.waiting?.reject(new Error(`native: the backend process stopped: ${reason}`));
        state.waiting = null;
        resolve();
      };
      child.on("error", (error) => end(error.message));
      child.on("close", (code, signal) => end(Buffer.concat(state.stderr).toString("utf8").trim() || `exit ${code ?? signal}`));
    });
    state.hold(false);
    return state;
  };

  const send = (parts) => {
    current ??= start();
    const state = current;
    return new Promise((resolve, reject) => {
      state.waiting = { resolve, reject };
      state.hold(true);
      for (const part of [lengthHead(parts.reduce((total, part) => total + part.length, 0)), ...parts]) state.child.stdin.write(part);
    }).finally(() => state.hold(false));
  };

  return {
    start() {
      current ??= start();
    },
    ask(parts) {
      if (closed) return Promise.reject(new Error("native: the backend is closed"));
      const answer = queue.then(() => send(parts));
      queue = answer.catch(() => {});
      return answer;
    },
    async close() {
      closed = true;
      await queue;
      const state = current;
      current = null;
      if (!state) return;
      state.hold(true);
      state.child.stdin.end();
      await state.exited;
    },
  };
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
 * Open the native backend: { name, vectorBytes, source, take(n, type), run(rule, operands, { take }), close() }, or null
 * when this host can neither build nor find the binary.
 */
export async function openNative() {
  const binary = await buildNative();
  if (!binary) return null;
  const { code, stdout, stderr } = await execute(binary, ["width"]);
  if (code !== 0) throw new Error(`native: width query failed: ${stderr.trim()}`);
  const width = JSON.parse(new TextDecoder().decode(stdout));
  const serving = server(binary);
  serving.start();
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
      const plan = [...frame(ruleBytes(rule)), ...frame(header), ...rule.inputs.flatMap(({ column }) => frame(operands.get(column)))];
      const [error, ...outputs] = unframe(await serving.ask(plan));
      if (error.length) throw new Error(`native: ${new TextDecoder().decode(error)}`);
      if (outputs.length !== rule.outputs.length) throw new Error(`native: ${outputs.length} outputs answered for ${rule.outputs.length} columns`);
      return new Map(rule.outputs.map((column, i) => [column, outputs[i]]));
    },
    /** End the backend's process; a run after this rejects. */
    close: () => serving.close(),
  };
}
