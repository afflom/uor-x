function main() {
  var r = [];
  var xs = [0, -0, 1, 123.456, 0.000123456, 0.0000001234, 1e21, 123456789, 99.99, 9.995, 5e-324, -1.5];
  var ps = [1, 2, 3, 6, 10, 21];
  for (var i = 0; i < xs.length; i++) {
    var row = [];
    for (var j = 0; j < ps.length; j++) row.push(xs[i].toPrecision(ps[j]));
    r.push(row.join(" "));
  }
  r.push((123.456).toPrecision(), (0.1).toPrecision(100).length, (NaN).toPrecision(1000));
  try { (1).toPrecision(0); r.push("no throw"); } catch (e) { r.push(e instanceof RangeError); }
  return r;
}
