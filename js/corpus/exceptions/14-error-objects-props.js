function MyErr(msg) { this.message = msg; }
MyErr.prototype = Object.create(Error.prototype);
MyErr.prototype.constructor = MyErr;
MyErr.prototype.name = "MyErr";
function main() {
  var e = new Error("boom");
  var r = [e.message, e.name, String(e), e.toString(), Object.keys(e).length, e.hasOwnProperty("message"), e.hasOwnProperty("name")];
  var empty = new Error();
  r.push(empty.message, String(empty), empty.hasOwnProperty("message"));
  var m = new MyErr("custom");
  r.push(String(m), m instanceof Error, m instanceof MyErr, Object.prototype.toString.call(m));
  var te = new TypeError("t");
  r.push(te instanceof Error, te instanceof RangeError, Object.getPrototypeOf(TypeError.prototype) === Error.prototype, te.name);
  var fake = { name: "N", message: "M" };
  r.push(Error.prototype.toString.call(fake), Error.prototype.toString.call({}), Error.prototype.toString.call({ name: "", message: "only" }),
    Error.prototype.toString.call({ name: "only" , message: "" }));
  var noNew = Error("x");
  r.push(noNew instanceof Error, noNew.message, RangeError("r").name);
  var thrown;
  try { throw m; } catch (x) { thrown = x === m; }
  r.push(thrown);
  return r;
}
