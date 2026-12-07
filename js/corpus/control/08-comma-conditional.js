function main() {
  var log = [];
  var x = (log.push("a"), log.push("b"), 42);
  var y = x > 40 ? "big" : "small";
  var z = x > 50 ? "huge" : x > 40 ? "medium" : "tiny";
  var w = (0 ? log.push("no") : log.push("yes"));
  for (var i = 0, j = 5; i < j; i++, j--) log.push(i + j);
  return [x, y, z, w, log];
}
