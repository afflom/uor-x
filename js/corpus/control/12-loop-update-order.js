function main() {
  var log = [];
  for (var i = (log.push("init"), 0); log.push("test" + i), i < 2; log.push("upd" + i), i++) {
    log.push("body" + i);
    if (i === 0) continue;
  }
  var x = 0, y = 10;
  while (x++ < 3 && y-- > 8) {}
  var c = 0;
  do c++; while (c < 0);
  var s = 0;
  for (var a = 0, b = 10; a < b; a += 3, b -= 2) s += a * b;
  return [log.join(","), x, y, c, s, a, b];
}
