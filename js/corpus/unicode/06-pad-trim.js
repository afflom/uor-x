function main() {
  var ws = "\t\n\u000b\f\r         　﻿";
  return [
    "5".padStart(3, "0"), "abc".padStart(10, "123"), "abc".padEnd(6), "abc".padEnd(2, "x"), "abc".padStart(6, ""),
    "x".padEnd(4, "😀").length, "abc".padStart(NaN, "*"),
    (ws + "x" + ws).trim(), (ws + "x" + ws).trimStart().length, (ws + "x" + ws).trimEnd().length,
    "​ x ᠎".trim().length, " a ".trimLeft(), " a ".trimRight(),
    String.prototype.trimLeft === String.prototype.trimStart,
  ];
}
