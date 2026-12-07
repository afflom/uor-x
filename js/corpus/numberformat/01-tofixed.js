function main() {
  var r = [];
  var xs = [0, -0, 1.005, 1.255, 2.5, -2.5, 0.000001, 123.456, 1e20, 1e21, -1e21, 0.5, 1.45, 8.345, 99.995, 5e-324, 1.7976931348623157e308];
  for (var i = 0; i < xs.length; i++) r.push(xs[i].toFixed(2));
  r.push((1.23456789).toFixed(0), (1.23456789).toFixed(10), (0.1).toFixed(20), (1 / 3).toFixed(100).length);
  r.push((-0.0001).toFixed(2), (NaN).toFixed(2), (Infinity).toFixed(1), (12.5).toFixed());
  try { (1).toFixed(101); r.push("no throw"); } catch (e) { r.push(e instanceof RangeError, e.name); }
  try { (1).toFixed(-1); r.push("no throw"); } catch (e) { r.push(e instanceof RangeError); }
  return r;
}
