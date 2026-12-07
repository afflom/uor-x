function main() {
  var log = [];
  function t(v) { log.push(v); return v; }
  var a = t(0) && t(1);
  var b = t(1) && t(2);
  var c = t(0) || t(3);
  var d = t(4) || t(5);
  var e = t(null) ?? t(6);
  var f = t(0) ?? t(7);
  var g = t(undefined) ?? t("") ?? t(8);
  var h = !t("") || t(9);
  return [a, b, c, d, e, f, g, h, log];
}
