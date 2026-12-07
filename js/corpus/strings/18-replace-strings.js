// String.prototype.replace and replaceAll with a string to search for: the
// first or every match, $$ $& $` $' in the replacement, $1 and $<n> kept as
// text (a string match has no captures), and a function replacer
function main() {
  var s = "a-b-c-b";
  var seen = [];
  return [
    s.replace("b", "X"), s.replaceAll("b", "X"), s.replace("z", "X"), s.replaceAll("", "."),
    s.replace("-", "[$&]"), s.replace("c", "<$`>"), s.replace("c", "<$'>"), s.replace("a", "$$"),
    s.replace("a", "$1$<x>$"), s.replaceAll("-", "$&$&"),
    s.replace("b", function (m, at, str) { seen.push(m, at, str); return m.toUpperCase(); }),
    s.replaceAll("b", function (m, at) { return "(" + at + ")"; }),
    "aaa".replaceAll("aa", "b"), "".replace("", "x"), String.prototype.replace.call(12321, 2, 0),
    seen
  ];
}
