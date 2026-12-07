function overrideReturn() {
  try { return "try"; } finally { return "finally"; }
}
function overrideThrow() {
  try { throw new Error("lost"); } finally { return "swallowed"; }
}
function finallyThrows() {
  try { return 1; } finally { throw "from-finally"; }
}
function main() {
  var r = [overrideReturn(), overrideThrow()];
  try { finallyThrows(); } catch (e) { r.push(e); }
  var x = 1;
  function sideEffect() { try { return x; } finally { x = 2; } }
  r.push(sideEffect(), x);
  return r;
}
