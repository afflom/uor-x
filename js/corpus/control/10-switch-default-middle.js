function f(x) {
  var log = [];
  switch (x) {
    case 1: log.push("one");
    default: log.push("def");
    case 2: log.push("two"); break;
    case 3: log.push("three");
    case "3": log.push("str3");
  }
  return log.join(",");
}
function g(x) {
  var calls = [];
  function k(v) { calls.push(v); return v; }
  switch (x) {
    case k(1): calls.push("hit1"); break;
    case k(2): calls.push("hit2"); break;
    default: calls.push("d");
    case k(3): calls.push("hit3");
  }
  return calls.join(",");
}
function main() {
  return [f(1), f(2), f(3), f("3"), f(4), f("1"), g(2), g(3), g(9), g(1)];
}
