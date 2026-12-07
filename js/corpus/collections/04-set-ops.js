function main() {
  var r = [];
  var s = new Set();
  r.push(s.add(1) === s, s.add(1).add(2).size);
  r.push(s.has(1), s.has("1"), s.delete(1), s.delete(1), s.size);
  var letters = new Set("hello");
  var out = [];
  letters.forEach(function (v, v2, self) { out.push(v + v2 + (self === letters)); });
  r.push(out.join(" "), letters.size);
  var copy = new Set(letters);
  copy.add("z");
  r.push(copy.size, letters.size);
  var fromMap = new Set(new Map([[1, "a"]]));
  r.push(fromMap.size);
  var a = new Set([1, 2, 3, 4]), b = new Set([3, 4, 5]);
  function list(x) { var o = []; x.forEach(function (v) { o.push(v); }); return o.join(); }
  r.push(list(a.union(b)), list(a.intersection(b)), list(a.difference(b)), list(a.symmetricDifference(b)));
  r.push(a.isSubsetOf(b), new Set([3]).isSubsetOf(b), a.isSupersetOf(new Set([1, 2])), a.isDisjointFrom(new Set([9])));
  r.push(Set.prototype.keys === Set.prototype.values);
  return r;
}
