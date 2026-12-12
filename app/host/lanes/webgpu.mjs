// The WebGPU backend: lane rules run as WGSL compute kernels, at the width the device reports.
//
// This is prism-code's WebGPU bridge (src/webgpu.mjs) applied to rules: a rule is printed as kernels (wgsl.mjs), each
// kernel is named by the BLAKE3 address of its text, and every dispatch is a plan the bridge's rules admit before it
// runs (kernelBound, buffersFit, dispatchCovers) and whose readback they admit after (readbackAdmitted). `guard`
// compares each run with a CPU backend word for word through the bridge's `compare`; a `differ` throws.
//
// Width. A dispatch is the widest thing a WebGPU device runs at once: its lanes are a subgroup (adapter.info, or
// `subgroup_size` read in a probe kernel) times the subgroups in a workgroup (the device's invocation limit) times the
// workgroups in one dispatch (its dispatch limit). take(n) is the least of n and that. The rule runs strip by strip in
// index order, one dispatch per strip, so a narrower take gives the same bytes: an element never depends on its strip.
// Reductions and scans are the canonical left-balanced tree computed level by level (pairwise, the odd last carried),
// one strip-mined dispatch per level, so floats agree at every width.
//
// Where it runs. In a page with `navigator.gpu` the backend uses it directly. In Node, which has no WebGPU, it starts
// Playwright's Chromium (the full browser, whose WebGPU falls back to SwiftShader on a machine without a GPU), serves
// this directory to it on localhost (WebGPU needs a secure context) and runs the same code in the page.
import { checkRule, elementBits, elementBytes, expressionNodes, strips, ruleChunks, BITS_PER_BYTE, typeKey } from "./rule.mjs";
import { WORD_BITS, wordsOf, expressionPlan, printExpressionKernels, printedSize, printLevelKernel, printScanKernel, SUBGROUP_PROBE } from "./wgsl.mjs";
import { compare, kernelAddress, kernelShape, planAdmitted, readbackAdmitted, readbackFacts } from "prism-code/webgpu";

const WORD_BYTES = WORD_BITS / BITS_PER_BYTE;
const STATEMENTS = ["assign", "reduce", "scan"];
// A kernel's strip (wgsl.mjs: binding 0, its first element and its element count) and its phase's params (binding 1).
const STRIP_WORDS = 2;
const STRIP_BINDING = 0;
const PARAMS_BINDING = 1;
// The column the budget probe's kernels read.
const PROBE_COLUMN = "probe";

// ---- Columns as words. ----

/** Canonical column bytes (rule.mjs) as the u32 words a kernel reads: ceil(bits/32) words an element. */
export function bytesToWords(type, bytes) {
  const eb = elementBytes(type);
  const w = wordsOf(type);
  const n = bytes.length / eb;
  const out = new Uint32Array(Math.max(1, n * w));
  const spare = eb * BITS_PER_BYTE - elementBits(type);
  for (let e = 0; e < n; e++) {
    if (spare > 0 && bytes[e * eb + eb - 1] >> (BITS_PER_BYTE - spare) !== 0) throw new RangeError(`element ${e} of a ${typeKey(type)} column has bits above its type`);
    for (let b = 0; b < eb; b++) out[e * w + Math.floor(b / WORD_BYTES)] |= bytes[e * eb + b] << ((b % WORD_BYTES) * BITS_PER_BYTE);
  }
  return out;
}
/** The canonical bytes of n elements held as words. */
export function wordsToBytes(type, words, n) {
  const eb = elementBytes(type);
  const w = wordsOf(type);
  const out = new Uint8Array(n * eb);
  const byteMask = (1 << BITS_PER_BYTE) - 1;
  for (let e = 0; e < n; e++) for (let b = 0; b < eb; b++) out[e * eb + b] = (words[e * w + Math.floor(b / WORD_BYTES)] >>> ((b % WORD_BYTES) * BITS_PER_BYTE)) & byteMask;
  return out;
}
/** Bytes as the words the agreement guard compares: the byte count, then the bytes four to a word, zero padded. */
export function comparisonWords(bytes) {
  const out = new Uint32Array(1 + Math.ceil(bytes.length / WORD_BYTES));
  out[0] = bytes.length;
  bytes.forEach((byte, b) => (out[1 + Math.floor(b / WORD_BYTES)] |= byte << ((b % WORD_BYTES) * BITS_PER_BYTE)));
  return out;
}

const halve = (m) => Math.ceil(m / 2);
/** The element counts of a rule's dispatch phases, in the order a run takes them: what take(n) is asked about. */
export function phaseSizes(rule, lengths) {
  const known = new Map(lengths);
  const sizes = [];
  for (const statement of rule.body) {
    const [kind] = Object.keys(statement);
    const s = statement[kind];
    const n = known.get(s.length.of);
    sizes.push(n);
    if (kind !== "assign") {
      for (let m = n; m > 1; m = halve(m)) sizes.push(halve(m));
      if (kind === "scan") sizes.push(n);
    }
    known.set(s.column, kind === "reduce" ? 1 : n);
  }
  return sizes;
}

function refuseStatements(rule) {
  for (const statement of rule.body) {
    const [kind] = Object.keys(statement);
    if (!STATEMENTS.includes(kind)) throw new TypeError(`webgpu: a ${kind} statement is refused; this backend lowers ${STATEMENTS.join(", ")}`);
  }
}

// ---- The agreement guard. ----

/**
 * `backend` held to `cpu` ({ name, run }): every run is compared with the CPU's, column by column, word for word, by
 * prism-code's `compare`. A `differ` throws; a CPU that cannot run the rule gives `not-run`. The outputs carry
 * `verdicts`, one per output column.
 */
export function guard(backend, cpu) {
  return {
    ...backend,
    checkedBy: cpu.name,
    async run(rule, operands, options) {
      const ours = await backend.run(rule, operands, options);
      let theirs = null;
      let refusal = null;
      try {
        theirs = await cpu.run(rule, operands);
      } catch (error) {
        refusal = error.message;
      }
      ours.verdicts = rule.outputs.map((column) => {
        const { verdict, facts } = compare({ ran: theirs !== null, planOk: true, readbackOk: true, cpu: theirs && comparisonWords(theirs.get(column)), gpu: comparisonWords(ours.get(column)) });
        if (verdict === "differ") throw new Error(`webgpu and ${cpu.name} differ on column ${column} (${facts.differing} of ${facts.gpuWords} words, or the lengths); the run is refused`);
        return { column, verdict, ...(refusal ? { refusal } : {}) };
      });
      return ours;
    },
  };
}

// ---- In a page: the device itself. ----

// The limits a run depends on, asked of the device at the adapter's values.
const LIMITS = ["maxStorageBuffersPerShaderStage", "maxStorageBufferBindingSize", "maxBufferSize", "maxComputeInvocationsPerWorkgroup", "maxComputeWorkgroupSizeX", "maxComputeWorkgroupsPerDimension", "minStorageBufferOffsetAlignment"];

async function readWidth(adapter, device, dispatchOne) {
  const info = adapter.info ?? {};
  let subgroup;
  let subgroupSource;
  const range = info.subgroupMinSize ? ` (adapter.info: ${info.subgroupMinSize} to ${info.subgroupMaxSize})` : "";
  if (device.features.has("subgroups")) {
    subgroup = (await dispatchOne(SUBGROUP_PROBE))[0];
    subgroupSource = `subgroup_size read in a probe kernel${range}`;
  } else if (info.subgroupMinSize && info.subgroupMinSize === info.subgroupMaxSize) {
    subgroup = info.subgroupMaxSize;
    subgroupSource = "adapter.info.subgroupMinSize = subgroupMaxSize";
  } else if (info.subgroupMinSize) {
    subgroup = info.subgroupMinSize;
    subgroupSource = "adapter.info.subgroupMinSize, the least the device promises";
  } else {
    subgroup = 1;
    subgroupSource = "no subgroup reported: one invocation";
  }
  const invocations = Math.min(device.limits.maxComputeInvocationsPerWorkgroup, device.limits.maxComputeWorkgroupSizeX);
  subgroup = Math.min(subgroup, invocations);
  const subgroups = Math.floor(invocations / subgroup);
  const workgroups = device.limits.maxComputeWorkgroupsPerDimension;
  const lanes = subgroup * subgroups * workgroups;
  return {
    lanes,
    workgroupSize: subgroup * subgroups,
    source:
      `WebGPU ${info.vendor ?? ""} ${info.architecture ?? ""}: subgroup of ${subgroup} (${subgroupSource}) x ${subgroups} subgroups a workgroup ` +
      `(device.limits.maxComputeInvocationsPerWorkgroup ${device.limits.maxComputeInvocationsPerWorkgroup}, maxComputeWorkgroupSizeX ${device.limits.maxComputeWorkgroupSizeX}) ` +
      `x ${workgroups} workgroups a dispatch (device.limits.maxComputeWorkgroupsPerDimension), one ${WORD_BITS}-bit word a lane`,
  };
}

async function openOnDevice(gpu) {
  const adapter = await gpu.requestAdapter();
  if (!adapter) return null;
  const requiredFeatures = adapter.features.has("subgroups") ? ["subgroups"] : [];
  const device = await adapter.requestDevice({ requiredFeatures, requiredLimits: Object.fromEntries(LIMITS.filter((k) => k in adapter.limits).map((k) => [k, adapter.limits[k]])) });
  const S = globalThis.GPUBufferUsage;
  const limits = device.limits;
  const kernels = new Map();

  // A promise awaited later, when a run needs it: until then a rejection is held, not reported as unhandled.
  const held = (promise) => (promise.catch(() => {}), promise);
  // A kernel, by its κ (kernelAddress): its text, shape, module and bind group layout; `checked`, the promise of its
  // module's compilation messages and of the validation of its creation (its own error scope); and a pipeline for each
  // dispatched size (the strip's own count is in its strip binding, so a take that changes only counts within a workgroup reuses
  // one), compiled by createComputePipelineAsync. Nothing here waits: a run records its dispatches with these promises
  // and waits for them all at once (execute), so every compile a run starts runs together.
  function kernelOf(wgsl) {
    const kernel = kernelAddress(wgsl);
    let k = kernels.get(kernel);
    if (k) return k;
    const shape = kernelShape(wgsl);
    if (!shape.bindings || !shape.overridesInvocations) throw new Error("webgpu: a printed kernel lacks the bridge's shape");
    if (shape.bindings.length > limits.maxStorageBuffersPerShaderStage)
      throw new RangeError(`webgpu: a kernel binds ${shape.bindings.length} storage buffers; this device allows ${limits.maxStorageBuffersPerShaderStage} (read fewer columns in one expression)`);
    device.pushErrorScope("validation");
    const module = device.createShaderModule({ code: wgsl });
    const created = device.popErrorScope();
    const checked = held(
      Promise.all([module.getCompilationInfo(), created]).then(([info, refused]) => {
        const errors = info.messages.filter((x) => x.type === "error");
        if (errors.length) throw new Error(`webgpu: the printed WGSL does not compile: ${errors.map((x) => `${x.lineNum}:${x.linePos} ${x.message}`).join("; ")}`);
        if (refused) throw new Error(`webgpu: WebGPU refused kernel ${kernel}: ${refused.message}`);
      }),
    );
    const layout = device.createBindGroupLayout({
      // The strip at a dynamic offset: the dispatches of a run share one strip buffer and a bind group a phase.
      entries: shape.bindings.map((b) => ({
        binding: b.binding,
        visibility: globalThis.GPUShaderStage.COMPUTE,
        buffer: { type: b.access === "read_write" ? "storage" : "read-only-storage", hasDynamicOffset: b.binding === STRIP_BINDING },
      })),
    });
    k = { wgsl, kernel, shape, module, checked, layout, pipelineLayout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), pipelines: new Map() };
    kernels.set(kernel, k);
    return k;
  }
  const pipelineOf = (k, invocations) => {
    let p = k.pipelines.get(invocations);
    if (!p) k.pipelines.set(invocations, (p = held(device.createComputePipelineAsync({ layout: k.pipelineLayout, compute: { module: k.module, entryPoint: "main", constants: { invocations } } }))));
    return p;
  };
  // The printed size a kernel may reach (wgsl.mjs printExpressionKernels, printedSize), measured on first need and kept
  // for the device: kernels of a chain of one-word additions, the chain doubling while the compile time per unit of
  // printed size falls (a kernel's fixed cost spread wider); the size of the last before it rose. As rate.mjs finds a
  // frame, nothing is chosen.
  let budget = null;
  async function budgetOf() {
    if (budget) return budget;
    const word = { integer: { bits: WORD_BITS, signed: false } };
    const types = new Map([[PROBE_COLUMN, word]]);
    let expression = { read: { column: PROBE_COLUMN } };
    let adds = 0;
    let best = Infinity;
    let last = null;
    for (let length = 1; ; length *= 2) {
      for (; adds < length; adds++) expression = { binary: { op: "add", type: word, left: expression, right: { constant: { type: word, value: 1n } } } };
      const [kernel] = printExpressionKernels({ plan: expressionPlan(expression, types), types, type: word, workgroupSize: width.workgroupSize, budget: Infinity });
      const start = performance.now();
      const module = device.createShaderModule({ code: kernel.wgsl });
      await device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: "main", constants: { invocations: 1 } } });
      const perUnit = (performance.now() - start) / printedSize(kernel);
      if (perUnit >= best) return (budget = last);
      best = perUnit;
      last = printedSize(kernel);
    }
  }
  // The bridge's facts for one dispatch, decided by its rules before anything runs.
  const admit = (k, invocations, sizes) => {
    const workgroups = Math.ceil(invocations / k.shape.workgroupSize);
    const facts = {
      adapter: 1,
      kernelNamed: k.kernel,
      kernelDerived: kernelAddress(k.wgsl),
      bindings: k.shape.bindings.length,
      buffers: sizes.length,
      outputs: k.shape.bindings.filter((b) => b.access === "read_write").length,
      emptyBuffers: sizes.filter((s) => s === 0).length,
      largestBuffer: sizes.reduce((most, size) => Math.max(most, size), 0),
      bufferLimit: limits.maxStorageBufferBindingSize,
      invocations,
      workgroupSize: k.shape.workgroupSize,
      dispatched: workgroups * k.shape.workgroupSize,
      workgroups,
      workgroupLimit: limits.maxComputeWorkgroupsPerDimension,
    };
    if (!planAdmitted(facts)) throw new Error(`webgpu: the plan for kernel ${k.kernel} breaks a rule of model/webgpu-bridge: ${JSON.stringify(facts)}`);
    return workgroups;
  };
  const bufferOf = (words) => {
    const buffer = device.createBuffer({ size: words.byteLength, usage: S.STORAGE | S.COPY_SRC | S.COPY_DST });
    device.queue.writeBuffer(buffer, 0, words);
    return buffer;
  };
  const readBack = async (pairs) => {
    const encoder = device.createCommandEncoder();
    const staging = pairs.map(({ buffer, words }) => {
      const s = device.createBuffer({ size: words * WORD_BYTES, usage: S.MAP_READ | S.COPY_DST });
      encoder.copyBufferToBuffer(buffer, 0, s, 0, words * WORD_BYTES);
      return s;
    });
    device.queue.submit([encoder.finish()]);
    const out = [];
    for (const [n, s] of staging.entries()) {
      await s.mapAsync(globalThis.GPUMapMode.READ);
      const bytes = s.getMappedRange().slice(0);
      s.unmap();
      s.destroy();
      if (!readbackAdmitted(readbackFacts(pairs[n].words, bytes))) throw new Error(`webgpu: a readback came back as ${bytes.byteLength} bytes, not ${pairs[n].words} words`);
      out.push(new Uint32Array(bytes));
    }
    return out;
  };

  // A run's dispatches, each `{ phase, start, count, workgroups, pipeline }` with its phase's `{ k, params, buffers,
  // pipelines }` shared, recorded and then encoded in groups that share a strip buffer (as many as the device's buffer
  // limits allow one), each dispatch's strip at its own aligned offset: in one compute pass from one copy to the next,
  // a pipeline set when it changes and a bind group a phase, so a run at a small take (a dispatch per strip) costs a
  // dispatch per strip and little more. Copies keep their place before the dispatch they precede.
  async function execute(dispatches, copies = []) {
    const phases = [...new Set(dispatches.map((d) => d.phase))];
    // Every kernel checked, then every pipeline, all compiled together: a kernel's own error first, a pipeline's after.
    await Promise.all([...new Set(phases.map((p) => p.k))].map((k) => k.checked));
    const pipelines = new Map(
      await Promise.all(
        [...new Set(dispatches.map((d) => d.pipeline))].map((promise) =>
          promise.then(
            (pipeline) => [promise, pipeline],
            (error) => {
              throw new Error(`webgpu: WebGPU could not make a pipeline of kernel ${phases.find((p) => p.pipelines.has(promise)).k.kernel}: ${error.message}`);
            },
          ),
        ),
      ),
    );
    const stride = STRIP_WORDS * WORD_BYTES;
    const aligned = Math.ceil(stride / limits.minStorageBufferOffsetAlignment) * limits.minStorageBufferOffsetAlignment;
    const perGroup = Math.max(1, Math.floor(Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize) / aligned));
    device.pushErrorScope("out-of-memory");
    device.pushErrorScope("validation");
    let copied = 0;
    for (let first = 0; first < dispatches.length || copied < copies.length; first += perGroup) {
      const group = dispatches.slice(first, first + perGroup);
      const strip = new Uint32Array(Math.max(1, (group.length * aligned) / WORD_BYTES));
      group.forEach((d, n) => strip.set([d.start, d.count], (n * aligned) / WORD_BYTES));
      const stripBuffer = bufferOf(strip);
      const encoder = device.createCommandEncoder();
      const bindGroups = new Map();
      let pass = null;
      let pipeline = null;
      const end = () => (pass?.end(), (pass = null));
      group.forEach((d, n) => {
        if (copied < copies.length && copies[copied].after === first + n) end();
        for (; copied < copies.length && copies[copied].after === first + n; copied++) encoder.copyBufferToBuffer(...copies[copied].args);
        if (!pass) (pass = encoder.beginComputePass()), (pipeline = null);
        if (pipelines.get(d.pipeline) !== pipeline) pass.setPipeline((pipeline = pipelines.get(d.pipeline)));
        const { phase } = d;
        if (!bindGroups.has(phase)) {
          const entries = [
            { binding: STRIP_BINDING, resource: { buffer: stripBuffer, size: stride } },
            { binding: PARAMS_BINDING, resource: { buffer: phase.params } },
            ...phase.buffers.map((buffer, b) => ({ binding: PARAMS_BINDING + 1 + b, resource: { buffer } })),
          ];
          bindGroups.set(phase, device.createBindGroup({ layout: phase.k.layout, entries }));
        }
        pass.setBindGroup(0, bindGroups.get(phase), [n * aligned]);
        pass.dispatchWorkgroups(d.workgroups);
      });
      end();
      if (first + perGroup >= dispatches.length) for (; copied < copies.length; copied++) encoder.copyBufferToBuffer(...copies[copied].args);
      device.queue.submit([encoder.finish()]);
      // Released once submitted (WebGPU frees it when the queue is done with it), so one group's strips are held at a time.
      stripBuffer.destroy();
    }
    const invalid = await device.popErrorScope();
    const memory = await device.popErrorScope();
    if (invalid) throw new Error(`webgpu: WebGPU refused a dispatch: ${invalid.message}`);
    if (memory) throw new Error(`webgpu: WebGPU ran out of memory: ${memory.message}`);
  }
  // The subgroup probe: one invocation writing one word, outside the rule kernels' shape.
  async function dispatchOne(wgsl) {
    const out = bufferOf(new Uint32Array(1));
    const pipeline = await device.createComputePipelineAsync({ layout: "auto", compute: { module: device.createShaderModule({ code: wgsl }), entryPoint: "main" } });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: out } }] }));
    pass.dispatchWorkgroups(1);
    pass.end();
    device.queue.submit([encoder.finish()]);
    const [words] = await readBack([{ buffer: out, words: 1 }]);
    out.destroy();
    return words;
  }

  const width = await readWidth(adapter, device, dispatchOne);
  // Rules on their way from Node (receive), by run.
  const received = new Map();
  const deviceTake = (n) => Math.min(n, width.lanes);

  async function run(rule, operands, { take = deviceTake, storage } = {}) {
    refuseStatements(rule);
    const types = checkRule(rule);
    const owned = [];
    const keep = (buffer) => (owned.push(buffer), buffer);
    const columns = new Map();
    for (const { column, type } of rule.inputs) {
      const bytes = operands.get(column);
      if (!bytes) throw new Error(`webgpu: no operand for ${column}`);
      if (bytes.length % elementBytes(type) !== 0) throw new RangeError(`webgpu: the operand ${column} is not whole ${typeKey(type)} elements`);
      const words = bytesToWords(type, bytes);
      columns.set(column, { type, length: bytes.length / elementBytes(type), buffer: keep(bufferOf(words)), words: words.length });
    }
    const dispatches = [];
    const copies = [];
    const sizeOf = (buffer) => buffer.size;
    // One phase: `count` elements, strip by strip, each strip one admitted dispatch, `params` the kernel's words for the
    // phase, in a buffer of its own. A kernel holding values in scratch
    // (wgsl.mjs Module) is bound a scratch buffer after `buffers`, `frame` words an invocation: a strip whose frames
    // pass the device's largest binding is dispatched in pieces that fit, one after another over the same buffer.
    const phase = ({ wgsl, frame, scratch }, count, buffers, params) => {
      const k = kernelOf(wgsl);
      const fits = Math.floor(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize) / (Math.max(1, frame) * WORD_BYTES));
      if (scratch && fits < 1) throw new RangeError(`webgpu: an invocation's scratch frame of ${frame} words is past this device's largest binding`);
      const pieces = [...strips(count, take)].flatMap(({ start, count: c }) => [...strips(c, (r) => (scratch ? Math.min(r, fits) : r))].map((p) => ({ start: start + p.start, count: p.count })));
      const frames = scratch ? borrow(pieces.reduce((most, p) => Math.max(most, p.count * frame), 0)) : null;
      const bound = frames ? [...buffers, frames] : buffers;
      const p = { k, params: keep(bufferOf(Uint32Array.from(params.length ? params : [0]))), buffers: bound, pipelines: new Set() };
      // The plan is admitted once for each strip size.
      const admitted = new Map();
      for (const { start, count: c } of pieces) {
        if (!admitted.has(c)) admitted.set(c, admit(k, c, [STRIP_WORDS * WORD_BYTES, p.params.size, ...bound.map(sizeOf)]));
        const workgroups = admitted.get(c);
        const pipeline = pipelineOf(k, workgroups * k.shape.workgroupSize);
        p.pipelines.add(pipeline);
        dispatches.push({ phase: p, start, count: c, workgroups, pipeline });
      }
      if (frames) giveBack(frames);
    };
    const fresh = (words) => keep(device.createBuffer({ size: Math.max(1, words) * WORD_BYTES, usage: S.STORAGE | S.COPY_SRC | S.COPY_DST }));
    const reduce = (value, length) => (length === 0 ? 0 : Number(((value % BigInt(length)) + BigInt(length)) % BigInt(length)));
    // Buffers a statement's kernels hold only while they run (bundles and spills), handed back once the last dispatch
    // that reads one is recorded and taken again by a later kernel asking for as many words: the queue runs
    // dispatches and copies in the order they are recorded, so a reuse never overtakes a read.
    const spare = new Map();
    const borrow = (words) => spare.get(Math.max(1, words))?.pop() ?? fresh(words);
    const giveBack = (buffer) => {
      const words = buffer.size / WORD_BYTES;
      if (!spare.has(words)) spare.set(words, []);
      spare.get(words).push(buffer);
    };
    // A statement's expression, as its kernels (wgsl.mjs printExpressionKernels): each but the last stores its spills
    // into one buffer, read by later kernels as columns; the last stores the expression's value into `out`. A spill
    // buffer goes back once every spill in it has been read for the last time.
    const expressionPhase = async (s, n, out) => {
      const kernels = printExpressionKernels({ plan: expressionPlan(s.expression, types), types, type: s.type, workgroupSize: width.workgroupSize, budget: await budgetOf(), storage });
      const lastReader = new Map();
      kernels.forEach((kernel, j) => kernel.columns.forEach((c) => lastReader.set(c, j)));
      const live = new Map();
      for (const [j, kernel] of kernels.entries()) {
        let target = out;
        if (kernel.spills.length) {
          const sizes = kernel.spills.map((spill) => Math.max(1, n * wordsOf(spill.type)));
          target = borrow(sizes.reduce((a, b) => a + b, 0));
          live.set(target, kernel.spills.length);
          let offset = 0;
          kernel.spills.forEach((spill, k) => {
            columns.set(spill, { type: spill.type, length: n, buffer: target, offset, words: sizes[k] });
            offset += sizes[k];
          });
        }
        // The columns it reads, copied one after another into a bundle before its first dispatch.
        const bases = new Map();
        let words = 0;
        for (const c of kernel.columns) bases.set(c, words), (words += columns.get(c).words);
        const bundle = borrow(words);
        for (const c of kernel.columns) {
          const { buffer, offset = 0, words: size } = columns.get(c);
          copies.push({ after: dispatches.length, args: [buffer, offset * WORD_BYTES, bundle, bases.get(c) * WORD_BYTES, size * WORD_BYTES] });
        }
        const fixed = kernel.params.map((p) => {
          if (p.length !== undefined) return columns.get(p.length).length;
          if (p.base !== undefined) return bases.get(p.base);
          if (p.store !== undefined) return columns.get(p.store).offset;
          return reduce(p.readAt.scale ?? p.readAt.offset, columns.get(p.readAt.column).length);
        });
        phase(kernel, n, [bundle, target], fixed);
        giveBack(bundle);
        for (const c of kernel.columns) {
          if (typeof c === "string" || lastReader.get(c) !== j) continue;
          const { buffer } = columns.get(c);
          columns.delete(c);
          live.set(buffer, live.get(buffer) - 1);
          if (live.get(buffer) === 0) giveBack(buffer), live.delete(buffer);
        }
      }
    };
    for (const statement of rule.body) {
      const [kind] = Object.keys(statement);
      const s = statement[kind];
      const n = columns.get(s.length.of).length;
      const w = wordsOf(s.type);
      if (kind === "assign") {
        const out = fresh(n * w);
        await expressionPhase(s, n, out);
        columns.set(s.column, { type: s.type, length: n, buffer: out, words: Math.max(1, n * w) });
        continue;
      }
      // Over no elements a reduction is the model's pad, 0: the zeroed pyramid's one word.
      const sizes = [n];
      while (sizes.at(-1) > 1) sizes.push(halve(sizes.at(-1)));
      const offsets = sizes.map((_, k) => sizes.slice(0, k).reduce((a, b) => a + b, 0));
      const pyramid = fresh(offsets.at(-1) * w + sizes.at(-1) * w);
      await expressionPhase(s, n, pyramid);
      const level = printLevelKernel({ op: s.op, type: s.type, workgroupSize: width.workgroupSize, budget: await budgetOf(), storage });
      for (let k = 0; k + 1 < sizes.length; k++) phase(level, sizes[k + 1], [pyramid], [offsets[k], sizes[k], offsets[k + 1]]);
      if (kind === "reduce") {
        const out = fresh(w);
        copies.push({ after: dispatches.length, args: [pyramid, offsets.at(-1) * w * WORD_BYTES, out, 0, w * WORD_BYTES] });
        columns.set(s.column, { type: s.type, length: 1, buffer: out, words: w });
      } else {
        const out = fresh(n * w);
        const scan = printScanKernel({ op: s.op, type: s.type, workgroupSize: width.workgroupSize, budget: await budgetOf(), storage });
        phase(scan, n, [pyramid, out], [sizes.length, ...offsets]);
        columns.set(s.column, { type: s.type, length: n, buffer: out, words: Math.max(1, n * w) });
      }
    }
    try {
      if (dispatches.length) await execute(dispatches, copies);
      const outs = rule.outputs.map((c) => columns.get(c));
      const words = await readBack(outs.map((c) => ({ buffer: c.buffer, words: c.words })));
      return new Map(rule.outputs.map((column, n) => [column, wordsToBytes(outs[n].type, words[n], outs[n].length)]));
    } finally {
      for (const buffer of owned) buffer.destroy();
    }
  }

  return {
    name: "webgpu",
    // The gather index map runs here as itself (execute.mjs need not write it as a table).
    gather: true,
    lanes: width.lanes,
    vectorBytes: width.lanes * WORD_BYTES,
    source: width.source,
    take: deviceTake,
    run,
    // The page side of the Node bridge. A rule arrives as batches of its form (ruleForm), kept by the run's id until
    // the run: then built as a rule, run on operands and outputs as base64, take as the answers Node's take gave for
    // every count this run asks about, and the run's `storage`.
    receive(id, batch) {
      if (!received.has(id)) received.set(id, []);
      received.get(id).push(batch);
    },
    async runReceived(id, operandsB64, answers, storage) {
      const batches = received.get(id) ?? [];
      received.delete(id);
      const table = answers && new Map(answers);
      const take = table
        ? (n) => {
            if (!table.has(n)) throw new Error(`webgpu: take(${n}) was not answered`);
            return table.get(n);
          }
        : deviceTake;
      const outputs = await run(ruleOfForm(batches), new Map(operandsB64.map(([c, b]) => [c, fromBase64(b)])), { take, storage });
      return [...outputs].map(([c, bytes]) => [c, toBase64(bytes)]);
    },
    close: async () => device.destroy(),
  };
}

// ---- A rule as items, for the Node bridge: no rule is ever one string or one message. ----

// The fields of an expression of each kind that hold its operands, in expressionNodes' order (rule.mjs OPERANDS), and
// the expression rebuilt from its other fields and its operands.
const OPERAND_FIELDS = { table: ["selector", "candidates"], unary: ["arg"], binary: ["left", "right"], ternary: ["a", "b", "c"] };
const withOperands = (kind, fields, operands) => {
  if (kind === "table") return { ...fields, selector: operands[0], candidates: operands.slice(1) };
  return { ...fields, ...Object.fromEntries((OPERAND_FIELDS[kind] ?? []).map((f, k) => [f, operands[k]])) };
};
/**
 * A rule as items: ["rule", its fields but the body], then for each statement ["statement", kind, its fields but the
 * expression] and its expression's nodes (rule.mjs expressionNodes: operands first, a shared subexpression once), each
 * ["node", kind, its fields but its operands, its operands' node indices]. Each item is a small structured value,
 * however deep or wide the rule; they go in as many batches as the rule's canonical bytes take chunks
 * (rule.mjs ruleChunks), so a batch holds about a chunk's worth.
 */
function* ruleForm(rule) {
  const items = [["rule", Object.fromEntries(Object.entries(rule).filter(([k]) => k !== "body"))]];
  for (const statement of rule.body) {
    const [kind] = Object.keys(statement);
    const { expression, ...fields } = statement[kind];
    items.push(["statement", kind, fields]);
    for (const node of expressionNodes(expression)) {
      const own = Object.fromEntries(Object.entries(node.e).filter(([f]) => !(OPERAND_FIELDS[node.kind] ?? []).includes(f)));
      items.push(["node", node.kind, own, node.operands]);
    }
  }
  const chunks = ruleChunks(rule).reduce((count) => count + 1, 0);
  const per = Math.ceil(items.length / Math.max(1, chunks));
  for (let at = 0; at < items.length; at += per) yield items.slice(at, at + per);
}
/** The rule ruleForm's batches describe, built item by item: a shared subexpression is one object again. */
function ruleOfForm(batches) {
  let rule = null;
  let statement = null;
  let built = [];
  const finish = () => statement && rule.body.push({ [statement.kind]: { ...statement.fields, expression: built.at(-1) } });
  for (const batch of batches)
    for (const [tag, ...item] of batch) {
      if (tag === "rule") rule = { ...item[0], body: [] };
      else if (tag === "statement") finish(), (statement = { kind: item[0], fields: item[1] }), (built = []);
      else {
        const [kind, fields, operands] = item;
        built.push({ [kind]: withOperands(kind, fields, operands.map((k) => built[k])) });
      }
    }
  finish();
  return rule;
}

const toBase64 = (bytes) => {
  if (globalThis.Buffer) return globalThis.Buffer.from(bytes).toString("base64");
  let s = "";
  for (const byte of bytes) s += String.fromCharCode(byte);
  return globalThis.btoa(s);
};
const fromBase64 = (text) => {
  if (globalThis.Buffer) return new Uint8Array(globalThis.Buffer.from(text, "base64"));
  const s = globalThis.atob(text);
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

// ---- In Node: the same code in Chromium. ----

const CHROMIUM_ARGS = ["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan", "--no-sandbox"];
const PAGE = "/lanes-webgpu.html";
const PRISM_SHIM = "/lanes-prism-code.mjs";
const FS_SHIM = "/lanes-node-fs.mjs";
const pageHtml = () => `<!doctype html><meta charset="utf-8"><title>uor-x lanes on WebGPU</title>
<script type="importmap">${JSON.stringify({ imports: { "prism-code": PRISM_SHIM, "prism-code/webgpu": "/node_modules/prism-code/src/webgpu.mjs", "node:fs": FS_SHIM } })}</script>
<script type="module">
import { openWebGpu } from "/lanes/webgpu.mjs";
window.lanesReady = openWebGpu().then(
  (b) => (window.lanes = b) && { name: b.name, gather: b.gather, lanes: b.lanes, vectorBytes: b.vectorBytes, source: b.source },
  (e) => ({ error: String((e && e.stack) || e) }),
);
</script>`;
// rule.mjs reads canonicalJson and kappa from prism-code; the page takes them from the modules that define them.
const prismShim = () => `export { canonicalJson } from "/node_modules/prism-code/src/archive.mjs";\nexport { kappa } from "/node_modules/prism-code/src/blake3.mjs";\n`;
// rule.mjs reads reference.json with readFileSync; in the page that is a synchronous fetch from this server.
const fsShim = () => `export function readFileSync(url) {
  const request = new XMLHttpRequest();
  request.open("GET", String(url), false);
  request.send();
  if (request.status !== 200) throw new Error("readFileSync: " + url + " answered " + request.status);
  return request.responseText;
}
`;
const CONTENT_TYPES = { ".mjs": "text/javascript", ".js": "text/javascript", ".html": "text/html", ".json": "application/json", ".wasm": "application/wasm" };

async function openThroughChromium() {
  const { createRequire } = await import("node:module");
  const http = await import("node:http");
  const { readFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  let chromium;
  try {
    ({ chromium } = createRequire(import.meta.url)("playwright"));
  } catch {
    return null;
  }
  const root = fileURLToPath(new URL("..", import.meta.url));
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const send = (type, body) => (response.setHeader("content-type", type), response.end(body));
    if (url.pathname === PAGE) return send(CONTENT_TYPES[".html"], pageHtml());
    if (url.pathname === PRISM_SHIM) return send(CONTENT_TYPES[".mjs"], prismShim());
    if (url.pathname === FS_SHIM) return send(CONTENT_TYPES[".mjs"], fsShim());
    const file = path.resolve(root, `.${decodeURIComponent(url.pathname)}`);
    if (!file.startsWith(root)) return (response.statusCode = 403), response.end();
    try {
      send(CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream", await readFile(file));
    } catch {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise((ok) => server.listen(0, "localhost", ok));
  let browser;
  const shut = async () => {
    await browser?.close();
    await new Promise((ok) => server.close(ok));
  };
  try {
    // The full Chromium ("chromium" channel), not the headless shell, which has no WebGPU.
    browser = await chromium.launch({ channel: "chromium", args: CHROMIUM_ARGS });
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.address().port}${PAGE}`);
    await page.waitForFunction(() => window.lanesReady);
    const opened = await page.evaluate(() => window.lanesReady);
    if (opened?.error) throw new Error(`webgpu: the page could not open the backend: ${opened.error}`);
    if (!opened) return await shut(), null;
    const deviceTake = (n) => Math.min(n, opened.lanes);
    // Runs sent to the page, each naming its rule's batches there.
    let runs = 0;
    return {
      ...opened,
      take: deviceTake,
      async run(rule, operands, { take, storage } = {}) {
        refuseStatements(rule);
        checkRule(rule);
        let answers = null;
        if (take) {
          const lengths = new Map(rule.inputs.map(({ column, type }) => [column, (operands.get(column)?.length ?? 0) / elementBytes(type)]));
          const table = new Map();
          for (const size of phaseSizes(rule, lengths)) for (const { start } of strips(size, (r) => (table.has(r) || table.set(r, take(r)), table.get(r)))) void start;
          answers = [...table];
        }
        try {
          const id = (runs += 1);
          for (const batch of ruleForm(rule)) await page.evaluate(([i, b]) => window.lanes.receive(i, b), [id, batch]);
          const out = await page.evaluate(([i, o, t, h]) => window.lanes.runReceived(i, o, t, h), [id, [...operands].map(([c, b]) => [c, toBase64(b)]), answers, storage ?? null]);
          return new Map(out.map(([c, b]) => [c, fromBase64(b)]));
        } catch (error) {
          // The page's error, without Playwright's prefix.
          let message = error.message.split("\n")[0];
          for (const prefix of ["page.evaluate: ", "Error: "]) if (message.startsWith(prefix)) message = message.slice(prefix.length);
          throw new Error(message);
        }
      },
      close: shut,
    };
  } catch (error) {
    await shut();
    throw error;
  }
}

/**
 * Open the WebGPU backend: `null` when this host has no WebGPU adapter (or, in Node, no Playwright Chromium to lend
 * one). `{ guard: cpuBackend }` holds every run to that backend (`guard`). A run takes `{ take, storage }`: take(n)
 * as above, and `storage: "all"` to hold every value in scratch storage rather than only those the WGSL spec's limits
 * keep out of arrays (wgsl.mjs printExpressionKernels): the same results, printed the other way.
 */
export async function openWebGpu({ guard: cpu = null } = {}) {
  const gpu = globalThis.navigator?.gpu;
  const backend = gpu ? await openOnDevice(gpu) : globalThis.process?.versions?.node ? await openThroughChromium() : null;
  return backend && cpu ? guard(backend, cpu) : backend;
}
