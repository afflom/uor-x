function main() {
  var h = [Math.hypot(), Math.hypot(-3), Math.hypot(3, 4), Math.hypot(-0, -0), Math.hypot(NaN, Infinity), Math.hypot(1, NaN),
    Math.hypot(1e308, 1e308), Math.hypot(5e-324, 5e-324), Math.hypot(1, 2, 3, 4, 5), Math.hypot(0.1, 0.2, 0.3),
    Math.hypot(1e200, 1, 1e-200), Math.hypot("6", [8])];
  var c = [Math.clz32(0), Math.clz32(1), Math.clz32(-1), Math.clz32(0x80000000), Math.clz32(4294967296), Math.clz32(3.7),
    Math.clz32(NaN), Math.clz32(), Math.clz32(-0.5), Math.clz32(65535)];
  var m = [Math.imul(3, 4), Math.imul(-5, 12), Math.imul(0xffffffff, 5), Math.imul(0x7fffffff, 0x7fffffff),
    Math.imul(65536, 65536), Math.imul(2.9, -3.9), Math.imul(NaN, 1), Math.imul(-0, 5), Math.imul(1e10, 7)];
  return [h, c, m];
}
