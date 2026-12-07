function units(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i).toString(16));
  return out.join(" ");
}
function main() {
  return [
    units("𐐀𐐁".toLowerCase()),
    units("𐐨".toUpperCase()),
    units("a\ud800b\udc00c".toUpperCase()),
    units("😀x".toUpperCase()),
    "𐐀".toLowerCase() === "𐐨",
    "აბ".toUpperCase().length,
    units("Ꭰꭰ".toLowerCase()),
    units("Ꭰꭰ".toUpperCase()),
  ];
}
