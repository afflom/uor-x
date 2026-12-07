function main() {
  var r = [];
  var xs = [0, -0, 1, 123456, 0.00015, 1.5e300, 5e-324, -9.995, 1e21, 0.1 + 0.2, 25, 255.5];
  for (var i = 0; i < xs.length; i++) r.push(xs[i].toExponential(), xs[i].toExponential(0), xs[i].toExponential(3));
  r.push((1.25).toExponential(1), (1.35).toExponential(1), (123.456).toExponential(20), (2 / 3).toExponential(100).length);
  r.push((NaN).toExponential(200), (-Infinity).toExponential(2));
  try { (1).toExponential(101); r.push("no throw"); } catch (e) { r.push(e instanceof RangeError); }
  return r;
}
