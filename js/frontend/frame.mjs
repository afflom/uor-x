// The frame every uor-x module carries, its glossaries and its title, from its one source, tools/module.toml, as
// tools/project.py reads it (`project.py --frame` prints it as JSON).
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const project = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../tools/project.py");
const frame = JSON.parse(execFileSync("python3", [project, "--frame"], { encoding: "utf8" }));

/** A module's header: `\begin{lexlean}`, the frame's glossaries, `imports` and the frame's title. */
export const header = (name, imports) =>
  `\\begin{lexlean}{${name}}\n` +
  frame.glossaries.map((g) => `\\useglossary{${g}}\n`).join("") +
  imports.map((m) => `\\importmodule{${m}}\n`).join("") +
  `\\title{${frame.title}}\n\\begin{semanticmodule}\n`;
