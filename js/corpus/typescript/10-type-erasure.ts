interface Named { name: string; age?: number }
type Pair<T> = [T, T];
type Id = string | number;
function first<T>(xs: T[]): T { return xs[0]; }
function swap<A, B>(p: [A, B]): [B, A] { return [p[1], p[0]]; }
declare const ambient: number;
function main() {
  const n: Named = { name: "x" };
  const p: Pair<number> = [1, 2];
  const id: Id = 5 as Id;
  const maybe: string | undefined = "here";
  const len = maybe!.length;
  const v = <number>(<unknown>"7");
  const s = swap<number, string>([1, "a"]);
  return [n.name, first<number>(p), id, len, v, s, typeof (n as any).age];
}
