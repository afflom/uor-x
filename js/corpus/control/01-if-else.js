function classify(n) {
  if (n < 0) return "neg";
  else if (n === 0) return "zero";
  else if (n < 10) { return "small"; }
  else return "big";
}
function main() {
  var r = [classify(-3), classify(0), classify(-0), classify(5), classify(50), classify(0 / 0)];
  if ("") r.push("empty-truthy"); else r.push("empty-falsy");
  if ([]) r.push("arr-truthy");
  if (null || undefined || 0 || -0 || (0 / 0)) r.push("bad"); else r.push("all-falsy");
  return r;
}
