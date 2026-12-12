#!/usr/bin/env node
// Tests for the host executor (execute.mjs): hand-built rules covering every constructor of the rule language, and
// kernels with branches, switches, calls through frames, raises and unwinding, faults, effects (waiting lanes answered
// by resume), lane memory with every memory fault, and every word op on words wider than their type. Each rule runs on
// every backend this host has (native, wasm simd128, webgpu) at takes 1, 2, 3, 7 and the backend's default; every run
// must give the same value, and that value must be the reference's, `Run::run 0` on the model (reference.mjs), when
// the reference can be opened.
//
//   LEXLEAN=... node app/host/lanes/execute-test.mjs [part]   (the reference needs the LexLean binary; see
//   reference.mjs; `part` runs only the cases whose name holds it; BACKENDS=native,webgpu picks backends)
import { canonicalJson, kappa } from "prism-code";
import { execute } from "./execute.mjs";
import { openKernel, putKernel } from "./kernel-store.mjs";
import { openReference } from "./reference.mjs";
import { ctor, items, list, nat, record, toJson } from "./value.mjs";
import { CONVERSIONS, OP1, OP2 } from "./rule.mjs";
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
const free = (at) => ctor("Rule::Stmt.free", at);
const advance = (to, base, ty, delta) => ctor("Rule::Stmt.advance", nat(to), base, ty, delta);
const addressOf = (to, given) => ctor("Rule::Stmt.address", nat(to), given);
const withAddress = (to, given, at) => ctor("Rule::Stmt.withAddress", nat(to), given, at);
const fromAddress = (to, at) => ctor("Rule::Stmt.fromAddress", nat(to), at);
const load = (to, ty, at) => ctor("Rule::Stmt.load", nat(to), ty, at);
const store = (ty, at, given) => ctor("Rule::Stmt.store", ty, at, given);
const copy = (target, source, count) => ctor("Rule::Stmt.copy", target, source, count);
const fill = (target, byte, count) => ctor("Rule::Stmt.fill", target, byte, count);
const compare = (to, ty, a, b, count) => ctor("Rule::Stmt.compare", nat(to), ty, a, b, count);
const plainByte = (v) => ctor("Rule::Byte.plain", nat(v));
const pieceByte = (a, o, part) => ctor("Rule::Byte.piece", nat(a), nat(o), nat(part));
const UNINIT = ctor("Rule::Byte.uninit");
const staticOf = (align, bytes) => record({ align: nat(align), bytes: list(bytes) });
const block = (statements, terminator) => record({ statements: list(statements), terminator });
// A kernel of functions (each a list of blocks, block 0 its entry), entered at function `entry`; `kernel` is one function.
const kernelOf = (functions, entry = 0, statics = []) => record({ functions: list(functions.map((blocks) => record({ blocks: list(blocks) }))), entry: nat(entry), statics: list(statics) });
const kernel = (blocks, statics = []) => kernelOf([blocks], 0, statics);
const goto = (target) => ctor("Rule::Term.goto", nat(target));
const branch = (condition, yes, no) => ctor("Rule::Term.branch", condition, nat(yes), nat(no));
const arm = (value, target) => record({ value: nat(value), target: nat(target) });
const switchOn = (given, arms, otherwise) => ctor("Rule::Term.switch", given, list(arms), nat(otherwise));
const effect = (operation, args, result, next) => ctor("Rule::Term.effect", operation, list(args), nat(result), nat(next));
const ret = (given) => ctor("Rule::Term.return", given);
const raise = (given) => ctor("Rule::Term.raise", given);
const resumeUnwind = ctor("Rule::Term.resumeUnwind");
const unreachable = ctor("Rule::Term.unreachable");
const CONTINUE = ctor("Rule::Unwind.continue");
const cleanup = (target) => ctor("Rule::Unwind.cleanup", nat(target));
const TERMINATE = ctor("Rule::Unwind.terminate");
const UNREACHABLE = ctor("Rule::Unwind.unreachable");
const call = (callee, args, result, next, unwind = CONTINUE) => ctor("Rule::Term.call", nat(callee), list(args), nat(result), nat(next), unwind);
const dispatch = (selector, callees, args, result, next, unwind = CONTINUE) => ctor("Rule::Term.dispatch", selector, nats(callees), list(args), nat(result), nat(next), unwind);
const frame = (registers, result, next, unwind = CONTINUE) => record({ registers: list(registers), result: nat(result), next: nat(next), unwind });
const affine = (scale, shift) => ctor("Rule::IndexMap.affine", nat(scale), nat(shift));
const gather = (from) => ctor("Rule::IndexMap.gather", nat(from));
// Lane states, for channels that hold lanes already.
const state = ({ index = 0, block: at = 0, registers = [], stack = [], top = 1, raising = null, status = ctor("Rule::Status.running") }) =>
  ctor("Rule::Cell.lane", record({ index: nat(index), block: nat(at), registers: list(registers), stack: list(stack), memory: list([]), top: nat(top), raising: raising ? ctor("Option.some", raising) : ctor("Option.none"), status }));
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

// Every word op on one type, on words in range and past it: a register holds a whole number, so an op can read a word
// wider than its type, and the model computes on the whole number. Lane i runs statement i mod the statement count
// (channel 0 names its block), on a = values[i / count] and b = values[i / count + i], so every op meets every a.
const BINARY64 = { exponent: 11, fraction: 52 };
const float64 = ctor("Rule::Ty.float", nat(BINARY64.exponent), nat(BINARY64.fraction));
const TARGETS = [unsigned(8), signed(8), unsigned(12), signed(32), unsigned(64), float32, float64, ctor("Rule::Ty.boolean"), address(8)];
function wordCase(name, ty, values) {
  const statements = [
    ...OP2.map((op) => binary(3, op, ty, register(1), register(2))),
    ...OP1.filter((op) => !CONVERSIONS.includes(op)).map((op) => unary(3, ctor(`Rule::Op1.${op}`), ty, register(1))),
    ternary(3, "fma", ty, register(1), register(2), register(1)),
    ...TARGETS.flatMap((target) => CONVERSIONS.map((op) => unary(3, ctor(`Rule::Op1.${op}`, target), ty, register(1)))),
  ];
  return wordKernelCase(name, statements, values);
}
function wordKernelCase(name, statements, values) {
  const count = statements.length;
  const k = kernel([block([], switchOn(register(0), statements.map((_, s) => arm(s, s + 1)), 0)), ...statements.map((s) => block([s], ret(register(3))))]);
  const lanes = Array.from({ length: count * values.length }, (_, i) => i);
  const a = lanes.map((i) => values[Math.floor(i / count)]);
  const b = lanes.map((i) => values[(Math.floor(i / count) + i) % values.length]);
  return [`word ops on ${name}, words past the type`, runKernel(k, [0, 1, 2], LONGEST_PATH), channels(words(lanes.map((i) => i % count)), words(a), words(b))];
}
const above = (bits, low) => (1n << BigInt(bits)) + BigInt(low);
const WIDE = 40;
const narrowValues = [0, 1, 5, 127, 128, 200, 255, 256, 300, 4095, 4096, 65535, above(WIDE, 3), above(WIDE, 255)];
const f32Values = [0, bits32(1.5), bits32(-2.25), bits32(1e30), bits32(Infinity), bits32(-Infinity), bits32(NaN), bits32(-0), 1, above(32, 0), above(32, bits32(1.5)), above(33, bits32(-3)), above(WIDE, bits32(Infinity)), above(WIDE, bits32(7.5))];
const WORD_CASES = [
  wordCase("u8", u8, narrowValues),
  wordCase("i8", signed(8), narrowValues),
  wordCase("u12", unsigned(12), narrowValues),
  wordCase("i12", signed(12), narrowValues),
  wordCase("i32", signed(32), [...narrowValues, above(31, 7), above(32, 9), above(33, 0)]),
  wordCase("binary32", float32, f32Values),
];

// Calls: a recursive sum 0 + 1 + ... + n, each lane as deep as its n.
const DEEPEST = 6;
const summing = kernel([
  block([binary(1, "eq", u32, register(0), constant(0))], branch(register(1), 1, 2)),
  block([], ret(constant(0))),
  block([binary(2, "sub", u32, register(0), constant(1))], call(0, [register(2)], 3, 3)),
  block([binary(4, "add", u32, register(3), register(0))], ret(register(4))),
]);
// Unwinding through frames of every kind, and dispatch; register 0 picks the path. Function 1 raises its argument,
// function 2 calls it under a cleanup that resumes the unwind, function 3 doubles its argument. `unwindFunctions(shift)`
// gives the four with every callee index moved by `shift`, for a kernel that holds other functions before them.
const CLEANED = 100;
const [RAISES, RESUMES, DOUBLES] = [1, 2, 3];
const unwindFunctions = (shift = 0) => {
  const [raises, resumes, doubles] = [RAISES, RESUMES, DOUBLES].map((f) => f + shift);
  return [
    [
      block([], switchOn(register(0), [arm(0, 1), arm(1, 2), arm(2, 3), arm(3, 4), arm(4, 5)], 6)),
      block([], call(raises, [register(0)], 1, 7, cleanup(8))), // 1: raise into a cleanup
      block([], call(raises, [register(0)], 1, 7, TERMINATE)), // 2: terminated
      block([], call(raises, [register(0)], 1, 7, UNREACHABLE)), // 3: unreachable
      block([], call(resumes, [register(0)], 1, 7, cleanup(8))), // 4: a cleanup that resumes the unwind into the next
      block([], call(raises, [register(0), laneOperand], 1, 7)), // 5: no frame stops it: raised
      block([binary(2, "sub", u32, register(0), constant(5))], dispatch(register(2), [doubles, raises], [register(0), register(2)], 6, 9, cleanup(8))), // 6: dispatch
      block([], ret(register(1))), // 7
      block([caught(2), binary(3, "add", u32, register(2), constant(CLEANED))], ret(register(3))), // 8: a cleanup
      block([], ret(register(6))), // 9
    ],
    [block([], raise(register(0)))],
    [block([], call(raises, [register(0)], 1, 1, cleanup(2))), block([], ret(register(1))), block([caught(2)], resumeUnwind)],
    [block([binary(1, "mul", u32, register(0), constant(2))], ret(register(1)))],
  ];
};
const unwinds = kernelOf(unwindFunctions());
// Lanes in several functions in one sweep, which a sweep runs as a program per function: register 0 picks a path in
// function 0, which calls function 1 (which calls function 2), calls function 2, jumps past its own blocks into
// function 1's first block (no call) in the sweep the lanes that called function 1 are in it, calls a function past
// the last (its entry is past every block) or jumps past every block.
const PAST = 100;
const crossing = kernelOf([
  [
    block([], switchOn(register(0), [arm(0, 1), arm(1, 2), arm(2, 3), arm(3, 4)], 5)),
    block([], call(1, [register(0)], 1, 6)),
    block([], call(2, [laneOperand], 1, 6)),
    block([binary(0, "add", u32, register(0), constant(1))], goto(7)),
    block([], call(PAST, [], 1, 6)),
    block([], goto(PAST)),
    block([], ret(register(1))),
    // A sweep later, while the lanes that called function 1 are in it.
    block([], goto(8)),
  ],
  [block([binary(1, "add", u32, register(0), constant(10))], call(2, [register(1)], 2, 1)), block([], ret(register(2)))],
  [block([binary(1, "mul", u32, register(0), constant(3))], goto(1)), block([], ret(register(1)))],
]);
const crossingInputs = channels(words([0, 1, 2, 3, 4, 5, 0, 2, 3, 1]));
// Lanes waiting inside calls, answered raised: the reply unwinds their frames.
const askingFrames = (i, stack) => state({ index: i, block: 2, registers: [word(i)], stack, status: waiting(DOUBLE, [word(i)], 4, 3) });
const framedLanes = channels(
  list([
    askingFrames(0, [frame([word(5), word(6)], 1, 0, cleanup(1))]),
    askingFrames(1, [frame([word(7)], 1, 0), frame([word(8)], 2, 0, TERMINATE)]),
    askingFrames(2, [frame([word(9)], 0, 0, UNREACHABLE)]),
    askingFrames(3, [frame([], 3, 0), frame([word(1)], 0, 0, cleanup(1))]),
    askingFrames(4, [frame([word(2)], 3, 0)]),
    askingFrames(5, [frame([word(3)], 3, 3)]),
  ]),
  list([raised(41), raised(42), raised(43), raised(44), raised(45), ok(46)]),
);
const resumeThenSweep = (k) => rule("compose", rule("resume", nat(0), nat(1)), rule("foldN", nat(2), k, nat(0)));

// Lane memory: each lane allocates two blocks (8 bytes aligned to 4, holding its index; 4 bytes holding 0x1234),
// then register 0 picks a path through loads, stores, frees, copies, fills, compares and address arithmetic, most of
// them ending in a fault of their own. Two statics come first: 1 2 3 4 at address 4, and 9, uninit, a piece at 8.
const u16 = unsigned(16);
const u64 = unsigned(64);
const i8 = signed(8);
const i32 = signed(32);
const MARK = 0x1234;
const STATIC_ADDRESS = 9;
// More bytes than a lane's region starts with, so the arena grows.
const LARGE = 300;
const atStatic = (allocation, offset) => constantValue(pointer(allocation, offset));
const memoryStatics = [staticOf(4, [1, 2, 3, 4].map(plainByte)), staticOf(8, [plainByte(9), UNINIT, pieceByte(0, 1, 0)])];
const PATHS = [
  [[load(3, u32, register(1))], 3],
  [[load(3, u64, register(1))], 3], // uninitialized
  [[load(3, u64, register(2))], 3], // outOfBounds
  [[free(register(2)), load(3, u16, register(2))], 3], // freed
  [[free(register(2)), free(register(2))], 1], // freed
  [[advance(3, register(1), i32, constant(0xffffffff))], 3], // outOfBounds
  [[advance(3, register(1), i32, constant(2)), load(4, u16, register(3))], 4],
  [[store(address(8), register(1), register(2)), load(3, address(8), register(1)), load(4, u16, register(3))], 4],
  [[store(address(8), register(1), register(2)), load(3, u32, register(1))], 3], // exposedAddress
  [[store(address(8), register(1), register(2)), advance(3, register(1), u32, constant(1)), load(4, address(4), register(3))], 4], // notAPointer
  [[addressOf(3, register(1)), fromAddress(4, register(3)), binary(5, "eq", u64, register(4), register(1))], 5],
  [[addressOf(3, register(2)), binary(4, "add", u64, register(3), constant(4)), fromAddress(5, register(4))], 5], // the end of an allocation
  [[store(u8, atStatic(0, 0), constant(1))], 1], // readOnly
  [[load(3, u32, atStatic(0, 0))], 3],
  [[load(3, u8, atStatic(1, 1))], 3], // uninitialized
  [[load(3, u32, atStatic(5, 0))], 3], // noAllocation
  [[load(3, u32, constantValue(loose(5)))], 3], // noAllocation
  [[load(3, u32, constant(7))], 3], // notAPointer
  [[fill(register(1), constant(0x1ab), constant(8)), load(3, u64, register(1))], 3],
  [[fill(register(1), constant(7), constant(9))], 1], // outOfBounds
  [[copy(register(2), atStatic(0, 0), constant(4)), load(3, u32, register(2))], 3],
  [[fill(register(1), constant(5), constant(8)), advance(3, register(1), u32, constant(2)), store(u16, register(1), constant(0x0102)), copy(register(3), register(1), constant(4)), load(4, u64, register(1))], 4], // overlapping
  [[compare(3, u8, register(1), register(2), constant(2))], 3],
  [[store(u16, register(1), constant(MARK)), compare(3, u16, register(1), register(2), constant(4))], 3], // uninitialized
  [[compare(3, u32, atStatic(0, 0), atStatic(0, 0), constant(4))], 3],
  [[withAddress(3, register(1), constant(0))], 3],
  [[addressOf(3, register(1)), binary(4, "add", u64, register(3), constant(3)), withAddress(5, register(1), register(4))], 5],
  [[unary(3, ctor("Rule::Op1.convert", address(8)), u64, constant(STATIC_ADDRESS))], 3],
  [[unary(3, ctor("Rule::Op1.convert", u16), address(8), register(1))], 3],
  [[binary(3, "ne", u32, register(1), register(2))], 3],
  [[advance(3, constantValue(loose(50)), i8, constant(0xfe))], 3],
  [[unary(3, ctor("Rule::Op1.bitcast", float32), address(8), register(1))], 3], // notAWord
  [[store(address(8), register(1), constant(5))], 1], // notAWord
  [[free(atStatic(0, 0))], 1], // readOnly
  [[advance(3, register(1), u32, constant(1)), free(register(3))], 1], // outOfBounds
  [[load(3, address(0), register(1))], 3], // notAPointer
  [[compare(3, u32, register(1), register(2), constant(9))], 3], // outOfBounds
  [[copy(register(1), register(2), constant(5))], 1], // outOfBounds
  [[allocate(3, constant(LARGE), constant(16)), fill(register(3), laneOperand, constant(LARGE)), compare(4, u8, register(3), register(1), constant(1))], 4], // the arena grows
  [[allocate(3, register(9), constant(1))], 3], // noRegister
];
const PREFIX = [allocate(1, constant(8), constant(4)), allocate(2, constant(4), constant(0)), store(u32, register(1), laneOperand), store(u16, register(2), constant(MARK))];
// The paths `from` to `to`, a lane each, every lane path i (register 0 is i - from).
function memoryKernel(from, to) {
  const paths = PATHS.slice(from, to);
  const blocks = [block(PREFIX, switchOn(register(0), paths.map((_, i) => arm(i, i + 1)), 0)), ...paths.map(([statements, result]) => block(statements, ret(register(result))))];
  return [kernel(blocks, memoryStatics), channels(words(paths.map((_, i) => i)))];
}
const PATHS_PER_KERNEL = 8;
const MEMORY_CASES = Array.from({ length: Math.ceil(PATHS.length / PATHS_PER_KERNEL) }, (_, part) => {
  const [k, given] = memoryKernel(part * PATHS_PER_KERNEL, (part + 1) * PATHS_PER_KERNEL);
  return [`memory: paths ${part * PATHS_PER_KERNEL} on`, runKernel(k, [0], LONGEST_PATH), given];
});
// A pointer stored through a pointer moved by register 0, which one lane holds as a word of WIDE bits (that lane's store
// is out of bounds, but every lane's piece part numbers are computed as wide as the offsets); then, a sweep later, a word
// stored over it and loaded back: the load reads the arena columns the first sweep wrote.
const SWEPT_WORD = 5;
const storedThenLoaded = kernel([
  block([allocate(1, constant(8), constant(8)), advance(2, register(1), u64, register(0)), store(address(8), register(2), register(1))], goto(1)),
  block([store(u32, register(1), constant(SWEPT_WORD)), load(3, u32, register(1))], ret(register(3))),
]);
// A function with no memory statements of its own reads lane memory: the address of a pointer its caller allocated, and
// a comparison of two pointers (each its allocation's base plus its offset).
const pointerElsewhere = kernelOf([
  [block([allocate(1, constant(8), constant(4)), allocate(2, constant(4), constant(0))], call(1, [register(1), register(2)], 3, 1)), block([], ret(register(3)))],
  [block([unary(2, ctor("Rule::Op1.convert", u64), address(8), register(0)), binary(3, "ne", u64, register(0), register(1)), binary(4, "add", u64, register(2), register(3))], ret(register(4)))],
]);
// Memory kept in the lanes between rules: one sweep, then the rest; and lanes left holding their memory.
const [persisting, persistingInput] = memoryKernel(PATHS_PER_KERNEL, 2 * PATHS_PER_KERNEL);
MEMORY_CASES.push(
  ["memory: kept between foldN rules", rule("compose", rule("start", persisting, nats([0])), rule("compose", rule("foldN", nat(1), persisting, nat(0)), rule("foldN", nat(LONGEST_PATH), persisting, nat(0)))), persistingInput],
  ["memory: a callee with no memory statements reads its caller's allocations", runKernel(pointerElsewhere, [0], LONGEST_PATH), channels(words([0, 1, 2]))],
  ["memory: a word loaded a sweep after a pointer was stored", runKernel(storedThenLoaded, [0], LONGEST_PATH), channels(words([0, above(WIDE, 0), 0]))],
  ["memory: lanes left holding memory", rule("compose", rule("start", persisting, nats([0])), rule("foldN", nat(1), persisting, nat(0))), persistingInput],
);

const CASES = [
  ["calls: a recursive sum", runKernel(summing, [0], (DEEPEST + 1) * LONGEST_PATH), channels(words([0, 1, 2, 3, 4, DEEPEST]))],
  ["calls: part way, stacks left in the lanes", rule("compose", rule("start", summing, nats([0])), rule("foldN", nat(DEEPEST), summing, nat(0))), channels(words([0, 1, 2, 3, 4, DEEPEST]))],
  ["calls: unwinding, dispatch", runKernel(unwinds, [0], 3 * LONGEST_PATH), channels(words([0, 1, 2, 3, 4, 5, 6, 7, 8]))],
  ["calls: lanes in several functions a sweep", runKernel(crossing, [0], 3 * LONGEST_PATH), crossingInputs],
  ["calls: lanes in several functions, a sweep at a time", rule("compose", rule("start", crossing, nats([0])), rule("compose", rule("foldN", nat(1), crossing, nat(0)), rule("compose", rule("foldN", nat(1), crossing, nat(0)), rule("foldN", nat(1), crossing, nat(0))))), crossingInputs],
  ["calls: raised replies unwind frames", resumeThenSweep(effectful), framedLanes],
  ["calls: raise and resumeUnwind on given stacks", rule("foldN", nat(3), unwinding, nat(0)), channels(list([state({ registers: [word(1)], raising: word(41), stack: [frame([word(3)], 0, 0, cleanup(0))] }), state({ index: 1, registers: [word(2)], raising: word(5), stack: [frame([], 0, 0, cleanup(0)), frame([word(4)], 1, 0)] })]))],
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
  ...MEMORY_CASES,
  ...WORD_CASES,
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
const { backends, missing } = await openBackends((process.env.BACKENDS ?? "native,wasm-simd128,webgpu").split(","));
for (const { name, reason } of missing) console.log(`backend ${name} is absent: ${reason}`);
if (backends.length === 0) {
  console.log("FAIL no backend to run on");
  process.exit(1);
}
const TAKES = [1, 2, 3, 7];
const takes = [...TAKES.map((t) => [`take ${t}`, (n) => Math.min(n, t)]), ["default", undefined]];

// `node execute-test.mjs <part>` runs only the cases whose name holds <part>.
const only = process.argv[2] ?? "";
for (const [name, r, given] of CASES.filter(([name]) => name.includes(only))) {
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

// A stored kernel (kernel-store.mjs), run as opened: the unwinding kernel's functions between two functions no lane
// reaches, entered at function 1. A function is loaded when a lane first stands in it, so the unreached ones never
// are, and none twice, even over two runs; every run must give what the same rule on the whole kernel gives, block
// numbers included (the part-way runs leave lanes at callees' entries and in frames).
const UNREACHED = [[block([], goto(1)), block([], ret(constant(0)))], [block([], unreachable)]];
const storedFunctions = [UNREACHED[0], ...unwindFunctions(1), UNREACHED[1]];
const ENTERED = 1;
const reachedFunctions = Array.from({ length: unwindFunctions().length }, (_, f) => f + ENTERED);
const objects = new Map();
const kernelStore = { get: (label) => objects.get(label) ?? null, put: (bytes) => (objects.set(kappa(bytes), bytes), kappa(bytes)) };
const storedKernel = kernelOf(storedFunctions, ENTERED);
const storedRoot = putKernel(kernelStore, storedKernel, { entries: [], host: {}, coverage: {} });
const startStored = (k) => rule("start", k, nats([0]));
const STORED_CASES = [
  ["to the end", (k) => runKernel(k, [0], 3 * LONGEST_PATH), reachedFunctions],
  ["one sweep", (k) => rule("compose", startStored(k), rule("foldN", nat(1), k, nat(0))), [ENTERED]],
  ["two sweeps, lanes at callees' entries", (k) => rule("compose", startStored(k), rule("foldN", nat(2), k, nat(0))), [ENTERED]],
  ["three sweeps, lanes in frames", (k) => rule("compose", startStored(k), rule("foldN", nat(3), k, nat(0))), reachedFunctions],
  ["started only", startStored, []],
];
const storedInput = channels(words([0, 1, 2, 3, 4, 5, 6, 7, 8]));
for (const [name, ruleOf, expectedLoads] of STORED_CASES) {
  const whole = ruleOf(storedKernel);
  const expected = reference ? shown(await reference.run(whole, storedInput)) : shown(await execute(backends[0], whole, storedInput));
  for (const backend of backends)
    for (const [label, take] of takes) {
      const opened = openKernel(kernelStore, storedRoot);
      const loads = [];
      const counted = {
        ...opened,
        function: (i) => {
          loads.push(i);
          return opened.function(i);
        },
      };
      const what = `the stored kernel, ${name}, on ${backend.name} at ${label}`;
      // Run twice on the one opened kernel: the second run loads nothing more.
      let got;
      try {
        for (let run = 0; run < 2; run += 1) {
          got = shown(await execute(backend, ruleOf(counted), storedInput, { take }));
          if (got !== expected) fail(`${what}, run ${run}\n  got:      ${got}\n  expected: ${expected}`);
        }
      } catch (error) {
        fail(`${what}: ${error.stack}`);
        continue;
      }
      const sorted = [...loads].sort((a, b) => a - b);
      if (sorted.join() !== expectedLoads.join()) fail(`${what}: loaded functions ${sorted.join(", ")}, not ${expectedLoads.join(", ")}`);
    }
  console.log(`ok the stored kernel, ${name}`);
}

// A rule nested deeper than any host stack: a compose chain DEEP rules long, nested to the left and to the right, of
// `columns [0]` (the identity on one channel, which runs no block program, so the chain costs host steps only) around
// one settle over a channel of lanes, some done. The chain gives what that one settle gives; the reference runs the
// one settle (its model walks a rule on the host's stack, so it is not asked for the chain itself).
const DEEP = 100000;
const settleOnce = rule("settle", nat(0));
const identity = rule("columns", nats([0]));
const chains = [
  ["to the left", (inner) => rule("compose", inner, identity)],
  ["to the right", (inner) => rule("compose", identity, inner)],
];
const lanesToSettle = channels(list([state({ status: done(ctor("Rule::Outcome.raised", word(3))) }), state({ index: 1 }), ok(4), state({ index: 3, status: done(ctor("Rule::Outcome.ok", word(5))) })]));
const settledOnce = reference ? shown(await reference.run(settleOnce, lanesToSettle)) : shown(await execute(backends[0], settleOnce, lanesToSettle));
for (const [side, link] of chains) {
  let chain = settleOnce;
  for (let i = 1; i < DEEP; i += 1) chain = link(chain);
  for (const backend of backends) {
    const got = shown(await execute(backend, chain, lanesToSettle));
    if (got !== settledOnce) fail(`a settle in ${DEEP} rules composed ${side} on ${backend.name}\n  got:      ${got}\n  expected: ${settledOnce}`);
  }
  console.log(`ok a settle in ${DEEP} rules composed ${side}`);
}

await closeBackends(backends);
console.log(failures ? `${failures} failures` : `every run agrees${reference ? " with the reference" : ""} on ${backends.map((b) => b.name).join(", ")}`);
process.exitCode = failures ? 1 : 0;
