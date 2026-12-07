function main() {
  var r = [];
  r.push(parseFloat("3.14abc"), parseFloat("  -.5e-3x"), parseFloat("1e"), parseFloat("1.e5"), parseFloat("."), parseFloat("-"), parseFloat("Infinityx"), parseFloat("-Infinity"));
  r.push(parseFloat("0x10"), parseFloat("-0"), parseFloat("1e1000"), parseFloat("2.4703282292062328e-324"), parseFloat("123456789012345678901234567890e-10"));
  r.push(Number.parseFloat === parseFloat);
  var vals = [0, -0, 1.5, NaN, Infinity, 2 ** 53, 2 ** 53 - 1, -(2 ** 53 - 1), "1", null];
  for (var i = 0; i < vals.length; i++) r.push([Number.isInteger(vals[i]), Number.isSafeInteger(vals[i]), Number.isFinite(vals[i]), Number.isNaN(vals[i])].join());
  r.push(Number.EPSILON, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, Number.MAX_VALUE, Number.MIN_VALUE, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY);
  var d = Object.getOwnPropertyDescriptor(Number, "MAX_SAFE_INTEGER");
  r.push(d.writable, d.enumerable, d.configurable);
  return r;
}
