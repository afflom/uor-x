function main() {
  var n = 0 / 0;
  var inf = 1 / 0;
  return [n, inf, -inf, inf - inf, inf * 0, n === n, n !== n, n < 1, n > 1, n == n,
          inf > 1e308, -inf < -1e308, inf === inf + 1, n + 1];
}
