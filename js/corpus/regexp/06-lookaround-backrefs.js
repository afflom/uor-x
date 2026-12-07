function main() {
  var r = [];
  r.push("price: $42, cost: 17".match(/(?<=\$)\d+/)[0], "price: $42, cost: 17".match(/(?<!\$)\b\d+/)[0]);
  r.push("foobar foobaz".replace(/foo(?=baz)/, "X"), "foobar foobaz".replace(/foo(?!bar)/, "X"));
  r.push(/(\w)\1/.exec("hello")[0], /(a)|\1b/.exec("b")[0], /\1(a)/.exec("aa")[0]);
  r.push(/(?<=(\d+)(\d+))$/.exec("1053").slice(1), /(?<=\1(a))b/.exec("aab").index);
  r.push(/(?=(a+))a*b\1/.exec("baaabac"), /(.*?)a(?!(a+)b\2c)\2(.*)/.exec("baaabaac"));
  r.push(/(z)((a+)?(b+)?(c))*/.exec("zaacbbbcac"));
  r.push(/(a*)*/.exec("b"), /(a*)+/.exec("b"), /(?:a|ab)(?:c|bcd)(d*)/.exec("abcd"));
  r.push("1234567".replace(/\B(?=(\d{3})+(?!\d))/g, ","));
  r.push(/^(?:(a)|b)*$/.exec("ab"));
  return r;
}
