function main() {
  var xs = [1e21, 1e20, 123456789012345680000, 1e-7, 1e-6, 123e-20, 0.1 + 0.2, Math.pow(2, 53), Math.pow(2, 53) + 1,
    -1e-7, 1.5e300 * 1e10, 5e-324, 1.7976931348623157e308, 0.000001234, 100, 1 / 3, -0, 2e-7 * 5, 4.35, 0.5e-6];
  var r = [];
  for (var i = 0; i < xs.length; i++) r.push(String(xs[i]));
  r.push("" + (-1e21), (1e21).toString(), String(-Math.pow(2, 31)));
  return r;
}
