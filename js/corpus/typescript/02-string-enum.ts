enum Dir { Up = "UP", Down = "DOWN" }
enum Mixed { A = 1, B = "bee" }
function opposite(d: Dir): Dir {
  return d === Dir.Up ? Dir.Down : Dir.Up;
}
function main() {
  return [Dir.Up, opposite(Dir.Up), (Dir as any)["UP"], Object.keys(Dir), Mixed.A, Mixed.B, Mixed[1], Object.keys(Mixed)];
}
