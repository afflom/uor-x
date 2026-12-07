function who() { return this === undefined ? "undef" : this === null ? "null" : typeof this; }
function sum() { var s = 0; for (var i = 0; i < arguments.length; i++) s += arguments[i]; return [this && this.base, s]; }
function main() {
  var o = { base: 100, who: who };
  var detached = o.who;
  var r = [who(), who.call(null), who.call(undefined), who.call(5), who.call("s"), o.who(), detached(), (0, o.who)(), (o.who)()];
  r.push(sum.apply({ base: 1 }, [1, 2, 3]), sum.call({ base: 2 }, 4, 5), sum.apply(null), sum.apply(undefined, []));
  r.push(Math.max.apply(null, [3, 9, 2]), Math.min.apply(null, []), Array.prototype.join.call(["a", "b"], "+"));
  r.push(who.call.call(who, 7), Function.prototype.call.apply(who, [true]));
  return r;
}
