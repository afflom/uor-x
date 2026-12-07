function main() {
  var a = [Math.pow(2, 0.5), Math.pow(-8, 1 / 3), Math.pow(0, -0.5), Math.pow(-0, -3), Math.pow(-0, 0.5),
    Math.pow(-Infinity, 3), Math.pow(-Infinity, 0.5), Math.pow(1, Infinity), Math.pow(-1, -Infinity),
    Math.pow(NaN, 0), Math.pow(1, NaN), Math.pow(0.5, -Infinity), Math.pow(1.0000001, 1e9), Math.pow(10, 308.5),
    Math.pow(2, -1074.5), Math.pow(1e-300, 1.5), Math.pow(7.5, 3.25), Math.pow("4", "0.5"), Math.pow()];
  var x = 2.5, y = -1.75;
  var b = [x ** y, (-x) ** 1.5, 3 ** 0.1, 0.1 ** 0.1, 1.5 ** 2.5];
  x **= 0.5;
  b.push(x);
  return [a, b];
}
