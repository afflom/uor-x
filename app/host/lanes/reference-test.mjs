#!/usr/bin/env node
// The width-1 reference runner (reference.mjs) on hand-built rules whose outcomes are worked out by hand below, each
// run on prism-code's model-eval and on the Verdant evaluator guest (openReference checks that both answer the same
// bytes). Exits 1 on any difference.
//
//   node app/host/lanes/reference-test.mjs [STORE_DIR]   (default: the workspace's store/)
import { canonicalJson } from "prism-code";
import { drive, openReference, packRequest, packValue, unpackValue } from "./reference.mjs";
import { ctor, list, nat, record, toJson } from "./value.mjs";

const [storeDir] = process.argv.slice(2);
const reference = await openReference(storeDir ? { store: storeDir } : {});

// Values, constructors named as the lanes snapshot names them.
const word = (n) => ctor("Rule::Value.word", nat(n));
const ok = (n) => ctor("Rule::Cell.outcome", ctor("Rule::Outcome.ok", word(n)));
const raised = (n) => ctor("Rule::Cell.outcome", ctor("Rule::Outcome.raised", word(n)));
const faulted = (fault) => ctor("Rule::Cell.outcome", ctor("Rule::Outcome.faulted", ctor(`Rule::Fault.${fault}`)));
const channel = (cells) => list(cells);
const words = (ns) => channel(ns.map(ok));
const channels = (...cs) => list(cs);
const rule = (name, ...a) => ctor(`Rule::Rule.${name}`, ...a);
const nats = (ns) => list(ns.map(nat));

// Types: an unsigned integer of `bits` bits, and IEEE 754 binary32 (8 exponent bits, 23 fraction bits).
const unsigned = (bits) => ctor("Rule::Ty.integer", nat(bits), false);
const BINARY32 = { exponent: 8, fraction: 23 };
const float32 = ctor("Rule::Ty.float", nat(BINARY32.exponent), nat(BINARY32.fraction));
const u32 = unsigned(32);
const u8 = unsigned(8);
// A binary32 value's bit pattern.
const bits32 = (x) => {
  const view = new DataView(new ArrayBuffer(Float32Array.BYTES_PER_ELEMENT));
  view.setFloat32(0, x);
  return view.getUint32(0);
};

// Kernels.
const register = (i) => ctor("Rule::Operand.register", nat(i));
const constant = (n) => ctor("Rule::Operand.constant", word(n));
const binary = (to, op, ty, a, b) => ctor("Rule::Stmt.binary", nat(to), ctor(`Rule::Op2.${op}`), ty, a, b);
const block = (statements, terminator) => record({ statements: list(statements), terminator });
// One function (Rule::Function) whose block 0 is the entry.
const kernel = (blocks) => record({ functions: list([record({ blocks: list(blocks) })]), entry: nat(0), statics: list([]) });
const goto = (target) => ctor("Rule::Term.goto", nat(target));
const branch = (condition, yes, no) => ctor("Rule::Term.branch", condition, nat(yes), nat(no));
const arm = (value, target) => record({ value: nat(value), target: nat(target) });
const switchOn = (given, arms, otherwise) => ctor("Rule::Term.switch", given, list(arms), nat(otherwise));
const effect = (operation, args, result, next) => ctor("Rule::Term.effect", operation, list(args), nat(result), nat(next));
const ret = (given) => ctor("Rule::Term.return", given);
const raise = (given) => ctor("Rule::Term.raise", given);
const unreachable = ctor("Rule::Term.unreachable");

const shown = (v) => canonicalJson(toJson(v));
let failed = 0;
async function check(name, got, expected, show = shown) {
  const [a, b] = [show(await got), show(expected)];
  if (a === b) console.log(`ok ${name}`);
  else {
    failed += 1;
    console.log(`FAILS ${name}\n  got:      ${a}\n  expected: ${b}`);
  }
}

// 1. An element-wise kernel with a switch, a branch and gotos: x = 7 is unreachable; otherwise x < 5 gives 2x, else
// x - 5. A lane visits at most four blocks (switch, compare, arithmetic, return), one per sweep, so four sweeps finish
// every lane. Inputs 0, 3, 5, 9, 7 give 0, 6, 0, 4 and the fault `unreachable`.
const SPECIAL = 7, LIMIT = 5, FACTOR = 2;
const elementWise = kernel([
  block([], switchOn(register(0), [arm(SPECIAL, 5)], 1)),
  block([binary(1, "lt", u32, register(0), constant(LIMIT))], branch(register(1), 2, 3)),
  block([binary(2, "mul", u32, register(0), constant(FACTOR))], goto(4)),
  block([binary(2, "sub", u32, register(0), constant(LIMIT))], goto(4)),
  block([], ret(register(2))),
  block([], unreachable),
]);
const LONGEST_PATH = 4;
await check(
  "element-wise kernel (switch, branch, goto, unreachable)",
  reference.run(rule("compose", rule("start", elementWise, nats([0])), rule("compose", rule("foldN", nat(LONGEST_PATH), elementWise, nat(0)), rule("settle", nat(0)))), channels(words([0, 3, 5, 9, 7]))),
  channels(channel([ok(0), ok(6), ok(0), ok(4), faulted("unreachable")])),
);

// 2. A tree fold of binary32 sums over 1e8, 1, -1e8, 1, 1. In binary32 1e8 is exact and 1e8 ± 1 rounds back to ±1e8,
// so the left-balanced tree ((1e8 + 1) + (-1e8 + 1)) + 1 = (1e8 - 1e8) + 1 = 1, where a fold from the left would give 2.
const HUGE = 1e8;
await check(
  "treeFold of binary32 additions, left-balanced",
  reference.run(rule("treeFold", ctor("Rule::Op2.add"), float32, nat(0)), channels(words([HUGE, 1, -HUGE, 1, 1].map(bits32)))),
  channels(words([bits32(1)])),
);

// 3. An inclusive scan of 8-bit additions over 250, 3, 4, 1: 250, 253, 257 mod 256 = 1, 2.
await check(
  "scan of 8-bit additions (wrapping)",
  reference.run(rule("scan", ctor("Rule::Op2.add"), u8, nat(0)), channels(words([250, 3, 4, 1]))),
  channels(words([250, 253, 1, 2])),
);

// 4. An affine permutation, index 2i + 1 mod 5, over 10, 20, 30, 40, 50: indices 1, 3, 0, 2, 4.
const affine = (scale, shift) => ctor("Rule::IndexMap.affine", nat(scale), nat(shift));
await check(
  "permute affine (2i + 1 mod n)",
  reference.run(rule("permute", nat(0), affine(2, 1)), channels(words([10, 20, 30, 40, 50]))),
  channels(words([20, 40, 10, 30, 50])),
);

// 5. The composing operators. A rotation by one is the affine map i + 1.
const rotate = (source) => rule("permute", nat(source), affine(1, 1));
// compose: rotate 1, 2, 3, 4 to 2, 3, 4, 1, then scan: 2, 5, 9, 10.
await check(
  "compose (rotate, then scan)",
  reference.run(rule("compose", rotate(0), rule("scan", ctor("Rule::Op2.add"), u8, nat(0))), channels(words([1, 2, 3, 4]))),
  channels(words([2, 5, 9, 10])),
);
// parallel: the rotation on the first channel, the second passed through.
await check(
  "parallel (rotate the first channel, keep the second)",
  reference.run(rule("parallel", nat(1), rotate(0), rule("columns", nats([0]))), channels(words([1, 2, 3]), words([7, 8, 9]))),
  channels(words([2, 3, 1]), words([7, 8, 9])),
);
// product: both arms on the same channels, the left's columns first: the two channels swapped.
await check(
  "product (columns 1, then columns 0)",
  reference.run(rule("product", rule("columns", nats([1])), rule("columns", nats([0]))), channels(words([1, 2, 3]), words([7, 8, 9]))),
  channels(words([7, 8, 9]), words([1, 2, 3])),
);
// coproduct on tags 0, 1, 0, 1: lanes tagged 0 take the left arm (the scan of 1, 2, 3, 4, which is 1, 3, 6, 10, at
// lanes 0 and 2), the others the right arm (the third channel, 9, 8, 7, 6, at lanes 1 and 3): 1, 8, 6, 6.
await check(
  "coproduct (scan where the tag is 0, the third channel elsewhere)",
  reference.run(rule("coproduct", nat(0), rule("scan", ctor("Rule::Op2.add"), u8, nat(1)), rule("columns", nats([2]))), channels(words([0, 1, 0, 1]), words([1, 2, 3, 4]), words([9, 8, 7, 6]))),
  channels(words([1, 8, 6, 6])),
);

// 6. firstAdmit: the first nonzero verdict's index, 2; with none, the lane count, 3.
await check("firstAdmit (earliest admitted index)", reference.run(rule("firstAdmit", rule("columns", nats([0]))), channels(words([0, 0, 1, 0, 1]))), channels(words([2])));
await check("firstAdmit (none admitted: the lane count)", reference.run(rule("firstAdmit", rule("columns", nats([0]))), channels(words([0, 0, 0]))), channels(words([3])));

// 7. A kernel with an effect, run by the host's drive: x = 0 raises x; otherwise the lane asks the host to "double" x
// and returns the answer plus one. Inputs 1, 0, 3 give 3, raised 0, 7, with two answers asked, whatever the slice.
const DOUBLE = "double";
const effectful = kernel([
  block([binary(3, "eq", u32, register(0), constant(0))], branch(register(3), 1, 2)),
  block([], raise(register(0))),
  block([], effect(DOUBLE, [register(0)], 4, 3)),
  block([binary(2, "add", u32, register(4), constant(1))], ret(register(2))),
]);
for (const count of [1, LONGEST_PATH]) {
  const asked = [];
  const answer = (operation, args) => {
    asked.push(operation);
    if (operation !== DOUBLE) throw new Error(`the kernel asked for ${operation}`);
    return word(nat(FACTOR) * args[0].a[0]);
  };
  await check(`drive with an effect (sweeps per round: ${count})`, drive(effectful, channels(words([1, 0, 3])), { count, answer, reference }), channels(channel([ok(3), raised(0), ok(7)])));
  await check(`drive asked the host twice (sweeps per round: ${count})`, asked, [DOUBLE, DOUBLE], JSON.stringify);
}

// 8. A request packs and unpacks to itself, by the layout.
const REQUEST = { kind: "named", member: { module: "Reference.Request", name: "Request" }, arguments: [] };
const given = { fields: { rule: rule("foldN", nat(LONGEST_PATH), elementWise, nat(0)), channels: channels(channel([raised(1), faulted("noChannel")])) } };
await check("a request packs and unpacks to itself", unpackValue(packRequest(given.fields.rule, given.fields.channels), REQUEST), given);
await check("packValue is packRequest", Buffer.from(packValue(given, REQUEST)).toString("hex"), Buffer.from(packRequest(given.fields.rule, given.fields.channels)).toString("hex"), String);

console.log(failed ? `${failed} checks fail` : "every check holds on model-eval and on the Verdant guest");
process.exitCode = failed ? 1 : 0;
