function main() {
  var r = [];
  var money = { amount: 5, toJSON: function (key) { return "$" + this.amount + "@" + key; } };
  r.push(JSON.stringify({ price: money, list: [money] }));
  r.push(JSON.stringify(money));
  var a = { name: "a" };
  a.self = a;
  try { JSON.stringify(a); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError, e.name); }
  var arr = [1];
  arr.push([arr]);
  try { JSON.stringify(arr); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError); }
  var shared = { s: 1 };
  r.push(JSON.stringify([shared, shared, { again: shared }]));
  var log = [];
  var o = {};
  Object.defineProperty(o, "lazy", { get: function () { log.push("get"); return 7; }, enumerable: true });
  Object.defineProperty(o, "hidden", { value: 1, enumerable: false });
  r.push(JSON.stringify(o), log.join());
  return r;
}
