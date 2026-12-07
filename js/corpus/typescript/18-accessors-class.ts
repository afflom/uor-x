class Box {
  private _v = 0;
  static created = 0;
  readonly id: number;
  constructor(v: number) { this.id = ++Box.created; this.value = v; }
  get value(): number { return this._v; }
  set value(x: number) { this._v = x < 0 ? 0 : x; }
  get doubled() { return this._v * 2; }
  static get total() { return Box.created; }
}
class Sub extends Box {
  get value(): number { return 1000; }
  set value(x: number) { (this as any)._v = x + 1; }
}
function main() {
  const b = new Box(-5);
  const r: any[] = [b.value, b.doubled];
  b.value = 7;
  r.push(b.value, b.doubled, Box.total, Object.keys(b).join(","));
  const s = new Sub(3);
  r.push(s.value, s.doubled, Box.total, Object.prototype.hasOwnProperty.call(Box.prototype, "value"));
  try { (b as any).doubled = 3; r.push("no"); } catch (e) { r.push(e instanceof TypeError); }
  const d = Object.getOwnPropertyDescriptor(Box.prototype, "value")!;
  r.push(d.enumerable, d.configurable, typeof d.get);
  return r;
}
