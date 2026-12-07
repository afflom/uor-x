function main() {
  var r = [];
  r.push(parseInt("42"), parseInt("  -42px"), parseInt("0x1F"), parseInt("0x1F", 16), parseInt("0x1F", 10), parseInt("1F", 16));
  r.push(parseInt(""), parseInt("abc"), parseInt("-0"), parseInt("0b101"), parseInt("101", 2), parseInt("z", 36), parseInt("Z", 36));
  r.push(parseInt("10", 1), parseInt("10", 37), parseInt("10", 0), parseInt("10", 4294967298), parseInt("08"), parseInt("1e3"), parseInt(0.0000005));
  r.push(parseInt("123456789012345678901234567890"), parseInt("9007199254740993"), parseInt("zzzzzzzzzzzzzzzzzzzz", 36), parseInt("1212121212121212121212121212121212121212", 3));
  r.push(parseInt("fffffffffffffffffffffff", 16), parseInt("1".repeat(80), 2), parseInt(" ﻿ 7"), parseInt(null, 36), parseInt(undefined, 36));
  r.push(Number.parseInt === parseInt, parseInt.length);
  return r;
}
