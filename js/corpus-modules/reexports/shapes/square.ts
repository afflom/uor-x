export class Square {
  constructor(readonly side: number) {}
  area(): number {
    return this.side * this.side;
  }
}
