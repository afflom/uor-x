function main() {
  var r = [];
  try { throw new Error("boom"); } catch (e) { r.push(e.message, e.name, e instanceof Error); }
  try { throw new TypeError("bad type"); } catch (e) { r.push(e.name, e instanceof TypeError, e instanceof Error); }
  try { throw new RangeError(); } catch (e) { r.push(e.message, e.name); }
  var err = new Error("kept");
  r.push(err);
  return r;
}
