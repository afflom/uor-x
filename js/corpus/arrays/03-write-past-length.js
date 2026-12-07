function main() {
  var a = [1, 2];
  a[4] = 5;
  var r = [a.length, a[2], a[3], 2 in a, 4 in a];
  a.length = 1;
  r.push(a.length, a[1]);
  a[a.length] = "end";
  r.push(a);
  return r;
}
