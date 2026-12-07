function main() {
  const obj = {
    val: 7,
    regular: function () { return this.val; },
    viaArrow: function () {
      const inner = () => this.val * 2;
      return inner();
    }
  };
  const sq = (x: number) => x * x;
  const mk = (a: number, b: number) => ({ a: a, b: b });
  return [obj.regular(), obj.viaArrow(), sq(9), mk(1, 2)];
}
