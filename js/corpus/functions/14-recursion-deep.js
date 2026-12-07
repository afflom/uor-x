function ack(m, n) { return m === 0 ? n + 1 : n === 0 ? ack(m - 1, 1) : ack(m - 1, ack(m, n - 1)); }
function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
function isEven(n) { return n === 0 ? true : isOdd(n - 1); }
function isOdd(n) { return n === 0 ? false : isEven(n - 1); }
function hanoi(n, a, b, c, moves) { if (n === 0) return moves; hanoi(n - 1, a, c, b, moves); moves.push(a + c); return hanoi(n - 1, b, a, c, moves); }
function perms(xs) {
  if (xs.length <= 1) return [xs.join("")];
  var out = [];
  for (var i = 0; i < xs.length; i++) {
    var rest = xs.slice(0, i).concat(xs.slice(i + 1));
    var ps = perms(rest);
    for (var j = 0; j < ps.length; j++) out.push(xs[i] + ps[j]);
  }
  return out;
}
function main() {
  var fact = function f(n) { return n <= 1 ? 1 : n * f(n - 1); };
  return [ack(2, 3), ack(3, 2), fib(20), isEven(301), isOdd(301), hanoi(3, "A", "B", "C", []).join(" "), perms(["a", "b", "c"]), fact(20), fact(25)];
}
