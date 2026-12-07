function sign(x) { return x === 0 ? (1 / x > 0 ? "+0" : "-0") : String(x); }
function main() {
  var nz = -0;
  return [sign(nz), sign(0 * -1), sign(-0 + 0), sign(-0 - 0), sign(0 - 0), sign(-0 * -0),
    sign(-1 % 1), sign(1 % -1), sign(-5 % 5), sign(Math.floor(-0.5) + 1), sign(Math.ceil(-0.5)), sign(Math.trunc(-0.9)),
    sign(Math.abs(-0)), sign(Math.max(-0, 0)), sign(Math.min(0, -0)), sign(Math.sqrt(-0)), sign(-0 / 5), sign(0 / -5),
    sign(Number("-0")), nz === 0, String(nz), [nz].join(), sign(-(0)), sign(Math.pow(-0, 3)), sign(Math.pow(-0, 2))];
}
