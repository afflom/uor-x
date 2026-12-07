function main() {
  var r = [];
  try { r.push(undeclaredVariable); } catch (e) { r.push(e instanceof ReferenceError, e.name); }
  try { r.push(typeof undeclaredVariable); } catch (e) { r.push("unexpected"); }
  return r;
}
