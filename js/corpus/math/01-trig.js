function main() {
  var xs = [0, -0, 0.5, -1, 1.5707963267948966, 3.141592653589793, 4.71238898038469, 1e5, -123456.789, 1e22, 1.7976931348623157e308, Infinity, NaN];
  var out = [];
  for (var i = 0; i < xs.length; i++) out.push([Math.sin(xs[i]), Math.cos(xs[i]), Math.tan(xs[i])]);
  return out;
}
