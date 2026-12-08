exports.done = false;
exports.name = "b";
var a = require("./a");
exports.sawA = [a.done, a.name, a.sawB];
exports.fromA = function () { return a.name + "/" + a.done; };
exports.done = true;
