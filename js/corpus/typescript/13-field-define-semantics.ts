class Base {
  declared!: number;
  init = "i";
  constructor(public p: number) {}
}
class Derived extends Base {
  extra = 1;
  constructor() { super(5); }
}
function main() {
  return [Object.keys(new Base(1)), Object.keys(new Derived()), "declared" in new Base(2)];
}
