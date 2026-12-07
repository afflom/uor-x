function main() {
  var before = typeof later;
  var beforeVal = later();
  var v1 = x;
  var x = 5;
  var v2 = x;
  function later() { return "hoisted"; }
  var inner = (function () {
    var r = y;
    if (false) { var y = 1; }
    return r;
  })();
  return [before, beforeVal, v1, v2, inner];
}
