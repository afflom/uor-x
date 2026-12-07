function units(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i).toString(16));
  return out.join(" ");
}
function main() {
  var cases = ["abc", "😀", "\ud83d", "\ude00", "a\ude00\ud83db", "\ud83d😀", ""];
  var out = [];
  for (var i = 0; i < cases.length; i++) out.push(cases[i].isWellFormed(), units(cases[i].toWellFormed()));
  return out;
}
