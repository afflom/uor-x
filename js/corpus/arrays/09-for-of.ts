function main() {
  const xs: number[] = [3, 1, 4, 1, 5];
  let total = 0;
  const seen: number[] = [];
  for (const x of xs) {
    total += x;
    seen.push(x);
  }
  return [total, seen];
}
