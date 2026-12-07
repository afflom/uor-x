function main() {
  var a = [];
  var n1 = a.push(1);
  var n2 = a.push(2, 3);
  var p1 = a.pop();
  var p2 = a.pop();
  var p3 = a.pop();
  var p4 = a.pop();
  a.push("x");
  return [n1, n2, p1, p2, p3, p4, a, a.length];
}
