function main() {
  const x = 1, y = 2;
  const o = { x, y, sum() { return this.x + this.y; } };
  return [o.sum(), Object.keys(o)];
}
