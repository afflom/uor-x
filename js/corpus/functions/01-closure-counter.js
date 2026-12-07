function makeCounter(start) {
  var n = start;
  return {
    inc: function () { return ++n; },
    dec: function () { return --n; },
    get: function () { return n; }
  };
}
function main() {
  var c1 = makeCounter(0), c2 = makeCounter(100);
  c1.inc(); c1.inc(); c2.dec();
  var r = [c1.get(), c2.get(), c1.inc(), c2.inc()];
  return r;
}
