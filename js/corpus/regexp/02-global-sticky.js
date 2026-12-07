function main() {
  var r = [];
  var re = /o/g, m;
  while ((m = re.exec("foo boo")) !== null) r.push(m.index, re.lastIndex);
  r.push(re.lastIndex);
  var empty = /a*/g, out = [];
  for (var k = 0; k < 6; k++) {
    var e = empty.exec("baac");
    if (e === null) break;
    out.push(e[0] + "@" + e.index);
    if (e[0] === "") empty.lastIndex++;
  }
  r.push(out.join(","));
  var y = /\d/y;
  r.push(y.test("1a2"), y.lastIndex, y.test("1a2"), y.lastIndex, y.test("1a2"), y.lastIndex);
  y.lastIndex = 2;
  r.push(y.exec("1a2")[0], y.lastIndex);
  var g = /x/g;
  g.lastIndex = 10;
  r.push(g.test("xx"), g.lastIndex);
  var notGlobal = /x/;
  notGlobal.lastIndex = 1;
  r.push(notGlobal.exec("x").index, notGlobal.lastIndex);
  var gy = /a/gy;
  r.push("aab".replace(gy, "-"), "baa".replace(gy, "-"), "aaba".match(gy));
  return r;
}
