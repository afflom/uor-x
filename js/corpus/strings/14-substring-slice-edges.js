function main() {
  var s = "abcdefg";
  return [s.slice(-3), s.slice(2, -2), s.slice(5, 2), s.substring(5, 2), s.substring(-3, 2), s.slice(0 / 0, 3),
    s.substring(2, 0 / 0), s.slice(100), s.charAt(-1), s.charAt(7), s.charCodeAt(7), s.indexOf(""), s.indexOf("", 100),
    s.lastIndexOf(""), s.lastIndexOf("c", 1), s.indexOf("c", -5), s.slice(1.7, 4.2), "".split(",").length, "a,,b,".split(",").length,
    "abc".split("").join("-"), "aaa".split("aa").length, s.includes(""), s.startsWith("cd", 2), s.endsWith("cd", 4), "ab".repeat(0), "  x \n".trim(),
    s[3], s[-1], s["2"], "x".concat(1, null, undefined)];
}
