// Regenerate corpus/expected.tsv: each corpus program's outcome in node, or,
// for a program in corpus/refused.tsv (path<TAB>construct), the model's
// refusal of that construct: `undefined <construct>`. uor-x has no regular
// expressions, so a program that uses them is refused where node runs it.
//   node harness/expected.mjs > corpus/expected.tsv   (run from js/)
// Tabs, newlines and backslashes in an outcome are escaped as \t \n \\,
// as the model's runner escapes them.
import fs from "node:fs";
import path from "node:path";
import { runInNode } from "./node-run.mjs";

export const escape = (s) => s.replaceAll("\\", "\\\\").replaceAll("\t", "\\t").replaceAll("\n", "\\n");
if (import.meta.url === `file://${process.argv[1]}`) {
  const root = "corpus";
  const files = [];
  for (const d of fs.readdirSync(root).sort()) {
    const dir = path.join(root, d);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).sort()) if (f.endsWith(".js") || f.endsWith(".ts")) files.push(path.join(d, f));
  }
  const refused = new Map(fs.readFileSync(path.join(root, "refused.tsv"), "utf8").split("\n").filter(Boolean).map((l) => l.split("\t")));
  for (const f of files)
    console.log(f + "\t" + (refused.has(f) ? "undefined " + refused.get(f) : escape(runInNode(fs.readFileSync(path.join(root, f), "utf8"), path.basename(f)))));
}
