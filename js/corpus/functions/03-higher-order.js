function compose(f, g) { return function (x) { return f(g(x)); }; }
function twice(f) { return compose(f, f); }
function add(n) { return function (x) { return x + n; }; }
function apply(f, a, b) { return f(a, b); }
function main() {
  var add3 = add(3);
  var times2 = function (x) { return x * 2; };
  return [compose(add3, times2)(5), compose(times2, add3)(5), twice(twice(add3))(0),
          apply(function (a, b) { return a - b; }, 10, 4), typeof add, typeof add3];
}
