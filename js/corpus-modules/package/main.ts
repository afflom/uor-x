// a real package from npm (js/package.json): left-pad, a CommonJS module that
// replaces module.exports with a function, found by node's resolution and
// named by its package and version (left-pad@1.3.0/index.js)
import leftPad = require("left-pad");

export function main() {
  return [leftPad("7", 3, 0), leftPad("uor", 6), leftPad("x", 13, "ab"), leftPad("long enough", 4)];
}
