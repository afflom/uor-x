function main() {
  var a = { name: "a", greet: function () { return "hi " + this.name; } };
  var b = Object.create(a); b.name = "b";
  var c = Object.create(b);
  var r = [c.greet(), c.hasOwnProperty("name"), "name" in c, Object.getPrototypeOf(c) === b];
  function F() {}
  var x = Object.create(F.prototype);
  r.push(x instanceof F, x instanceof Object, Object.create(null) instanceof Object, typeof Object.create(null));
  F.prototype = {};
  r.push(x instanceof F, new F() instanceof F);
  var bare = Object.create(null);
  bare.k = 1;
  r.push(Object.keys(bare).join(), Object.getPrototypeOf(bare) === null);
  Object.setPrototypeOf(bare, a);
  r.push(bare.greet());
  delete b.name;
  r.push(c.greet(), c.constructor === Object);
  try { ({}) instanceof 5; r.push("no"); } catch (e) { r.push(e instanceof TypeError, e.name); }
  b.name = "shadow"; c.name = "own";
  delete c.name;
  r.push(c.name);
  return r;
}
