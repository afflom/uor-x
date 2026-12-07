function main() {
  var x = 10;
  x += 5; var a = x;
  x -= 3; var b = x;
  x *= 2; var c = x;
  x /= 8; var d = x;
  x %= 2; var e = x;
  var y = 6;
  y <<= 2; var f = y;
  y >>= 1; var g = y;
  y |= 1; var h = y;
  y &= 5; var i = y;
  y ^= 7; var j = y;
  var z = -8;
  z >>>= 28;
  return [a, b, c, d, e, f, g, h, i, j, z];
}
