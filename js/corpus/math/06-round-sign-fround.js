function main() {
  var xs = [0, -0, 0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 0.49999999999999994, -0.49999999999999994, 4503599627370495.5,
    -4503599627370497, 1.7976931348623157e308, 5e-324, -5e-324, 0.1, 16777217, 3.4028235677973366e38, 1e-46, Infinity, NaN];
  var out = [];
  for (var i = 0; i < xs.length; i++) out.push([Math.round(xs[i]), Math.sign(xs[i]), Math.fround(xs[i])]);
  out.push([Math.round("2.5"), Math.sign("-3"), Math.fround(null), Math.round(), Math.sign(true)]);
  return out;
}
