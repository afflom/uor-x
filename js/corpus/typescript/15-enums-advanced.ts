enum Flags { None = 0, A = 1 << 0, B = 1 << 1, C = 1 << 2, AB = A | B, All = AB | C }
enum Seq { X = 5, Y, Z, W = X * 10, V }
enum Str { Up = "UP", Down = "down" }
enum Mixed { M1 = 1, M2 = "two" }
enum Neg { Lo = -1, Next }
enum Seq { Later = 99 }
function main() {
  const keys: string[] = [];
  for (const k in Flags) keys.push(k);
  const skeys: string[] = [];
  for (const k in Str) skeys.push(k);
  return [Flags.All, Flags[3], Flags[Flags.C], Flags["7"], keys.join(","), Seq.Y, Seq.Z, Seq.V, Seq[51], Seq.Later, Seq[99],
    skeys.join(","), (Str as any)["UP"], Mixed.M2, (Mixed as any)["two"], Mixed[1], Neg.Next, Neg[-1], Object.keys(Neg).join(","),
    (Flags.A | Flags.C) & ~Flags.A];
}
