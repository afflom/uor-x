// The rule language's types as the content form (host/blocks/shred.mjs) reads them, from the lanes snapshot: what a
// stored rule, cell, function or static is shredded and unshredded as.
import { typeOf } from "../blocks/shred.mjs";
import { snapshot } from "../model.mjs";

/**
 * The lanes member's snapshot every lanes reader takes: its reference application's scope (reference.lexlean.toml,
 * tools/project.py --scope lanes reference), which reads the rule language's modules (src/) as the member's own
 * project does and the reference application's besides, so one LexLean run gives a process both the rule language's
 * types and the reference runner's model (reference.mjs).
 */
export const lanesSnapshot = () => snapshot("lanes", "reference.lexlean.toml");

let types = null;
/** { rule, cell, function, static }: UorXLanes' Rule::Rule, Rule::Cell, Rule::Function and Rule::Static (read once). */
export function laneTypes() {
  if (!types) {
    const lanes = lanesSnapshot();
    types = {
      rule: typeOf(lanes, "Rule::Rule"),
      cell: typeOf(lanes, "Rule::Cell"),
      function: typeOf(lanes, "Rule::Function"),
      static: typeOf(lanes, "Rule::Static"),
    };
  }
  return types;
}
