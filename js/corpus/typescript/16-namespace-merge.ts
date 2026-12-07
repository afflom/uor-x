function counter(): number { return ++counter.value; }
namespace counter { export let value = 10; export function reset() { value = 0; } }
class Shape { constructor(public kind: string) {} }
namespace Shape { export function square() { return new Shape("square"); } export const sides = 4; }
namespace Outer {
  let hidden = 1;
  export namespace Inner { export function bump() { return ++hidden; } }
  export function peek() { return hidden; }
}
namespace Outer { export const second = typeof (Outer as any).hidden; }
enum Color { Red, Green }
namespace Color { export function parse(s: string): Color { return s === "g" ? Color.Green : Color.Red; } }
function main() {
  const r: any[] = [counter(), counter(), counter.value];
  counter.reset();
  r.push(counter(), Shape.square().kind, Shape.sides, Outer.Inner.bump(), Outer.Inner.bump(), Outer.peek(), Outer.second,
    Color.parse("g"), Object.keys(Color).join(","), typeof Color.parse);
  return r;
}
