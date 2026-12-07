function main() {
  var a = [1, 2];
  var b = a.concat(3, [4, [5, 6]], "s");
  var r = [b.length, b[4].length, b.join("|")];
  var aliased = a;
  aliased.push(9);
  r.push(a.length, a.slice(-2, -1).join(), a.slice(1, 1).length, a.slice().join());
  var m = [[1, 2], [3, 4]];
  var copy = m.slice();
  copy[0][0] = 99; copy[1] = "x";
  r.push(m[0][0], m[1].join());
  var n = [3, 1, 2];
  var mapped = n.map(function (x, i, arr) { arr[i + 1] = 0; return x; });
  r.push(mapped.join(), n.join());
  var grow = [1, 2, 3], seen = [];
  grow.forEach(function (x) { seen.push(x); if (grow.length < 6) grow.push(x * 10); });
  r.push(seen.join(), grow.join());
  var filt = [1, 2, 3, 4, 5].filter(function (x, i) { return i % 2 === 0; });
  r.push(filt.join(), [1, 2, 3].indexOf(3, -1), [1, 2, 3].lastIndexOf(1, -3), [1, 2, 1].lastIndexOf(1, -2));
  r.push(Array(3).length, Array(3, 4).length, new Array("3").length, Array.isArray(Array.prototype));
  return r;
}
