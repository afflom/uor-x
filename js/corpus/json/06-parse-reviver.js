function main() {
  var r = [];
  var order = [];
  var v = JSON.parse('{"a": 1, "b": [10, 20, {"c": 3}], "d": "keep"}', function (k, x) {
    order.push(k === "" ? "(root)" : k);
    if (typeof x === "number") return x + 1;
    if (k === "d") return undefined;
    return x;
  });
  r.push(order.join(","), JSON.stringify(v));
  var sources = [];
  JSON.parse('[1.50, "x", true, {"n": -0}]', function (k, x, ctx) {
    sources.push(k + "=" + (ctx.source === undefined ? "(none)" : ctx.source));
    return x;
  });
  r.push(sources.join(" "));
  var holders = [];
  JSON.parse('{"p": {"q": 1}}', function (k, x) { holders.push(k + ":" + Object.keys(this).join("/")); return x; });
  r.push(holders.join(" "));
  var del = JSON.parse("[1, 2, 3]", function (k, x) { return k === "1" ? undefined : x; });
  r.push(del.length, 1 in del, del[2]);
  return r;
}
