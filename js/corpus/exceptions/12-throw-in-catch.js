function main() {
  var log = [];
  try {
    try {
      throw new TypeError("first");
    } catch (e) {
      log.push("c1:" + e.name);
      throw new RangeError("second");
    } finally {
      log.push("f1");
    }
  } catch (e2) {
    log.push("c2:" + e2.name + ":" + e2.message);
  } finally {
    log.push("f2");
  }
  var res;
  try {
    try { throw 1; }
    catch (x) { try { throw x + 1; } finally { log.push("inner-f" + x); } }
  } catch (y) { res = y; }
  var shadow = "outer";
  try { throw "s"; } catch (shadow) { shadow = "changed"; }
  var cnt = 0;
  function rec(n) { try { if (n === 0) throw "bottom"; return rec(n - 1); } finally { cnt++; } }
  try { rec(4); } catch (z) { log.push(z + cnt); }
  return [log.join(","), res, shadow];
}
