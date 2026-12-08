// a.js and b.js require each other: b sees a's exports as they stand when b
// is required, before a has finished
var a = require("./a");
var b = require("./b");

exports.main = function () {
  return [a.done, b.done, b.sawA, a.sawB, a.fromB(), b.fromA()];
};
