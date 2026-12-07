#!/usr/bin/env node
// Answer a request on prism-code's reference evaluator (model-eval.mjs), for comparison with the guest.
//
//   node app/host/reference.mjs PROJECT_DIR REQUEST_FILE
//
// uor-x's guest (app/guest) holds numbers as wide as their values, as the reference evaluator does, so a
// request the guest traps on and the reference evaluator answers is a defect of the guest. PROJECT_DIR is
// the LexLean project tools/closure.py wrote (OUT/<language>/app). host/check.mjs calls `referenceAnswer`
// when a guest traps.
import { readFileSync } from "node:fs";
import { journey } from "./prism.mjs";

const { modelProgram } = await journey("model-eval.mjs");

/** Answer `request` on the reference evaluator over `snapshot`, run to its end. */
export function referenceAnswer(snapshot, request) {
  // The reference evaluator's default step limit is a number of its own; a comparison runs to the end.
  return modelProgram(snapshot, { stepLimit: Infinity }).dispatch(request);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { runLexleanWasm } = await journey("lexlean-wasm.mjs");
  const [project, requestFile] = process.argv.slice(2);
  const taken = await runLexleanWasm(project, ["snapshot", "--all"]);
  if (taken.exit !== 0) throw new Error(`LexLean refused ${project}`);
  const answer = referenceAnswer(JSON.parse(taken.stdout.toString()), new Uint8Array(readFileSync(requestFile)));
  console.log(new TextDecoder().decode(answer));
}
