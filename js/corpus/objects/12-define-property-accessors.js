function Temp(c) { this._c = c; this.log = []; }
Object.defineProperty(Temp.prototype, "f", {
  get: function () { this.log.push("get"); return this._c * 9 / 5 + 32; },
  set: function (v) { this.log.push("set" + v); this._c = (v - 32) * 5 / 9; },
  enumerable: true, configurable: true
});
function main() {
  var t = new Temp(100);
  var r = [t.f];
  t.f = 32;
  r.push(t._c, t.f, t.hasOwnProperty("f"), Object.keys(t).join(","));
  var keys = []; for (var k in t) keys.push(k);
  r.push(keys.join(","));
  var ro = {};
  Object.defineProperty(ro, "x", { value: 1 });
  try { ro.x = 2; r.push("no-throw"); } catch (e) { r.push(e instanceof TypeError); }
  try { delete ro.x; r.push("no-throw"); } catch (e) { r.push(e instanceof TypeError); }
  var d = Object.getOwnPropertyDescriptor(ro, "x");
  r.push(d.value, d.writable, d.enumerable, d.configurable);
  var onlyGet = {};
  Object.defineProperty(onlyGet, "g", { get: function () { return 7; } });
  try { onlyGet.g = 1; r.push("no-throw"); } catch (e) { r.push(e instanceof TypeError); }
  var d2 = Object.getOwnPropertyDescriptor(Temp.prototype, "f");
  r.push(typeof d2.get, typeof d2.set, "value" in d2, "writable" in d2);
  r.push(t.log.join(","));
  return r;
}
