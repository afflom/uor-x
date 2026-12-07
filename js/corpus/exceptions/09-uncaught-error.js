function helper() {
  throw new RangeError("escaped");
}
function main() {
  var x = 1;
  try { x = 2; } finally { x = 3; }
  helper();
  return x;
}
