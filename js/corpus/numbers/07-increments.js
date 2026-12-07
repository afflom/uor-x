function main() {
  var i = 5;
  var a = i++;
  var b = ++i;
  var c = i--;
  var d = --i;
  var o = { n: 1 };
  var e = o.n++;
  var arr = [10];
  var f = ++arr[0];
  var s = "4";
  s++;
  return [a, b, c, d, i, e, o.n, f, arr[0], s];
}
