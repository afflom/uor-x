function main() {
  var r = [];
  var xs = [0, -0, 1, -1, 255, 0.5, 0.1, -0.1, 1 / 3, 3.14159, 1e21, 2 ** 53 + 2, 1e300, 5e-324, 123.456, -987654.321, 0.000001];
  var radices = [2, 3, 8, 16, 36];
  for (var i = 0; i < xs.length; i++) {
    var row = [];
    for (var j = 0; j < radices.length; j++) row.push(xs[i].toString(radices[j]));
    r.push(row.join(" "));
  }
  r.push((255).toString(), (255).toString(10), (255).toString(undefined), NaN.toString(2), (-Infinity).toString(16));
  try { (1).toString(1); r.push("no throw"); } catch (e) { r.push(e instanceof RangeError); }
  try { (1).toString(37); r.push("no throw"); } catch (e) { r.push(e instanceof RangeError); }
  return r;
}
