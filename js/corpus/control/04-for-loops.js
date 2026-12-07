function main() {
  var out = [];
  for (var i = 0; i < 5; i++) out.push(i * i);
  for (var j = 10; j > 0; j -= 3) out.push(j);
  var n = 0;
  for (;;) { if (++n > 4) break; }
  out.push(n);
  for (var a = 0, b = 10; a < b; a++, b--) {}
  out.push(a, b);
  return out;
}
