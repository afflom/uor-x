class Stack<T> {
  private items: T[] = [];
  push(x: T): this { this.items.push(x); return this; }
  pop(): T | undefined { return this.items.pop(); }
  get size(): number { return this.items.length; }
}
function main() {
  const s = new Stack<string>();
  s.push("a").push("b").push("c");
  const top = s.pop();
  return [top, s.size];
}
