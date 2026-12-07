function main() {
  var n = 0 / 0;
  return [1 < 2, 2 <= 2, 3 > 4, -0 < 0, -0 === 0, 0 >= -0, n <= n, n >= 0,
          "10" < 9, "10" < "9", null == undefined, null === undefined, null >= 0,
          undefined == 0, "1" == 1, true == 1, 1 != "1", 1 !== "1"];
}
