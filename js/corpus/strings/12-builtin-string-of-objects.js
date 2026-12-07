function main() {
  return [String([1, 2, 3]), String({}), String([]), String([null, undefined]), "" + [1, [2, 3]],
          String(function () {}) === "" + function () {}];
}
