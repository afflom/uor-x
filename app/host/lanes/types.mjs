// The rule language's types as the content form (host/blocks/shred.mjs) reads them, from the lanes snapshot: what a
// stored rule, cell, function or static is shredded and unshredded as.
import { typeOf } from "../blocks/shred.mjs";
import { snapshot } from "../model.mjs";

let types = null;
/** { rule, cell, function, static }: UorXLanes' Rule::Rule, Rule::Cell, Rule::Function and Rule::Static (read once). */
export function laneTypes() {
  if (!types) {
    const lanes = snapshot("lanes");
    types = {
      rule: typeOf(lanes, "Rule::Rule"),
      cell: typeOf(lanes, "Rule::Cell"),
      function: typeOf(lanes, "Rule::Function"),
      static: typeOf(lanes, "Rule::Static"),
    };
  }
  return types;
}
