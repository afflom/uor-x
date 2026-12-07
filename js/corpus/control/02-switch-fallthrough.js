function sw(x) {
  var log = "";
  switch (x) {
    case 1:
      log += "one,";
    case 2:
      log += "two,";
      break;
    default:
      log += "default,";
    case 3:
      log += "three,";
      break;
    case "1":
      log += "string-one,";
  }
  return log;
}
function main() {
  return [sw(1), sw(2), sw(3), sw(4), sw("1"), sw(-0)];
}
