function main() {
  var fs = [];
  for (var i = 0; i < 3; i++) {
    fs.push((function (k) { return function () { return k * 10; }; })(i));
  }
  var shared = [];
  for (var j = 0; j < 3; j++) shared.push(function () { return j; });
  var v = (function () { var hidden = 5; return hidden * 2; })();
  return [fs[0](), fs[1](), fs[2](), shared[0](), shared[1](), v, typeof hidden];
}
