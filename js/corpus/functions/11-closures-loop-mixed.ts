function main() {
  const fs: Array<() => number> = [];
  for (let i = 0; i < 3; i++) { fs.push(() => i); i += 0; }
  const gs: Array<() => number> = [];
  for (var j = 0; j < 3; j++) gs.push(() => j);
  const hs: Array<() => number> = [];
  for (let k = 0; k < 6; k++) { if (k % 2) { k++; } hs.push(() => k); }
  const ms: Array<() => number> = [];
  for (let m = 0; m < 3; m++) { ms.push(() => m++); }
  const msr = ms.map(f => f()).concat(ms.map(f => f()));
  const inner: Array<() => string> = [];
  for (const key in { x: 1, y: 2 }) inner.push(() => key);
  let shared = 0;
  const incs = [1, 2, 3].map(n => () => (shared += n));
  incs[2](); incs[0]();
  return [fs.map(f => f()), gs.map(g => g()), hs.map(h => h()), msr, inner.map(f => f()), shared];
}
