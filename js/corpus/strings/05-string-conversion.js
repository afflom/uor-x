function main() {
  return [String(123), String(-0), String(0 / 0), String(-1 / 0), String(true), String(null),
          String(undefined), String("s"), String(-7), String(4294967296), typeof String(1)];
}
