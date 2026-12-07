function main() {
  var log = [];
  try {
    try {
      throw new Error("inner");
    } catch (e) {
      log.push("first:" + e.message);
      throw e;
    }
  } catch (e2) {
    log.push("second:" + e2.message);
  }
  try {
    try { throw 1; } catch (e) { throw e + 1; }
  } catch (e) { log.push(e); }
  return log;
}
