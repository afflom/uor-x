function main() {
  var r = [];
  var v = { name: "x", n: 3, list: [1, 2, { deep: true, n: 4 }], skip: "me" };
  r.push(JSON.stringify(v, null, 2));
  r.push(JSON.stringify(v, null, "--"));
  r.push(JSON.stringify(v, null, 20));
  r.push(JSON.stringify(v, null, "abcdefghijklmnop"));
  r.push(JSON.stringify(v, ["n", "list", "deep"]));
  r.push(JSON.stringify(v, [1, "n", "n"]));
  r.push(JSON.stringify(v, function (k, x) {
    if (k === "skip") return undefined;
    if (typeof x === "number") return x * 10;
    return x;
  }));
  var keys = [];
  JSON.stringify({ a: [1, { b: 2 }] }, function (k, x) { keys.push(k === "" ? "(root)" : k); return x; });
  r.push(keys.join(","));
  r.push(JSON.stringify([], null, 2), JSON.stringify({}, null, 2), JSON.stringify([1], null, 0));
  return r;
}
