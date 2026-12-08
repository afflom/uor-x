// Regenerate corpus/expected.tsv: each corpus program's outcome in node, or,
// for a program in corpus/refused.tsv (path<TAB>construct), the model's
// refusal of that construct: `undefined <construct>`. uor-x has no regular
// expressions, so a program that uses them is refused where node runs it.
//   node harness/expected.mjs > corpus/expected.tsv   (run from js/)
// Tabs, newlines and backslashes in an outcome are escaped as \t \n \\,
// as every table of the corpus is written (harness/guest/run.mjs reads them back).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNode } from "./node-run.mjs";

export const escape = (s) => s.replaceAll("\\", "\\\\").replaceAll("\t", "\\t").replaceAll("\n", "\\n");
/** The text `escape` was given: each escaped backslash splits it, and \t and \n are read in the parts between. */
export const unescape = (s) => s.split("\\\\").map((part) => part.replaceAll("\\t", "\t").replaceAll("\\n", "\n")).join("\\");
export const CORPUS = path.join(path.dirname(fileURLToPath(import.meta.url)), "../corpus");
const refused = new Map(fs.readFileSync(path.join(CORPUS, "refused.tsv"), "utf8").split("\n").filter(Boolean).map((l) => l.split("\t")));

/** The outcome expected of corpus/`file`: { refused: construct } or { observed: node's observer text }. */
export function expectedOf(file) {
  if (refused.has(file)) return { refused: refused.get(file) };
  return { observed: runInNode(fs.readFileSync(path.join(CORPUS, file), "utf8"), path.basename(file)) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = [];
  for (const d of fs.readdirSync(CORPUS).sort()) {
    const dir = path.join(CORPUS, d);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).sort()) if (f.endsWith(".js") || f.endsWith(".ts")) files.push(path.join(d, f));
  }
  for (const f of files) {
    const e = expectedOf(f);
    console.log(f + "\t" + ("refused" in e ? "undefined " + e.refused : escape(e.observed)));
  }
}
