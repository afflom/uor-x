function main() {
  return [null == undefined, null == 0, undefined == 0, null == false, "" == 0, "0" == false, " \t\n" == 0,
    "1" == true, "2" == true, [] == "", [0] == false, [1, 2] == "1,2", [] == 0, [[]] == 0, [null] == "",
    (0 / 0) == (0 / 0), "abc" == "abc", 1 == "1.0", 255 == "0xff", "1e3" == 1000, false == "false",
    null === null, undefined === void 0, "" === 0, -0 == 0, -0 === 0, true + true == 2, "b" > "a", "B" < "a",
    "10" < "9", 10 < "9", "10" < 9, null >= 0, null > 0, undefined >= 0, (0/0) <= (0/0)];
}
