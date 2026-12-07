function main() {
  var a = [1, 2, 3, 4];
  var seen = [];
  a.forEach(function (v, i) { seen.push(v * 10 + i); });
  var sq = a.map(function (v) { return v * v; });
  var withIdx = a.map(function (v, i, arr) { return arr.length - i; });
  return [seen, sq, withIdx, a];
}
