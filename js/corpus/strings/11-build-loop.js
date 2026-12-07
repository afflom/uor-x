function main() {
  var s = "";
  for (var i = 0; i < 10; i++) {
    s += i;
    if (i % 3 === 2) s += "-";
  }
  var codes = 0;
  for (var j = 0; j < s.length; j++) codes += s.charCodeAt(j);
  return [s, s.length, codes];
}
