class Counter {
  static created = 0;
  static make(): Counter { Counter.created++; return new Counter(); }
  private n = 0;
  next() { return ++this.n; }
}
function main() {
  const a = Counter.make();
  const b = Counter.make();
  a.next(); a.next();
  return [Counter.created, a.next(), b.next(), typeof Counter, typeof Counter.make];
}
