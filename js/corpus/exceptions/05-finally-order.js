function main() {
  var log = [];
  function f(shouldThrow) {
    try {
      log.push("try" + shouldThrow);
      if (shouldThrow) throw "x";
      return "ret";
    } catch (e) {
      log.push("catch");
      return "caught";
    } finally {
      log.push("finally");
    }
  }
  var a = f(0);
  var b = f(1);
  for (var i = 0; i < 3; i++) {
    try { if (i === 1) continue; log.push("body" + i); } finally { log.push("fin" + i); }
  }
  return [a, b, log];
}
