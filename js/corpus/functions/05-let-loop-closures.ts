function main() {
  const withLet: Array<() => number> = [];
  for (let i = 0; i < 3; i++) {
    withLet.push(() => i);
  }
  const withVar: Array<() => number> = [];
  for (var j = 0; j < 3; j++) {
    withVar.push(() => j);
  }
  const mutated: Array<() => number> = [];
  for (let k = 0; k < 3; k++) {
    mutated.push(() => k);
    k++;
  }
  return [withLet[0](), withLet[1](), withLet[2](), withVar[0](), withVar[2](), mutated.length, mutated[0](), mutated[1]()];
}
