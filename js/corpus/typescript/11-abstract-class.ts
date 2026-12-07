abstract class Base {
  abstract value(): number;
  protected scale = 2;
  doubled(): number { return this.value() * this.scale; }
}
class Impl extends Base {
  constructor(private v: number) { super(); }
  value() { return this.v; }
}
function main() {
  const i = new Impl(21);
  return [i.doubled(), i instanceof Base, typeof Base];
}
