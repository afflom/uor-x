function main() {
  var counter = {
    count: 0,
    add: function (n) { this.count += n; return this; },
    get: function () { return this.count; }
  };
  counter.add(2).add(3);
  var other = { count: 100, get: counter.get };
  var r = [counter.get(), other.get(), counter["get"]()];
  var strictThis = (function () { return this; })();
  r.push(strictThis === undefined);
  return r;
}
