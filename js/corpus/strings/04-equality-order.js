function main() {
  return ["abc" === "abc", "abc" === "abd", "a" < "b", "B" < "a", "abc" < "abd", "ab" < "abc",
          "" < "a", "Z" > "a", "10" > "2", "a" == "a", "é" > "z", "abc" !== "ab" + "c"];
}
