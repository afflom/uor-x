function main() {
  var words = ["banana", "Apple", "apple", "_x", "a-b", "ab", "a b", "B", "b", "10", "9", "a\u0001", "a", "Z", "zz", "~", "!", "A"];
  var sorted = words.slice().sort(function (x, y) { return x.localeCompare(y); });
  return [sorted.join("|"), "a".localeCompare("B"), "a".localeCompare("A"), "a\u0001".localeCompare("a"),
    "resume".localeCompare("Resume"), "x".toLocaleUpperCase(), "ß".toLocaleUpperCase(), "İ".toLocaleLowerCase().length];
}
