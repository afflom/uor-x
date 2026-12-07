function main() {
  var xs = [0, -0, 1e-9, 0.3, -1, 2.5, 21.9, 22.1, -50, 709, 710.4, 711, Infinity, -Infinity, NaN];
  var out = [];
  for (var i = 0; i < xs.length; i++) {
    var x = xs[i];
    out.push([Math.sinh(x), Math.cosh(x), Math.tanh(x), Math.asinh(x), Math.acosh(Math.abs(x) + 1), Math.atanh(x / 1000), Math.cbrt(x)]);
  }
  out.push([Math.cbrt(27), Math.cbrt(-8), Math.cbrt(5e-324), Math.acosh(0.5), Math.atanh(1), Math.atanh(-1), Math.atanh(1.5)]);
  return out;
}
