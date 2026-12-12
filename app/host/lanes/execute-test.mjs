#!/usr/bin/env node
// Tests for the host executor (execute.mjs): hand-built rules covering every constructor of the rule language, and
// kernels with branches, switches, raises, faults and effects (waiting lanes answered by resume). Each rule runs on
// every backend this host has (wasm simd128, native) at takes 1, 2, 3, 7 and the backend's default; every run must
// give the same value, and that value must be the reference's, `Run::run 0` on the model (reference.mjs), when the
// reference can be opened. A rule that needs what is not lowered yet must refuse with NotLowered.
//
//   LEXLEAN=... node app/host/lanes/execute-test.mjs      (the reference needs the LexLean binary; see reference.mjs)
import { canonicalJson } from "prism-code";
import { execute, NotLowered } from "./execute.mjs";
import { openReference } from "./reference.mjs";
import { ctor, items, list, nat, record, toJson } from "./value.mjs";
import { closeBackends, openBackends } from "./width.mjs";

// Values, constructors named as the lanes snapshot names them.
const word = (n) => ctor("Rule::Value.word", nat(n));
const pointer = (a, o) => ctor("Rule::Value.pointer", nat(a), nat(o));
const loose = (n) => ctor("Rule::Value.loose", nat(n));
const okValue = (v) => ctor("Rule::Cell.outcome", ctor("Rule::Outcome.ok", v));
const ok = (n) => okValue(word(n));
const raised = (n) => ctor("Rule::Cell.outcome", ctor("Rule::Outcome.raised", word(n)));
const faulted = (fault) => ctor("Rule::Cell.outcome", ctor("Rule::Outcome.faulted", ctor(`Rule::Fault.${fault}`)));
const words = (ns) => list(ns.map(ok));
const channels = (...cs) => list(cs);
const rule = (name, ...a) => ctor(`Rule::Rule.${name}`, ...a);
const nats = (ns) => list(ns.map(nat));
const op2 = (name) => ctor(`Rule::Op2.${name}`);
const unsigned = (bits) => ctor("Rule::Ty.integer", nat(bits), false);
const signed = (bits) => ctor("Rule::Ty.integer", nat(bits), true);
const BINARY32 = { exponent: 8, fraction: 23 };
const float32 = ctor("Rule::Ty.float", nat(BINARY32.exponent), nat(BINARY32.fraction));
const address = (bytes) => ctor("Rule::Ty.address", nat(bytes));
const u32 = unsigned(32);
const u8 = unsigned(8);
const i16 = signed(16);
const bits32 = (x) => {
  const view = new DataView(new ArrayBuffer(Float32Array.BYTES_PER_ELEMENT));
  view.setFloat32(0, x);
  return view.getUint32(0);
};

// Kernels.
const register = (i) => ctor("Rule::Operand.register", nat(i));
const constant = (n) => ctor("Rule::Operand.constant", word(n));
const constantValue = (v) => ctor("Rule::Operand.constant", v);
const laneOperand = ctor("Rule::Operand.lane");
const unary = (to, op, ty, a) => ctor("Rule::Stmt.unary", nat(to), op, ty, a);
const binary = (to, op, ty, a, b) => ctor("Rule::Stmt.binary", nat(to), op2(op), ty, a, b);
const ternary = (to, op, ty, a, b, c) => ctor("Rule::Stmt.ternary", nat(to), ctor(`Rule::Op3.${op}`), ty, a, b, c);
const pick = (to, channel, index) => ctor("Rule::Stmt.pick", nat(to), nat(channel), index);
const lookup = (to, table, index) => ctor("Rule::Stmt.lookup", nat(to), list(table), index);
const caught = (to) => ctor("Rule::Stmt.caught", nat(to));
const allocate = (to, size, align) => ctor("Rule::Stmt.allocate", nat(to), size, align);
const block = (statements, terminator) => record({ statements: list(statements), terminator });
// A kernel of functions (each a list of blocks, block 0 its entry), entered at function `entry`; `kernel` is one function.
const kernelOf = (functions, entry = 0) => record({ functions: list(functions.map((blocks) => record({ blocks: list(blocks) }))), entry: nat(entry), statics: list([]) });
const kernel = (blocks) => kernelOf([blocks]);
const goto = (target) => ctor("Rule::Term.goto", nat(target));
const branch = (condition, yes, no) => ctor("Rule::Term.branch", condition, nat(yes), nat(no));
const arm = (value, target) => record({ value: nat(value), target: nat(target) });
const switchOn = (given, arms, otherwise) => ctor("Rule::Term.switch", given, list(arms), nat(otherwise));
const effect = (operation, args, result, next) => ctor("Rule::Term.effect", operation, list(args), nat(result), nat(next));
const ret = (given) => ctor("Rule::Term.return", given);
const raise = (given) => ctor("Rule::Term.raise", given);
const resumeUnwind = ctor("Rule::Term.resumeUnwind");
const unreachable = ctor("Rule::Term.unreachable");
const call = (callee, args, result, next) => ctor("Rule::Term.call", nat(callee), list(args), nat(result), nat(next), ctor("Rule::Unwind.continue"));
const affine = (scale, shift) => ctor("Rule::IndexMap.affine", nat(scale), nat(shift));
const gather = (from) => ctor("Rule::IndexMap.gather", nat(from));
// Lane states, for channels that hold lanes already.
const state = ({ index = 0, block: at = 0, registers = [], top = 1, raising = null, status = ctor("Rule::Status.running") }) =>
  ctor("Rule::Cell.lane", record({ index: nat(index), block: nat(at), registers: list(registers), stack: list([]), memory: list([]), top: nat(top), raising: raising ? ctor("Option.some", raising) : ctor("Option.none"), status }));
const waiting = (operation, args, result, next) => ctor("Rule::Status.waiting", operation, list(args), nat(result), nat(next));
const done = (outcome) => ctor("Rule::Status.done", outcome);

// start, then `count` sweeps, then settle.
const runKernel = (k, args, count) => rule("compose", rule("start", k, nats(args)), rule("compose", rule("foldN", nat(count), k, nat(0)), rule("settle", nat(0))));

// ---------------------------------------------------------------------------------------------------------------------
// The cases.

const SPECIAL = 7;
const LIMIT = 5;
const FACTOR = 2;
const elementWise = kernel([
  block([], switchOn(register(0), [arm(SPECIAL, 5)], 1)),
  block([binary(1, "lt", u32, register(0), constant(LIMIT))], branch(register(1), 2, 3)),
  block([binary(2, "mul", u32, register(0), constant(FACTOR))], goto(4)),
  block([binary(2, "sub", u32, register(0), constant(LIMIT))], goto(4)),
  block([], ret(register(2))),
  block([], unreachable),
]);
const LONGEST_PATH = 4;
const DOUBLE = "double";
const effectful = kernel([
  block([binary(3, "eq", u32, register(0), constant(0))], branch(register(3), 1, 2)),
  block([], raise(register(0))),
  block([], effect(DOUBLE, [register(0), laneOperand], 4, 3)),
  block([binary(2, "add", u32, register(4), constant(1))], ret(register(2))),
]);
// Faults and odd operands, each lane chooses a path by its input (a switch on register 0).
const faults = kernel([
  block([], switchOn(register(0), [arm(0, 1), arm(1, 2), arm(2, 3), arm(3, 4), arm(4, 5), arm(5, 6), arm(6, 7), arm(7, 8), arm(8, 9), arm(9, 10), arm(10, 11), arm(11, 12)], 13)),
  block([binary(1, "add", u32, register(9), constant(1))], ret(register(1))), // noRegister
  block([binary(1, "add", u32, register(1), constant(1))], ret(register(1))), // register 1: a pointer, notAWord
  block([binary(2, "eq", u32, register(1), constantValue(pointer(0, 0)))], ret(register(2))), // noAllocation
  block([binary(2, "eq", u32, constantValue(loose(9)), constantValue(loose(9)))], ret(register(2))), // loose == loose
  block([binary(2, "ne", u32, constantValue(loose(9)), constant(9))], ret(register(2))), // notAPointer
  block([unary(5, ctor("Rule::Op1.convert", u8), u32, constantValue(loose(300)))], ret(register(5))), // the address, wrapped
  block([unary(5, ctor("Rule::Op1.bitcast", address(8)), u32, register(0))], ret(register(5))), // a word to a loose address
  block([], goto(99)), // noBlock on the next sweep
  block([pick(5, 1, register(0))], ret(register(5))), // pick a raised cell: raised
  block([pick(5, 1, register(0)), pick(6, 7, register(0))], ret(register(5))), // noChannel
  block([lookup(5, [word(4), pointer(1, 2)], constant(1)), lookup(6, [word(4)], constant(3))], ret(register(5))), // a pointer from a table
  block([lookup(6, [word(4)], constant(3)), binary(7, "add", u32, register(6), constant(2))], ret(register(7))), // out of range: 0; setAt pads
  block([ternary(5, "select", u32, register(0), constant(11), register(1)), ternary(6, "fma", u32, register(0), constant(3), constant(4)), caught(7)], resumeUnwind), // notUnwinding
]);
const pickSource = list([ok(10), okValue(pointer(3, 4)), faulted("outOfBounds"), raised(5), ok(6), ok(7), ok(8), ok(9), raised(77), ok(10), ok(11), ok(12), ok(13), ok(14)]);
const faultInputs = channels(words([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]), list(Array.from({ length: 14 }, (_, i) => (i === 2 || i === 3 ? okValue(pointer(0, i)) : ok(i * 3)))));
const pickInputs = channels(words([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]), pickSource);

const unwinding = kernel([block([caught(1), binary(2, "add", u32, register(1), constant(1))], resumeUnwind)]);
const lanesUnwinding = channels(list([state({ registers: [word(1)], raising: word(41) }), state({ index: 1, registers: [word(2)] }), ok(3), state({ index: 2, registers: [], raising: pointer(0, 1) })]));

const mixed = list([ok(3), raised(9), ok(5), faulted("noChannel"), ok(250), okValue(pointer(1, 1)), ok(7)]);
const withLaneFirst = list([state({ registers: [word(1)] }), ok(2), ok(3), raised(4), ok(5)]);
const tagged = list([ok(0), ok(1), raised(2), ok(0), okValue(loose(3)), ok(4), ok(0), faulted("unreachable")]);

const CASES = [
  ["kernel: switch, branch, goto, unreachable", runKernel(elementWise, [0], LONGEST_PATH), channels(words([0, 3, 5, 9, 7]))],
  ["kernel: one sweep at a time (count 1, then 1000)", rule("compose", rule("start", elementWise, nats([0])), rule("compose", rule("foldN", nat(1), elementWise, nat(0)), rule("foldN", nat(1000), elementWise, nat(0)))), channels(words([0, 3, 5, 9, 7, 1, 2]))],
  ["kernel: faults and odd operands", runKernel(faults, [0, 1], 3), faultInputs],
  ["kernel: pick and lookup", runKernel(faults, [0], 3), pickInputs],
  ["kernel: two sweeps, lanes left running", rule("compose", rule("start", faults, nats([0, 1])), rule("foldN", nat(1), faults, nat(0))), faultInputs],
  ["kernel: start with failing arguments", rule("start", elementWise, nats([0, 1, 5])), channels(mixed, words([1, 2]))],
  ["kernel: caught and resumeUnwind", rule("foldN", nat(3), unwinding, nat(0)), lanesUnwinding],
  ["effects: start and sweep to waiting", rule("compose", rule("start", effectful, nats([0])), rule("foldN", nat(3), effectful, nat(0))), channels(words([1, 0, 3, 4]))],
  ["effects: resume with ok, raised and faulted replies", rule("compose", rule("resume", nat(0), nat(1)), rule("compose", rule("foldN", nat(2), effectful, nat(0)), rule("settle", nat(0)))),
    channels(list([state({ index: 0, block: 2, registers: [word(1)], status: waiting(DOUBLE, [word(1)], 4, 3) }), state({ index: 1, block: 2, registers: [word(2)], status: waiting(DOUBLE, [word(2)], 4, 3) }), state({ index: 2, block: 2, registers: [word(3)], status: waiting(DOUBLE, [word(3)], 4, 3) }), state({ index: 3, status: done(ctor("Rule::Outcome.ok", word(5))) }), ok(9)]), list([ok(2), raised(6), faulted("noBlock"), ok(1)]))],
  ["settle", rule("settle", nat(0)), channels(list([state({ status: done(ctor("Rule::Outcome.raised", word(3))) }), state({ index: 1 }), ok(4), state({ index: 3, status: done(ctor("Rule::Outcome.faulted", ctor("Rule::Fault.noBlock"))) })]))],
  ["columns (one missing)", rule("columns", nats([1, 0, 5])), channels(words([1, 2]), words([3, 4]))],
  ["permute affine", rule("permute", nat(0), affine(3, 1)), channels(mixed)],
  ["permute gather", rule("permute", nat(1), gather(0)), channels(list([ok(4), ok(1), raised(2), okValue(pointer(1, 1)), ok(100), faulted("noBlock")]), withLaneFirst)],
  ["permute gather from no channel", rule("permute", nat(0), gather(3)), channels(words([1, 2]))],
  ["scan plain", rule("scan", op2("add"), u8, nat(0)), channels(words([250, 3, 4, 1, 9, 200, 7]))],
  ["scan with failures", rule("scan", op2("add"), u8, nat(0)), channels(mixed)],
  ["scan with a lane first", rule("scan", op2("mul"), u8, nat(0)), channels(withLaneFirst)],
  ["scan of a shorter column", rule("scan", op2("add"), u8, nat(1)), channels(words([1, 2, 3, 4, 5, 6]), words([1, 2, 3]))],
  ["treeFold binary32, left-balanced", rule("treeFold", op2("add"), float32, nat(0)), channels(words([1e8, 1, -1e8, 1, 1].map(bits32)))],
  ["treeFold with failures", rule("treeFold", op2("max"), i16, nat(0)), channels(mixed)],
  ["treeFold of addresses", rule("treeFold", op2("add"), address(8), nat(0)), channels(words([1, 2, 3]))],
  ["treeFold of one lane", rule("treeFold", op2("add"), u8, nat(0)), channels(list([state({ registers: [word(1)] })]))],
  ["coproduct", rule("coproduct", nat(0), rule("scan", op2("add"), u8, nat(1)), rule("columns", nats([2]))), channels(tagged, words([1, 2, 3, 4, 5, 6, 7, 8]), words([9, 8, 7, 6, 5, 4, 3, 2]))],
  ["coproduct over trees (masked treeFold)", rule("coproduct", nat(0), rule("treeFold", op2("add"), u32, nat(1)), rule("product", rule("treeFold", op2("xor"), u8, nat(1)), rule("settle", nat(1)))), channels(tagged, words([1, 2, 3, 4, 5, 6, 7, 8]))],
  ["coproduct of kernels", rule("coproduct", nat(0), runKernel(elementWise, [1], LONGEST_PATH), rule("start", effectful, nats([1]))), channels(words([0, 1, 0, 1]), words([3, 9, 7, 2]))],
  ["firstAdmit", rule("firstAdmit", rule("columns", nats([0]))), channels(words([0, 0, 1, 0, 1]))],
  ["firstAdmit, none", rule("firstAdmit", rule("columns", nats([0]))), channels(words([0, 0, 0]))],
  ["firstAdmit, a raised verdict", rule("firstAdmit", rule("columns", nats([0]))), channels(list([ok(0), raised(3), ok(1)]))],
  ["firstAdmit under a mask", rule("coproduct", nat(0), rule("firstAdmit", rule("columns", nats([1]))), rule("columns", nats([1]))), channels(words([1, 0, 1, 0]), words([0, 0, 1, 1]))],
  ["compose, parallel, product", rule("compose", rule("product", rule("permute", nat(0), affine(1, 1)), rule("columns", nats([1]))), rule("parallel", nat(1), rule("scan", op2("add"), u8, nat(0)), rule("columns", nats([0, 1])))), channels(words([1, 2, 3, 4]), words([5, 6]))],
  ["parallel with sides of other lengths", rule("parallel", nat(1), rule("settle", nat(0)), rule("start", elementWise, nats([0]))), channels(words([1, 2, 3]), words([4, 5]))],
  ["no channels", rule("start", elementWise, nats([0])), channels()],
];
// Rules this executor must refuse.
const REFUSED = [
  ["allocate (lane memory)", runKernel(kernel([block([allocate(1, constant(4), constant(1))], ret(register(1)))]), [0], 1), channels(words([1]))],
  ["call (frames)", runKernel(kernelOf([[block([], call(1, [], 0, 1)), block([], ret(register(0)))], [block([], ret(register(0)))]]), [0], 1), channels(words([1]))],
];

// ---------------------------------------------------------------------------------------------------------------------

const shown = (v) => canonicalJson(toJson(v));
let failures = 0;
const fail = (what) => {
  failures += 1;
  console.log(`FAIL ${what}`);
};

let reference = null;
try {
  reference = await openReference({ verdant: false });
} catch (error) {
  console.log(`the reference is not available (${error.message.split("\n")[0]}); runs are compared with each other only`);
}
const { backends, missing } = await openBackends(["native", "wasm-simd128"]);
for (const { name, reason } of missing) console.log(`backend ${name} is absent: ${reason}`);
if (backends.length === 0) {
  console.log("FAIL no backend to run on");
  process.exit(1);
}
const TAKES = [1, 2, 3, 7];
const takes = [...TAKES.map((t) => [`take ${t}`, (n) => Math.min(n, t)]), ["default", undefined]];

for (const [name, r, given] of CASES) {
  const expected = reference ? shown(await reference.run(r, given)) : null;
  let first = expected;
  for (const backend of backends) {
    for (const [label, take] of takes) {
      let got;
      try {
        got = shown(await execute(backend, r, given, { take }));
      } catch (error) {
        fail(`${name} on ${backend.name} at ${label}: ${error.stack}`);
        continue;
      }
      first ??= got;
      if (got !== first) fail(`${name} on ${backend.name} at ${label}\n  got:      ${got}\n  expected: ${first}`);
    }
  }
  console.log(`ok ${name}${reference ? "" : " (no reference)"}`);
}
for (const [name, r, given] of REFUSED) {
  for (const backend of backends) {
    try {
      await execute(backend, r, given);
      fail(`${name} on ${backend.name} ran; it should refuse`);
    } catch (error) {
      if (error instanceof NotLowered) console.log(`ok ${name} refuses on ${backend.name}: ${error.message}`);
      else fail(`${name} on ${backend.name}: ${error.message}`);
    }
  }
}

// The host's drive on the executor: start, sweep, answer the waiting lanes, until settle leaves no lane.
const drive = async (backend, k, argChannels, count, answer, take) => {
  const SOURCE = nat(0);
  let lanes = items(await execute(backend, rule("start", k, nats(items(argChannels).map((_, i) => i))), argChannels, { take }))[0];
  for (;;) {
    lanes = items(await execute(backend, rule("foldN", nat(count), k, SOURCE), list([lanes]), { take }))[0];
    const cells = items(lanes);
    const asking = cells.map((cell) => cell.c === "Rule::Cell.lane" && cell.a[0].fields.status.c === "Rule::Status.waiting");
    if (asking.some(Boolean)) {
      const replies = cells.map((cell, i) => (asking[i] ? okValue(answer(...cell.a[0].fields.status.a)) : ok(0)));
      lanes = items(await execute(backend, rule("resume", SOURCE, nat(1)), list([lanes, list(replies)]), { take }))[0];
      continue;
    }
    const settled = await execute(backend, rule("settle", SOURCE), list([lanes]), { take });
    if (items(items(settled)[0]).every((cell) => cell.c !== "Rule::Cell.lane")) return settled;
  }
};
const doubled = (operation, args) => word(nat(FACTOR) * items(args)[0].a[0]);
const driven = shown(channels(list([ok(3), raised(0), ok(7)])));
for (const backend of backends)
  for (const [label, take] of takes)
    for (const count of [1, LONGEST_PATH]) {
      const got = shown(await drive(backend, effectful, channels(words([1, 0, 3])), count, doubled, take));
      if (got !== driven) fail(`the drive on ${backend.name} at ${label}, ${count} sweeps a round: ${got}`);
    }
console.log("ok the drive with an effect");

await closeBackends(backends);
console.log(failures ? `${failures} failures` : `every run agrees${reference ? " with the reference" : ""} on ${backends.map((b) => b.name).join(", ")}`);
process.exitCode = failures ? 1 : 0;
