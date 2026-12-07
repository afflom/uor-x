function main() {
  var a = ["b", "B", "a", "10", "9", "", "ab", "aB", "é", "e", "Z", "😀", "￿"];
  var sorted = a.slice().sort();
  var codes = [];
  for (var i = 0; i < sorted.length; i++) codes.push(sorted[i].length ? sorted[i].charCodeAt(0) : -1);
  var nums = [10, 9, 1, 100, -1, 2].sort();
  return [sorted.join("|"), codes, nums, "abc" < "abd", "abc" < "ab", "" < "a", "a" < "a\u0000"];
}
