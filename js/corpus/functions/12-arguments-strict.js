function f(a, b) {
  a = 10;
  arguments[1] = 20;
  return [a, b, arguments[0], arguments[1], arguments.length];
}
function g() {
  var args = Array.prototype.slice.call(arguments, 1);
  return args;
}
function h(a) {
  arguments.length = 5;
  var n = 0;
  for (var i = 0; i < arguments.length; i++) if (arguments[i] === undefined) n++;
  return [arguments.length, n, Object.prototype.toString.call(arguments), Array.isArray(arguments)];
}
function main() {
  return [f(1, 2), f(1), f(), g(1, 2, 3), g(), h(1, 2), f.length, g.length, (function (x, y, z) {}).length];
}
