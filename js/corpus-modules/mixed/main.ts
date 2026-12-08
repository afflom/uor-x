// an ES module importing CommonJS modules; a module's own `this`, `module`
// and `exports`
import legacy = require("./legacy");
import * as data from "./data";

export function main() {
  return [legacy.greet("ts"), legacy.self, data.items.length, data.isModuleThis];
}
