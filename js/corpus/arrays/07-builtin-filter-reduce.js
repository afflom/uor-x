function main() {
  var a = [5, 8, 1, 12, 7, 4];
  var evens = a.filter(function (v) { return v % 2 === 0; });
  var sum = a.reduce(function (acc, v) { return acc + v; }, 0);
  var max = a.reduce(function (m, v) { return v > m ? v : m; });
  var concat = a.reduce(function (acc, v) { return acc + v; }, "");
  return [evens, sum, max, concat];
}
