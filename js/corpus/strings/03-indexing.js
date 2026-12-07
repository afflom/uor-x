function main() {
  var s = "abc";
  var out = [];
  for (var i = 0; i < 4; i++) out.push(s[i]);
  out.push(s["1"]);
  out.push(s.length === 3);
  return out;
}
