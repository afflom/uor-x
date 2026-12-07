function main() {
  var i = 0, sum = 0;
  while (i < 10) { sum += i; i++; }
  var j = 100, count = 0;
  do { count++; } while (j < 10);
  var k = 1;
  do { k *= 2; } while (k < 100);
  var w = 0;
  while (false) w = 1;
  return [sum, i, count, k, w];
}
