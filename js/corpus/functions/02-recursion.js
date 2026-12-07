function fact(n) { return n <= 1 ? 1 : n * fact(n - 1); }
function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
function gcd(a, b) { return b === 0 ? a : gcd(b, a % b); }
function isEven(n) { return n === 0 ? true : isOdd(n - 1); }
function isOdd(n) { return n === 0 ? false : isEven(n - 1); }
function main() {
  return [fact(0), fact(5), fact(20), fact(25), fib(10), fib(15), gcd(84, 36), isEven(10), isOdd(7)];
}
