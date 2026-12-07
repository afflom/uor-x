function main() {
  var r = [];
  var o = {};
  try { o.nothing(); r.push("no"); } catch (e) { r.push(e instanceof TypeError, e.name); }
  try { var u; u.x; } catch (e) { r.push(e instanceof TypeError); }
  try { null.y = 1; } catch (e) { r.push(e instanceof TypeError); }
  try { var n = 5; n(); } catch (e) { r.push(e instanceof TypeError); }
  return r;
}
