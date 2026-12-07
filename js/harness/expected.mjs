// Regenerate corpus/expected.tsv: each corpus program's outcome in node.
//   node harness/expected.mjs > corpus/expected.tsv   (run from js/)
// Tabs, newlines and backslashes in an outcome are escaped as \t \n \\,
// as the model's runner escapes them.
import fs from "node:fs";
import path from "node:path";
import { runInNode } from "./node-run.mjs";

export const escape = (s) => s.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n");
if (import.meta.url === `file://${process.argv[1]}`) {
  const root = "corpus";
  const files = [];
  for (const d of fs.readdirSync(root).sort()) {
    const dir = path.join(root, d);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).sort()) if (/\.[jt]s$/.test(f)) files.push(path.join(d, f));
  }
  for (const f of files) console.log(f + "\t" + escape(runInNode(fs.readFileSync(path.join(root, f), "utf8"), path.basename(f))));
}
