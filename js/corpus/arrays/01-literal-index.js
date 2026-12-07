function main() {
  var a = [10, 20, 30];
  a[1] = 21;
  a[0] += 1;
  var i = 2;
  a[i] = a[i] * 2;
  return [a, a.length, a[0], a["1"], a[3], a[-1], [].length, [[]].length];
}
