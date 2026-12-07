function logged(target: any, key: string, desc: PropertyDescriptor) {
  const orig = desc.value;
  desc.value = function (this: any, x: number) { return "logged:" + orig.call(this, x); };
  return desc;
}
class Calc {
  @logged
  double(x: number) { return x * 2; }
}
function main() {
  return new Calc().double(21);
}
