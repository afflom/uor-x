function main() {
  var r = [];
  var a = new Date(1000), b = new Date(2000);
  r.push(a < b, a.valueOf() === 1000, b - a, +a, Number(b), a.getTime() === new Date(a).getTime());
  var dates = [new Date(3000), new Date(1000), new Date(2000)];
  dates.sort(function (x, y) { return x.getTime() - y.getTime(); });
  r.push(dates.map(function (d) { return d.getTime(); }).join());
  try { Date.prototype.getTime.call({}); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError, e.name); }
  try { Date.prototype.toISOString.call(Date.prototype); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError); }
  r.push(Date.prototype.toJSON.call({ valueOf: function () { return 5; }, toISOString: function () { return "custom"; } }));
  r.push(Date.prototype.toJSON.call({ valueOf: function () { return NaN; }, toISOString: function () { return "never"; } }));
  r.push(typeof Date.now, Date.length, Date.UTC.length, Object.keys(new Date(0)).length, JSON.stringify(new Date(0)));
  return r;
}
