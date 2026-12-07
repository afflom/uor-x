function catchIt(v) {
  try { throw v; } catch (e) { return e; }
}
function main() {
  return [catchIt(1), catchIt("s"), catchIt(null), catchIt(undefined), catchIt(-0), catchIt(true), catchIt({ code: 7 })];
}
