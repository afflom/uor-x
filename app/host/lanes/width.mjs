// The lane widths this host has, read when the program loads.
//
// A host may have several backends at once: wasm v128 inside a Verdant guest, the CPU's own vectors through the
// native backend (AVX-512, AVX2, NEON, SVE, RVV), and a WebGPU adapter. Each one reports its vector width and where it
// read it; nothing here or in a rule names a width. take(n) is vsetvli's question, "n elements remain: how many will
// you take?", answered by the backend from that width.
//
// The blocks work (app/host/blocks/host.mjs) reads vectorBytes from here and adds the cache line and the GPU's
// coalescing unit to derive the alignment unit.

// Every backend, in the order a plan tries them. Each module exports one opener that resolves to the backend, or to
// null when this host lacks it (no WebGPU adapter, no toolchain for the native build).
const OPENERS = {
  native: async () => (await import("./native.mjs")).openNative(),
  webgpu: async () => (await import("./webgpu.mjs")).openWebGpu(),
  "wasm-simd128": async () => (await import("./wasm.mjs")).openWasm(),
};

export const BACKEND_NAMES = Object.freeze(Object.keys(OPENERS));

/**
 * Open the backends named in `names` (all of them by default). Gives the ones this host has, each
 * `{ name, vectorBytes, source, take(n, type), run(rule, operands, { take }), close? }`; `missing` says why each other
 * one is absent. A backend that fails to open is absent, with its error as the reason.
 */
export async function openBackends(names = BACKEND_NAMES) {
  const backends = [];
  const missing = [];
  for (const name of names) {
    if (!OPENERS[name]) throw new Error(`no backend ${name}; the backends are ${BACKEND_NAMES.join(", ")}`);
    try {
      const backend = await OPENERS[name]();
      if (backend) backends.push(backend);
      else missing.push({ name, reason: "this host lacks it" });
    } catch (error) {
      missing.push({ name, reason: error.message });
    }
  }
  return { backends, missing };
}

/** Each open backend's vector width in bytes and where it was read: what the blocks work derives its unit from. */
export const backendWidths = (backends) => backends.map(({ name, vectorBytes, source }) => ({ backend: name, vectorBytes, source }));

/** Close every backend that holds something open (a browser, a device). */
export async function closeBackends(backends) {
  for (const backend of backends) await backend.close?.();
}
