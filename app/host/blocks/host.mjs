// The physical block of this host (docs/completeness.md B2): the alignment unit is the largest of the host's vector
// byte width, its cache line and its GPU coalescing unit, each queried here. Nothing is a chosen size: every value
// comes with the source it was read from, and a value that cannot be queried is recorded as unknown and left out of
// the largest. The unit never enters κ (host/blocks/content.mjs); it only places content in memory.

import { backendWidths, closeBackends, openBackends } from "../lanes/width.mjs";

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

/**
 * The vector byte width of each backend in use (host/lanes/width.mjs, which reads each from the backend itself):
 * `backends` as openBackends gave them, or, when none are given, every backend this host can open, opened for the
 * query and closed again.
 */
async function vectorWidths(backends) {
  if (backends) return backendWidths(backends);
  const opened = (await openBackends()).backends;
  try {
    return backendWidths(opened);
  } finally {
    await closeBackends(opened);
  }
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
export async function hostUnits(backends = null) {
  const [vector, line, gpu] = await Promise.all([vectorWidths(backends), cacheLine(), coalesce()]);
  const known = [...vector.map((v) => v.vectorBytes), line.bytes, gpu.bytes].filter((b) => Number.isInteger(b) && b > 0);
  if (known.length === 0) throw new Error("no alignment unit could be queried on this host");
  return { unit: Math.max(...known), vector, cacheLine: line, coalesce: gpu };
}
