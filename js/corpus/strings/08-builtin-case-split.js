function main() {
  var s = "A,b,C";
  var parts = s.split(",");
  return [s.toUpperCase(), s.toLowerCase(), parts.length, parts[1], "  x ".trim(), "ab".charAt(1), "ab".charAt(5)];
}
