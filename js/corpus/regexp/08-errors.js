function main() {
  var r = [];
  var bad = ["(", "a)", "[b-a]", "*", "a**", "a{2,1}", "(?<n>a)(?<n>b)", "\\k<x>(?<y>a)", "(?<=a)+", "\\"];
  for (var i = 0; i < bad.length; i++) {
    try { new RegExp(bad[i]); r.push("ok " + bad[i]); } catch (e) { r.push(e instanceof SyntaxError, e.name); }
  }
  var badU = ["\\a", "{", "\\1", "\\p{Nope}", "[\\d-z]", "\\u{110000}"];
  for (var j = 0; j < badU.length; j++) {
    try { new RegExp(badU[j], "u"); r.push("ok " + badU[j]); } catch (e) { r.push(e.name); }
  }
  var okNonU = ["\\a", "{", "]", "\\1", "a{,2}", "[\\d-z]", "\\c", "(?=a)*"];
  for (var k = 0; k < okNonU.length; k++) r.push(new RegExp(okNonU[k]).source);
  try { new RegExp("a", "gg"); } catch (e) { r.push(e.name); }
  try { new RegExp("a", "q"); } catch (e) { r.push(e.name); }
  try { "a".matchAll(/a/); } catch (e) { r.push(e.name); }
  try { "a".replaceAll(/a/, "b"); } catch (e) { r.push(e.name); }
  try { RegExp.prototype.exec.call({}, "a"); } catch (e) { r.push(e.name); }
  return r;
}
