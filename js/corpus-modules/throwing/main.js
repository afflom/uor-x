// a module whose body throws is not kept: requiring it again runs it again
var tries = [];
function attempt() {
  try {
    return require("./flaky").value;
  } catch (e) {
    tries.push(e.message);
    return null;
  }
}

exports.main = function () {
  var first = attempt();
  var second = attempt();
  return [first, second, tries, require("./state").runs];
};
