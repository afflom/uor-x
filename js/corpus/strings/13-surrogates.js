function main() {
  var s = "a😀b";
  var hi = "\uD83D", lo = "\uDE00";
  var r = [s.length, s.charCodeAt(1), s.charCodeAt(2), s.charCodeAt(5), s.charAt(1) === hi, s.slice(1, 3) === hi + lo];
  r.push("￿" > "😀", "\uD800" < "", "😀" < "😁", "z" < "\uD800");
  r.push(s.indexOf(lo), s.split("").length, s.toUpperCase().charCodeAt(2), String.fromCharCode(0xD83D, 0xDE00) === s.slice(1, 3));
  r.push(String.fromCharCode(65 + 65536), String.fromCharCode(-1).charCodeAt(0), s.substring(3, 1).length);
  var rev = s.split("").reverse().join("");
  r.push(rev.charCodeAt(1), rev.charCodeAt(2));
  return r;
}
