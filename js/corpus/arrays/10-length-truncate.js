function main() {
  var a = [1, 2, 3, 4, 5];
  a.length = 2;
  var r = [a.join(), a[3], 3 in a];
  a.length = 4;
  r.push(a.join(), a.length, 2 in a, a.indexOf(undefined), a.includes(undefined));
  a[9] = "x";
  r.push(a.length, Object.keys(a).join(","));
  var b = []; b[2] = 1;
  var visited = 0; b.forEach(function () { visited++; });
  r.push(visited, b.map(function (v) { return v; }).length, b.join("-"), String(b));
  try { a.length = -1; r.push("no"); } catch (e) { r.push(e instanceof RangeError, e.name); }
  try { a.length = 1.5; r.push("no"); } catch (e) { r.push(e instanceof RangeError); }
  a.length = 0;
  r.push(a.length, a[0], a.pop(), a.length, [].shift());
  var c = [1, 2, 3];
  r.push(c.push(), c.unshift(0, -1), c.join(), c.length = "2", c.join());
  return r;
}
