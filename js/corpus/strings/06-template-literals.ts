function main() {
  const name: string = "world";
  const n: number = 42;
  const a = `hello ${name}`;
  const b = `${n}${n + 1}`;
  const c = `x${null}y${undefined}z${true}`;
  const d = `line1
line2`;
  const e = `${`nested ${n}`}!`;
  const f = `A\x42${-0}${0 / 0}`;
  return [a, b, c, d.length, d.charCodeAt(5), e, f, `${n}` === "42"];
}
