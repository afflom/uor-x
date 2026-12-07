function A() { this.v = 1; return { v: 2 }; }
function B() { this.v = 3; return 5; }
function C() { this.v = 4; }
function main() {
  var c = new C();
  var bare = new C;
  return [new A().v, new B().v, c.v, bare.v, c instanceof C, new A() instanceof A];
}
