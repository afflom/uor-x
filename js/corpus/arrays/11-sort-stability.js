function main() {
  var people = [];
  var names = ["ann", "bob", "cy", "dee", "eve", "fay", "gus", "hal", "ivy", "jo", "kim", "lu", "max"];
  for (var i = 0; i < names.length; i++) people.push({ n: names[i], g: i % 3 });
  var s = people.slice().sort(function (x, y) { return x.g - y.g; });
  var r = [s.map(function (p) { return p.n; }).join(",")];
  var d = people.slice().sort(function (x, y) { return y.g - x.g; });
  r.push(d.map(function (p) { return p.n; }).join(","));
  var nums = [5, 1, 4, undefined, 2, undefined, 3];
  r.push(nums.sort(function (a, b) { return b - a; }).join("|"));
  var mixed = [3, "10", 2, "1", undefined, 20];
  r.push(mixed.sort().join("|"));
  var ret = [3, 1, 2];
  r.push(ret.sort() === ret, [0, -0, -1].sort(function (a, b) { return a - b; }).map(function (z) { return 1 / z; }).join());
  var bools = [3, 1, 2].sort(function (a, b) { return a > b; });
  r.push(bools.length);
  r.push([10, 1, 5].reverse().join(), [1, 2, 3, 4].sort(function () { return 0; }).join());
  return r;
}
