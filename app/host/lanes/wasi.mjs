// A WASI preview 1 program (a `wasm32-wasip1` build) run under node's WASI with the inputs of a lanes request
// (docs/completeness.md C10): the oracle a lowered package is compared with sees what its lanes see.
//
// `runWasi(module, request)` instantiates `module` (a compiled `WebAssembly.Module`) with node:wasi, its `args` and
// `env` the request's, and the two inputs node would take from the machine answered from the request instead: the
// clocks (`clock_time_get`: the request's `clock.realtime` and `clock.monotonic`, nanoseconds) and randomness
// (`random_get`: BLAKE3's extended output of the request's `seed`, read in order, as the lanes host answers
// `getrandom`). Standard output and error are the process's own. It gives the program's exit status.
import { WASI } from "node:wasi";
import { blake3 } from "prism-code";

/** WASI preview 1's clock identifiers (`clockid`: `realtime`, `monotonic`), by the specification's numbering. */
const CLOCKS = ["realtime", "monotonic"];
/** WASI preview 1's errno values the overrides give (`success`, `inval`). */
const ERRNO = { success: 0, inval: 28 };
const PREVIEW1 = "wasi_snapshot_preview1";

export async function runWasi(module, request = {}) {
  const wasi = new WASI({
    version: "preview1",
    args: request.args ?? [],
    env: Object.fromEntries((request.env ?? []).map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)])),
    returnOnExit: true,
  });
  const clock = { realtime: 0n, monotonic: 0n, ...(request.clock ?? {}) };
  const seed = request.seed ?? new Uint8Array();
  let randomAt = 0;
  let memory = null;
  const imports = wasi.getImportObject();
  const preview1 = {
    ...imports[PREVIEW1],
    clock_time_get(id, precision, out) {
      const name = CLOCKS[id];
      if (name === undefined) return ERRNO.inval;
      new DataView(memory.buffer).setBigUint64(out, BigInt(clock[name]), true);
      return ERRNO.success;
    },
    random_get(buf, length) {
      const upto = randomAt + length;
      new Uint8Array(memory.buffer, buf, length).set(blake3(seed, upto).slice(randomAt, upto));
      randomAt = upto;
      return ERRNO.success;
    },
  };
  const instance = await WebAssembly.instantiate(module, { ...imports, [PREVIEW1]: preview1 });
  memory = instance.exports.memory;
  return wasi.start(instance);
}
