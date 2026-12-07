function count() { return arguments.length; }
function second() { return arguments[1]; }
function sum() {
  var s = 0;
  for (var i = 0; i < arguments.length; i++) s += arguments[i];
  return s;
}
function f(a, b) { return [a, b, arguments.length, f.length]; }
function main() {
  return [count(), count(1, 2, 3), count(undefined), second(1, "two"), second(1), sum(1, 2, 3, 4), f(1), f(1, 2, 3)];
}
