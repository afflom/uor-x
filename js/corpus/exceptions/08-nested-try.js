function main() {
  var log = [];
  try {
    try {
      log.push(1);
      throw "a";
    } finally {
      log.push(2);
    }
  } catch (e) {
    log.push("outer caught " + e);
    try {
      throw "b";
    } catch (e) {
      log.push("inner " + e);
    } finally {
      log.push(3);
    }
    log.push("e still " + e);
  }
  return log;
}
