function main() {
  var r = [];
  r.push([1, 2, 3, 4].reduce(function (a, b) { return a * 10 + b; }));
  r.push([1, 2, 3, 4].reduceRight(function (a, b) { return a * 10 + b; }));
  r.push([7].reduce(function () { return "never"; }));
  r.push([].reduce(function (a, b) { return a + b; }, "init"));
  try { [].reduce(function (a, b) { return a + b; }); r.push("no"); } catch (e) { r.push(e instanceof TypeError, e.name); }
  try { [].reduceRight(function (a, b) { return a + b; }); r.push("no"); } catch (e) { r.push(e instanceof TypeError); }
  var idx = [];
  ["a", "b", "c"].reduce(function (acc, v, i, arr) { idx.push(i + ":" + acc + v + arr.length); return acc + v; });
  r.push(idx.join(" "));
  var sparse = []; sparse[3] = 5; sparse[7] = 6;
  r.push(sparse.reduce(function (a, b) { return a + b; }));
  r.push([[1, 2], [3], []].reduce(function (a, b) { return a.concat(b); }, []).join());
  r.push([1, 2, 3].some(function (x) { return x > 2; }), [].every(function () { return false; }), [].some(function () { return true; }));
  r.push([5, 6, 7].find(function (x) { return x > 9; }), [5, 6, 7].findIndex(function (x) { return x === 6; }), [1, 0 / 0].indexOf(0 / 0), [1, 0 / 0].includes(0 / 0));
  r.push([1, 2, 3].fill(0, 1).join(), [1, 2, 3, 4].fill(9, -2, -1).join(), [-0].indexOf(0), [0].lastIndexOf(-0));
  return r;
}
