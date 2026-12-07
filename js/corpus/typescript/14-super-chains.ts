class A {
  static count = 0;
  tag: string;
  constructor(public n: number) { A.count++; this.tag = "A" + this.describe(); }
  describe(): string { return "A(" + this.n + ")"; }
  twice(): string { return this.describe() + this.describe(); }
  static make(n: number): A { return new this(n); }
}
class B extends A {
  extra = "e";
  constructor(n: number) { super(n * 2); }
  describe(): string { return "B[" + super.describe() + "," + this.extra + "]"; }
}
class C extends B {
  describe(): string { return "C{" + super.describe() + "}"; }
  static make(n: number): A { return super.make(n + 100); }
}
function main() {
  const a = new A(1), b = new B(2), c = new C(3);
  const made = C.make(1);
  return [a.tag, b.tag, c.tag, b.describe(), c.twice(), A.count, made instanceof C, made.describe(), c instanceof B, c instanceof A,
    Object.getPrototypeOf(C) === B, C.count, B.hasOwnProperty("count"), Object.keys(c).join(",")];
}
