function main() {
  var xs = [0, -0, 0.25, -0.5, 0.75, 0.98, -1, 1, 1.0000000000000002, 2, 1e-30, Infinity, NaN];
  var out = [];
  for (var i = 0; i < xs.length; i++) out.push([Math.asin(xs[i]), Math.acos(xs[i]), Math.atan(xs[i])]);
  out.push([Math.atan2(0, -0), Math.atan2(-0, -0), Math.atan2(-0, 1), Math.atan2(1, 0), Math.atan2(-Infinity, -Infinity),
    Math.atan2(3, -4), Math.atan2(-1e-300, 1e300), Math.atan2(NaN, 1)]);
  return out;
}
