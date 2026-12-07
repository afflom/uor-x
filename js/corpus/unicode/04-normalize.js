function units(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i).toString(16));
  return out.join(" ");
}
function main() {
  var forms = ["NFC", "NFD", "NFKC", "NFKD"];
  var inputs = ["Å", "Å", "Å", "ẛ̣", "한글", "한", "ﬁ", "q̣̇", "ȩ́"];
  var out = [];
  for (var i = 0; i < inputs.length; i++)
    for (var j = 0; j < forms.length; j++) out.push(units(inputs[i].normalize(forms[j])));
  out.push(units("é".normalize()));
  var errs = [];
  var bad = ["nfc", "", "NFX"];
  for (var k = 0; k < bad.length; k++) {
    try { "a".normalize(bad[k]); errs.push("none"); } catch (e) { errs.push(e instanceof RangeError, e.name); }
  }
  out.push(errs);
  return out;
}
