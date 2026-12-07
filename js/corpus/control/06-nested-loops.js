function main() {
  var table = [];
  for (var i = 1; i <= 4; i++) {
    var row = [];
    var j = 1;
    while (j <= i) {
      row.push(i * j);
      j++;
    }
    table.push(row);
  }
  var primes = [];
  for (var n = 2; n < 40; n++) {
    var isPrime = true;
    for (var d = 2; d * d <= n; d++) if (n % d === 0) { isPrime = false; break; }
    if (isPrime) primes.push(n);
  }
  return [table, primes];
}
