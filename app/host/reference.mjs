#!/usr/bin/env node
// Answer a request on prism-code's reference evaluator (model-eval.mjs), for comparison with the guest.
//
//   node app/host/reference.mjs CATALOG STORE LANGUAGE REQUEST_FILE
//
// uor-x's guest (app/guest) holds numbers as wide as their values, as the reference evaluator does, so a
// request the guest traps on and the reference evaluator answers is a defect of the guest. The model is the
// one the language's κ-root reaches, read back from the κ store (host/kappa.mjs snapshotOf), so both
// evaluators run the same objects. host/check.mjs calls `referenceAnswer` when a guest traps.
import { readFileSync } from "node:fs";
import { snapshotOf } from "./kappa.mjs";
import { journey } from "./prism.mjs";
import { folderStore, ROOT_OF } from "./verdant.mjs";

const { modelProgram } = await journey("model-eval.mjs");

/** Answer `request` on the reference evaluator over `snapshot`, run to its end. */
export function referenceAnswer(snapshot, request) {
  // The reference evaluator's default step limit is a number of its own; a comparison runs to the end.
  return modelProgram(snapshot, { stepLimit: Infinity }).dispatch(request);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [catalogPath, storeDir, language, requestFile] = process.argv.slice(2);
  const { roots } = JSON.parse(readFileSync(catalogPath, "utf8"));
  const label = roots[ROOT_OF[language] ?? language] ?? roots.all;
  const { snapshot } = snapshotOf(label, folderStore(storeDir));
  const answer = referenceAnswer(snapshot, new Uint8Array(readFileSync(requestFile)));
  console.log(new TextDecoder().decode(answer));
}
