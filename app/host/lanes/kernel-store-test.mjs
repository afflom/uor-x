// A kernel stored as a graph of κ objects (kernel-store.mjs): stored from its lines one at a time, the same root
// whatever order its objects were stored in, read back lazily and whole, and every altered object refused. Run from
// app/host with LEXLEAN set (the content form reads the lanes snapshot):  node lanes/kernel-store-test.mjs
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kappa } from "prism-code";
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
const refuses = (run, what) => {
  try {
    run();
  } catch {
    return check(true, what);
  }
  check(false, what);
};
const same = (a, b) => valueKappa(a) === valueKappa(b);

const store = memoryStore();
const rootKappa = await storeKernel(store, linesPath);
const opened = openKernel(store, rootKappa);
check(opened.root.schema === KERNEL_SCHEMA, `the root is a ${KERNEL_SCHEMA}`);
check(opened.root.functions.length === 3 && opened.root.statics.length === 2, "the root names every function and static in table order");
check(opened.root.functions[0] === opened.root.functions[1], "a function stored twice is one object");
check(opened.entry === 2n && opened.entries[0].name === "main" && opened.host.page === "65536", "the root holds the entry, entries, host and coverage");
check(same(opened.function(2), caller) && same(opened.static(0), statics[0]), "a function and a static read back by κ");
check(same(opened.materialize(), kernel), "the materialized kernel is the kernel stored");
check(same(opened.static(1), statics[1]), "an empty static reads back as a static");

// The same objects stored in another order, into another store, from the value rather than the lines.
const other = memoryStore();
const reversed = [...statics].reverse().map((s) => putPart(other, "static", s));
const backwards = [caller, square].map((f) => putPart(other, "function", f));
check(putKernel(other, kernel, fields) === rootKappa, "the root's κ is the same whatever order its objects were stored in");
check(reversed.reverse().every((k, i) => k === opened.root.statics[i]) && backwards[0] === opened.root.functions[2], "each object's κ is its content's alone");
check(other.objects.size === store.objects.size, "both stores hold the same objects");

// Every object read is checked against its κ.
const altered = memoryStore();
for (const [label, b] of store.objects) altered.objects.set(label, b);
const target = opened.root.functions[2];
altered.objects.set(target, new TextEncoder().encode("{}"));
const lazy = openKernel(altered, rootKappa);
check(same(lazy.function(0), square), "an unaltered function reads while another is altered (nothing is read before it is asked for)");
refuses(() => lazy.function(2), "an altered function is refused");
refuses(() => lazy.function(3), "a function past the table is refused");
altered.objects.set(rootKappa, new TextEncoder().encode("{}"));
refuses(() => openKernel(altered, rootKappa), "an altered root is refused");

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
