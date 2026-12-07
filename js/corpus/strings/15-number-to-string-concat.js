function main() {
  return [1 + 2 + "3", "1" + 2 + 3, 1 + (2 + "3"), "5" - 2, "5" * "2", "a" - 1, +"", +" 12 ", +"1e2", +"0x10", +"1_0", +"-", +".5", +"5.",
    +"Infinity", +"-Infinity", +"infinity", String(null) + undefined, [1, [2, [3, null]], undefined].toString(), String([]), String([[], []]),
    true + "", null + 1, undefined + 1, "" + {}, typeof ("" + 1), 0.1 * 3 + "", 1e21 + "", -1e-7 + ""];
}
