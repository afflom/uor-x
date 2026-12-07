function* gen(n: number) { for (let i = 0; i < n; i++) yield i * i; return "done"; }
async function delay(x: number) { await null; return x * 2; }
async function main() {
  const log: string[] = [];
  const g = gen(3); const r = [...gen(4)];
  log.push(String(g.next().value), String(g.next().value));
  const m = new Map<string, number>([["a", 1], ["b", 2]]);
  for (const [k, v] of m) log.push(k + v);
  const s = Symbol("tag"); const o: any = { [s]: 1, x: 2 };
  log.push(String(s), typeof s, String(Object.keys(o).length), String(Object.getOwnPropertySymbols(o).length));
  Promise.resolve(1).then(v => log.push("then" + v));
  const a = await delay(21);
  const all = await Promise.all([delay(1), 5, Promise.resolve(7)]);
  try { await Promise.reject(new Error("no")); } catch (e: any) { log.push(e.message); }
  const settled = await Promise.allSettled([Promise.reject(1), 2]);
  log.push(Object.prototype.toString.call(new Date(0)), Object.prototype.toString.call(m), String(new Date(0).getTime()));
  return [a, all, r, log, settled.map(x => x.status), `${[1,2]}`];
}
