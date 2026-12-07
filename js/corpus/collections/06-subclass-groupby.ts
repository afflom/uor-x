class Counter extends Map<string, number> {
  bump(key: string): number {
    const next = (this.get(key) || 0) + 1;
    this.set(key, next);
    return next;
  }
}

function main() {
  const r: unknown[] = [];
  const c = new Counter();
  const words = ["a", "b", "a", "c", "a", "b"];
  for (let i = 0; i < words.length; i++) c.bump(words[i]);
  r.push(c.get("a"), c.get("b"), c.get("c"), c.size, c instanceof Map, c instanceof Counter);
  const groups = Map.groupBy([1, 2, 3, 4, 5, 6], (n: number) => (n % 3 === 0 ? "fizz" : "other"));
  r.push(groups.size, (groups.get("fizz") as number[]).join(), (groups.get("other") as number[]).join());
  const seen: string[] = [];
  groups.forEach((v, k) => { seen.push(k + ":" + v.length); });
  r.push(seen.join(" "));
  return r;
}
