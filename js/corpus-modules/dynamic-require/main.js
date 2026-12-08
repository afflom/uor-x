// a require of anything but a string literal names no module the compiler
// can resolve: refused
exports.main = function () {
  var which = "./other";
  return require(which).value;
};
