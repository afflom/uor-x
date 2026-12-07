interface Token { kind: string; text: string; pos: number }

function tokenize(src: string): Token[] {
  const rules: [string, RegExp][] = [
    ["ws", /\s+/y],
    ["num", /\d+(?:\.\d+)?(?:e[+-]?\d+)?/iy],
    ["id", /[A-Za-z_$][\w$]*/y],
    ["str", /"(?:[^"\\]|\\.)*"/y],
    ["op", /[-+*\/%()=<>!]=?|&&|\|\|/y],
  ];
  const out: Token[] = [];
  let pos = 0;
  while (pos < src.length) {
    let matched = false;
    for (let i = 0; i < rules.length; i++) {
      const re = rules[i][1];
      re.lastIndex = pos;
      const m = re.exec(src);
      if (m) {
        if (rules[i][0] !== "ws") out.push({ kind: rules[i][0], text: m[0], pos: pos });
        pos = re.lastIndex;
        matched = true;
        break;
      }
    }
    if (!matched) throw new SyntaxError("bad char at " + pos);
  }
  return out;
}

function main() {
  const toks = tokenize('x1 = 3.5e2 * (y + "a\\"b") >= 10 && z');
  const r: any[] = [toks.length, toks.map((t) => t.kind + ":" + t.text).join(" ")];
  try { tokenize("a # b"); } catch (e) { r.push((e as Error).name, (e as Error).message); }
  const template = "Hello {name}, you are {age}! {missing}";
  const vars: { [k: string]: string } = { name: "Ada", age: "36" };
  r.push(template.replace(/\{(\w+)\}/g, (m: string, k: string) => (k in vars ? vars[k] : m)));
  const csv = 'a,"b,c",d\n1,2,"3 ""q"""';
  r.push(csv.split(/\r?\n/).map((line) => line.match(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)));
  return r;
}
