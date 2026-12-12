// A kernel stored as a graph of κ objects (kernel-store.mjs): stored from its lines one at a time, the same root
// whatever order its objects were stored in, a root that does not grow with the kernel, tables read a slice at a
// time, read back lazily and whole, and every altered object refused. Run from app/host with LEXLEAN set (the
// content form reads the lanes snapshot):  node lanes/kernel-store-test.mjs
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kappa } from "prism-code";
import { columnKappa, getChannels } from "../blocks/content.mjs";
import { transportNamed } from "../blocks/frame.mjs";
import { digestOf } from "../blocks/publish.mjs";
import { sourceOf } from "../blocks/slice.mjs";
import { KERNEL_SCHEMA, openKernel, putKernel, putPart, storeKernel } from "./kernel-store.mjs";
import { ctor, items, list, nat, record, toJson, valueKappa } from "./value.mjs";
import { canonicalText } from "./walk.mjs";

const R = (name, ...a) => ctor(`Rule::${name}`, ...a);
const u32 = R("Ty.integer", nat(32), false);
const reg = (i) => R("Operand.register", nat(i));
const block = (statements, terminator) => record({ statements: list(statements), terminator });

// Three functions (the second a copy of the first: one object, two table entries) and two statics, one of them empty.
const square = record({ blocks: list([block([R("Stmt.binary", nat(1), R("Op2.mul"), u32, reg(0), reg(0))], R("Term.return", reg(1)))]) });
const caller = record({
  blocks: list([
    block([], R("Term.call", nat(0), list([R("Operand.lane")]), nat(0), nat(1), R("Unwind.continue"))),
    block([R("Stmt.load", nat(1), u32, R("Operand.constant", R("Value.pointer", nat(0), nat(0))))], R("Term.return", reg(1))),
  ]),
});
const bytes = [1, 2, 3, 4].map((b) => R("Byte.plain", nat(b)));
const statics = [record({ align: nat(4), bytes: list(bytes) }), record({ align: nat(1), bytes: list([]) })];
const kernel = record({ entry: nat(2), functions: list([square, square, caller]), statics: list(statics) });
// The root's fields kept as objects of their own.
const OBJECTS_NAMED = ["entries", "host", "coverage"];
// A kernel of many functions, its table over several frames of the transport with the smallest frames.
const MANY = 200;
const SMALL_FRAMES = "udp-ipv6-unfragmented";
const fields = { entries: [{ name: "main", index: 0, should_panic: null }], host: { page: "65536" }, coverage: {} };

/** A κ store in memory, whose objects a test can alter. */
function memoryStore() {
  const objects = new Map();
  return { objects, get: (label) => objects.get(label) ?? null, put: (b) => (objects.set(kappa(b), b), kappa(b)) };
}

// The lines uorx-lower --functions writes (Kernel::write_lines): each function, each static, the root.
const line = (tag, value) => canonicalText({ [tag]: value });
const lines = [
  ...items(kernel.fields.functions).map((f) => line("function", toJson(f))),
  ...items(kernel.fields.statics).map((s) => line("static", toJson(s))),
  line("root", { ...fields, entry: "2" }),
];
const dir = mkdtempSync(join(tmpdir(), "kernel-store-"));
const linesPath = join(dir, "kernel.ndjson");
writeFileSync(linesPath, `${lines.join("\n")}\n`);

let failed = 0;
const check = (holds, what) => {
  console.log(`${holds ? "ok" : "FAIL"} ${what}`);
  if (!holds) failed += 1;
};
const refuses = async (run, what) => {
  try {
    await run();
  } catch {
    return check(true, what);
  }
  check(false, what);
};
const same = (a, b) => valueKappa(a) === valueKappa(b);

const store = memoryStore();
const rootKappa = await storeKernel(store, linesPath);
const opened = openKernel(store, rootKappa);
const labels = async (at, count) => {
  const out = [];
  for (let i = 0; i < count; i++) out.push(await at(i));
  return out;
};
const functionKappas = await labels(opened.functionKappa, opened.counts.functions);
const staticKappas = await labels(opened.staticKappa, opened.counts.statics);
check(opened.root.schema === KERNEL_SCHEMA, `the root is a ${KERNEL_SCHEMA}`);
check(opened.counts.functions === 3 && opened.counts.statics === 2, "the root counts every function and static");
check(functionKappas[0] === functionKappas[1], "a function stored twice is one object");
check(opened.entry === 2n && opened.entries[0].name === "main" && opened.host.page === "65536", "the root gives the entry, entries, host and coverage");
check(OBJECTS_NAMED.every((name) => typeof opened.root[name] === "string" && store.get(opened.root[name])), "entries, host and coverage are objects of their own, named by κ");
check(same(await opened.function(2), caller) && same(await opened.static(0), statics[0]), "a function and a static read back by κ");
check(same(await opened.materialize(), kernel), "the materialized kernel is the kernel stored");
check(same(await opened.static(1), statics[1]), "an empty static reads back as a static");

// A table is one column of digests, each element's bytes the κ's digest, in table order.
const tableColumn = getChannels(store, opened.root.functions.kappa).digest;
const digests = new Uint8Array(functionKappas.flatMap((k) => [...digestOf(k)]));
check(tableColumn.count === 3 && tableColumn.content.length === digests.length && tableColumn.content.every((b, i) => b === digests[i]), "the function table's column is its digests in table order");

// The root does not grow with the kernel: a kernel of many functions has a root of the same size.
const many = record({
  entry: nat(0),
  functions: list(Array.from({ length: MANY }, (_, i) => record({ blocks: list([block([], R("Term.return", R("Operand.constant", R("Value.word", nat(i)))))]) }))),
  statics: list(statics),
});
const big = memoryStore();
const bigRoot = putKernel(big, many, fields);
// Only the count's digits differ (both entries are one digit).
const digitsMore = String(MANY).length - String(opened.counts.functions).length;
check(big.get(bigRoot).length === store.get(rootKappa).length + digitsMore, `a root of ${MANY} functions is a root of 3 but for the count's digits`);

// A table entry is read as a slice: only the frames over it are fetched, each checked against the column's κ.
const small = transportNamed(SMALL_FRAMES);
const fetched = [];
const frameCounts = new Map();
const counting = (label) => {
  const s = sourceOf(big.get(label), small);
  frameCounts.set(label, Math.ceil(s.length / s.frameSize));
  return { ...s, frame: (index) => (fetched.push(label), s.frame(index)) };
};
const sliced = openKernel(big, bigRoot, { source: counting });
const bigTable = getChannels(big, sliced.root.functions.kappa);
const digestColumn = columnKappa(bigTable.digest.content);
const frames = frameCounts.get(digestColumn);
const last = MANY - 1;
const lastFunction = await sliced.function(last);
check(frames > 1 && same(lastFunction, items(many.fields.functions)[last]) && fetched.filter((l) => l === digestColumn).length === 1, `function ${last} reads through one frame of the table's ${frames}`);

// A function's first block and block count are slices of the base column: the prefix sums of the block counts.
const blockCounts = [1, 1, 2];
const expectedBases = [0, 1, 2, 4];
const gotBases = await labels(opened.base, expectedBases.length);
const gotCounts = await labels(opened.blockCount, blockCounts.length);
check(gotBases.every((b, i) => b === BigInt(expectedBases[i])) && gotCounts.every((c, i) => c === blockCounts[i]), "base(i) and blockCount(i) read the prefix sums of the block counts, the total last");
const fetchedBefore = fetched.length;
check((await sliced.base(last)) === BigInt(last) && fetched.length - fetchedBefore <= 1, `function ${last}'s base reads through at most one frame`);
await refuses(() => opened.blockCount(3), "a block count past the table is refused");

// The same objects stored in another order, into another store, from the value rather than the lines.
const other = memoryStore();
const reversed = [...statics].reverse().map((s) => putPart(other, "static", s));
const backwards = [caller, square].map((f) => putPart(other, "function", f));
check(putKernel(other, kernel, fields) === rootKappa, "the root's κ is the same whatever order its objects were stored in");
check(reversed.reverse().every((k, i) => k === staticKappas[i]) && backwards[0] === functionKappas[2], "each object's κ is its content's alone");
check(other.objects.size === store.objects.size, "both stores hold the same objects");

// Every object read is checked against its κ.
const copy = () => {
  const altered = memoryStore();
  for (const [label, b] of store.objects) altered.objects.set(label, b);
  return altered;
};
const altered = copy();
altered.objects.set(functionKappas[2], new TextEncoder().encode("{}"));
const lazy = openKernel(altered, rootKappa);
check(same(await lazy.function(0), square), "an unaltered function reads while another is altered (nothing is read before it is asked for)");
await refuses(() => lazy.function(2), "an altered function is refused");
await refuses(() => lazy.function(3), "a function past the table is refused");
const forgedTable = copy();
const column = getChannels(store, opened.root.functions.kappa).digest;
forgedTable.objects.set(columnKappa(column.content), column.content.map((b, i) => (i === 0 ? b ^ 1 : b)));
await refuses(() => openKernel(forgedTable, rootKappa).function(0), "an altered table entry is refused");
altered.objects.set(rootKappa, new TextEncoder().encode("{}"));
await refuses(() => openKernel(altered, rootKappa), "an altered root is refused");

// Lines out of order or cut short are refused.
const badPath = join(dir, "bad.ndjson");
writeFileSync(badPath, `${[lines[3], lines[0], lines[5]].join("\n")}\n`);
await storeKernel(memoryStore(), badPath).then(() => check(false, "a function after a static is refused"), () => check(true, "a function after a static is refused"));
writeFileSync(badPath, `${lines.slice(0, 2).join("\n")}\n`);
await storeKernel(memoryStore(), badPath).then(() => check(false, "lines with no root are refused"), () => check(true, "lines with no root are refused"));

if (failed) {
  console.log(`${failed} failed`);
  process.exit(1);
}
console.log("all passed");
