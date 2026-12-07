const log: string[] = [];
function cls(name: string) {
  log.push("factory:" + name);
  return function (ctor: any) { log.push("apply:" + name); ctor.prototype.tagged = (ctor.prototype.tagged || "") + name; };
}
function meth(name: string) {
  log.push("mfactory:" + name);
  return function (target: any, key: string, desc: PropertyDescriptor) {
    log.push("mapply:" + name + ":" + key + ":" + (typeof target));
    const orig = desc.value;
    desc.value = function (this: any, ...args: any[]) { return name + "(" + orig.apply(this, args) + ")"; };
  };
}
function staticDec(target: any, key: string, desc: PropertyDescriptor) { log.push("static:" + key + ":" + (target === Svc)); }
function replace(ctor: any): any {
  return class extends ctor { extra = "replaced"; };
}
@cls("outer")
@cls("inner")
class Svc {
  constructor(public base: number) {}
  @meth("first")
  @meth("second")
  run(x: number) { return this.base + x; }
  @meth("solo")
  other() { return "o"; }
  @staticDec
  static util() { return 1; }
}
@replace
class Rep { v = 1; }
function main() {
  const s = new Svc(10);
  const r = new Rep() as any;
  return [log.join(" "), s.run(5), s.other(), (s as any).tagged, r.v, r.extra, r instanceof Rep, Svc.util()];
}
