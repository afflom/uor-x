function main() {
  var ts = Object.prototype.toString;
  var r = [typeof null, typeof undefined, typeof 0, typeof "", typeof true, typeof {}, typeof [], typeof function () {},
    typeof Object, typeof Math, typeof Number("1"), typeof String, typeof undeclaredThing, typeof typeof 1,
    typeof (function () { return arguments; })(), typeof new Error("x"), typeof Error];
  r.push(ts.call(null), ts.call(undefined), ts.call(1), ts.call("s"), ts.call(true), ts.call([]), ts.call({}), ts.call(function () {}),
    ts.call(new Error("e")), ts.call(Math), ts.call(new TypeError("t")));
  return r;
}
