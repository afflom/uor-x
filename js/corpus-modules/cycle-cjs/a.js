exports.done = false;
exports.name = "a";
var b = require("./b");
exports.sawB = b.done;
exports.fromB = function () { return b.name; };
exports.done = true;
