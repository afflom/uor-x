function main() {
  var s = "a😀b\ud800";
  var out = [s.codePointAt(0), s.codePointAt(1), s.codePointAt(2), s.codePointAt(4), s.codePointAt(5), s.codePointAt(-1)];
  out.push(String.fromCodePoint(65, 0x1f600, 0x10ffff).length, String.fromCodePoint() === "", String.fromCodePoint("66"));
  var bad = [-1, 0x110000, 1.5, NaN, Infinity, "x"];
  for (var i = 0; i < bad.length; i++) {
    try { String.fromCodePoint(bad[i]); out.push("none"); } catch (e) { out.push(e instanceof RangeError); }
  }
  out.push(s.at(0), s.at(-1) === "\ud800", s.at(-6), s.at(5), s.at(1.7) === "\ud83d", "".at(0));
  return out;
}
