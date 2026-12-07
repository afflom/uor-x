function units(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out;
}
function main() {
  return [
    "straße".toUpperCase(),
    "ŉ".toUpperCase(),
    "ǰ".toUpperCase().length,
    "ﬀﬃﬆ".toUpperCase(),
    "և".toUpperCase(),
    units("İ".toLowerCase()),
    "ÿµ".toUpperCase(),
    "ǅ".toUpperCase() + "ǅ".toLowerCase(),
    "ΐᾳ".toUpperCase().length,
    "Hello, World 123".toUpperCase(),
    "Hello, World 123".toLowerCase(),
  ];
}
