enum Color { Red, Green = 5, Blue }
enum Flags { None = 0, A = 1 << 0, B = 1 << 1, AB = A | B }
function main() {
  return [Color.Red, Color.Green, Color.Blue, Color[5], Color[Color.Blue], Color[1],
          Flags.AB, Flags[3], Object.keys(Color)];
}
