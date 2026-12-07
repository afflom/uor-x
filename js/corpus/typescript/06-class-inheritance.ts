class Shape {
  name: string = "shape";
  constructor(public sides: number) {}
  describe(): string { return this.name + ":" + this.sides; }
  area(): number { return 0; }
}
class Rect extends Shape {
  constructor(public w: number, public h: number) {
    super(4);
    this.name = "rect";
  }
  area(): number { return this.w * this.h; }
  describe(): string { return super.describe() + ":" + this.area(); }
}
class Square extends Rect {
  constructor(s: number) { super(s, s); this.name = "square"; }
}
function main() {
  const s = new Square(3);
  const r = new Rect(2, 5);
  return [s.describe(), r.describe(), new Shape(3).describe(), s instanceof Rect, s instanceof Shape, r instanceof Square];
}
