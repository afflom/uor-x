function main() {
  return [Array.isArray([]), Array.isArray([1, [2]]), Array.isArray({ length: 0 }), Array.isArray("abc"),
          Array.isArray(null), Array.isArray(new Array(3)), new Array(3).length, typeof []];
}
