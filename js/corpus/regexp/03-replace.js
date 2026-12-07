function main() {
  var r = [];
  r.push("John Smith".replace(/(\w+)\s(\w+)/, "$2, $1"));
  r.push("aaa".replace(/a/, "b"), "aaa".replace(/a/g, "b"), "aaa".replaceAll(/a/g, "$&$&"));
  r.push("abc".replace(/b/, "[$`|$&|$'|$$]"), "abc".replace(/(b)/, "$1$2$01$10$0"));
  r.push("x-y_z".replace(/[-_]/g, function (m, offset, s) { return "<" + m + offset + s.length + ">"; }));
  r.push("2020-01-31".replace(/(\d+)-(\d+)-(\d+)/, function (all, y, mo, d, off, s) {
    return [d, mo, y].join(".") + "/" + off + "/" + s;
  }));
  r.push("abc".replace(/(x)?b/, function (m, x) { return String(x); }));
  r.push("aaaa".replace(/a*?/g, "-"), "abc".replace(/$/, "!"), "abc".replace(/^/gm, ">"));
  r.push("a.b.c".replace(".", "!"), "a.b.c".replaceAll(".", "!"), "abc".replaceAll("", "-"));
  r.push("camelCaseString".replace(/[A-Z]/g, function (c) { return "_" + c.toLowerCase(); }));
  r.push("  trim me  ".replace(/^\s+|\s+$/g, ""));
  var count = 0;
  "a1b22c333".replace(/\d+/g, function (d) { count += d.length; return d; });
  r.push(count);
  return r;
}
