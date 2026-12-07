function main() {
  var f = function fact(n) { return n <= 1 ? 1 : n * fact(n - 1); };
  var g = f;
  f = null;
  var outer = typeof fact;
  var h = function self() { return typeof self; };
  return [g(6), outer, h()];
}
