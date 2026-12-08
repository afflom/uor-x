// The physical block of this host (docs/completeness.md B2): the alignment unit is the largest of the host's vector
// byte width, its cache line and its GPU coalescing unit, each queried here. Nothing is a chosen size: every value
// comes with the source it was read from, and a value that cannot be queried is recorded as unknown and left out of
// the largest. The unit never enters κ (host/blocks/content.mjs); it only places content in memory.

// The WebAssembly SIMD spec fixes v128 at 128 bits, 16 bytes. It is the vector width of a wasm host, used only when
// the backends' own widths (host/lanes/width.mjs) are not there, and only once this engine validates a module that
// uses v128.
const WASM_V128_BYTES = 128 / 8;

// The smallest module that uses v128, in the WebAssembly binary format (core spec 5.5, SIMD spec for the type): the
// preamble, one type () -> (), one function of that type, and its body declaring one v128 local. An engine without
// SIMD refuses it.
const WASM_PREAMBLE = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]; // "\0asm", version 1
const SECTION_TYPE = 0x01;
const SECTION_FUNCTION = 0x03;
const SECTION_CODE = 0x0a;
const FUNC_TYPE = 0x60;
const V128 = 0x7b;
const END = 0x0b;
const section = (id, body) => [id, body.length, ...body];
const functionBody = [1, 1, V128, END]; // one local declaration: one v128; then end
const V128_MODULE = new Uint8Array([
  ...WASM_PREAMBLE,
  ...section(SECTION_TYPE, [1, FUNC_TYPE, 0, 0]),
  ...section(SECTION_FUNCTION, [1, 0]),
  ...section(SECTION_CODE, [1, functionBody.length, ...functionBody]),
]);

// Linux exposes the L1 cache's line size here (Documentation/ABI/testing/sysfs-devices-system-cpu); macOS answers
// the sysctl hw.cachelinesize.
const LINUX_CACHE_LINE = "/sys/devices/system/cpu/cpu0/cache/index0/coherency_line_size";
const MAC_CACHE_LINE = ["sysctl", ["-n", "hw.cachelinesize"]];

const isNode = typeof process !== "undefined" && Boolean(process.versions?.node);
const unknown = (source) => ({ bytes: null, source });

/** A whole positive number from one OS answer, or null. */
function wholeNumber(text) {
  const n = Number(text.trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** The vector byte width of each backend: the backend thread's widths where that module exists, else wasm's v128. */
async function vectorWidths(backends) {
  let widths = null;
  try {
    widths = (await import("../lanes/width.mjs")).backendWidths;
  } catch (error) {
    // Absent is the one failure that falls back: node names it; a browser's failed fetch of a module has no code.
    if (isNode && error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
  }
  if (widths) return await widths(backends);
  if (typeof WebAssembly !== "undefined" && WebAssembly.validate(V128_MODULE)) {
    return [{ backend: "wasm", vectorBytes: WASM_V128_BYTES, source: "WebAssembly SIMD spec: v128 is 128 bits; this engine validates a v128 module (host/lanes/width.mjs absent)" }];
  }
  return [{ backend: "wasm", vectorBytes: null, source: "host/lanes/width.mjs absent and this engine refuses a v128 module" }];
}

/** The cache line in bytes, from the OS where one answers. */
async function cacheLine() {
  if (!isNode) return unknown("not queryable from a browser: no web API exposes the cache line");
  if (process.platform === "linux") {
    const { readFileSync } = await import("node:fs");
    try {
      const bytes = wholeNumber(readFileSync(LINUX_CACHE_LINE, "utf8"));
      return bytes ? { bytes, source: LINUX_CACHE_LINE } : unknown(`${LINUX_CACHE_LINE} holds no whole number`);
    } catch (error) {
      return unknown(`${LINUX_CACHE_LINE} unreadable: ${error.code ?? error.message}`);
    }
  }
  if (process.platform === "darwin") {
    const { execFileSync } = await import("node:child_process");
    const [command, args] = MAC_CACHE_LINE;
    const what = `${command} ${args.join(" ")}`;
    try {
      const bytes = wholeNumber(execFileSync(command, args, { encoding: "utf8" }));
      return bytes ? { bytes, source: what } : unknown(`${what} gave no whole number`);
    } catch (error) {
      return unknown(`${what} failed: ${error.message}`);
    }
  }
  return unknown(`no cache-line query known for platform ${process.platform}`);
}

/** The GPU's coalescing unit: WebGPU's storage-buffer offset alignment, where navigator.gpu gives an adapter. */
async function coalesce() {
  const gpu = typeof navigator !== "undefined" ? navigator.gpu : undefined;
  if (!gpu) return unknown("no navigator.gpu on this host");
  const adapter = await gpu.requestAdapter();
  if (!adapter) return unknown("navigator.gpu gave no adapter");
  return { bytes: adapter.limits.minStorageBufferOffsetAlignment, source: "WebGPU adapter limits.minStorageBufferOffsetAlignment" };
}

/**
 * This host's alignment unit and what it was derived from: {unit, vector: [{backend, vectorBytes, source}],
 * cacheLine: {bytes, source}, coalesce: {bytes, source}}. `unit` is the largest known value; an unknown one (bytes
 * null) is left out, since a size that was not queried would be a guess.
 */
export async function hostUnits(backends) {
  const [vector, line, gpu] = await Promise.all([vectorWidths(backends), cacheLine(), coalesce()]);
  const known = [...vector.map((v) => v.vectorBytes), line.bytes, gpu.bytes].filter((b) => Number.isInteger(b) && b > 0);
  if (known.length === 0) throw new Error("no alignment unit could be queried on this host");
  return { unit: Math.max(...known), vector, cacheLine: line, coalesce: gpu };
}
