function main() {
  var xs = [0, -0, 1, -1, 0.5, 1e-10, 2, 10, 100, 709.78, 710, -745.2, 5e-324, Infinity, -Infinity, NaN];
  var out = [];
  for (var i = 0; i < xs.length; i++) {
    var x = xs[i];
    out.push([Math.exp(x), Math.expm1(x), Math.log(x), Math.log1p(x), Math.log2(x), Math.log10(x)]);
  }
  out.push([Math.log10(1000), Math.log2(8), Math.log2(1 / 1024), Math.exp(1) === Math.E, Math.log10(1e-5)]);
  return out;
}
