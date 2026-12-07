function main() {
  var r = [];
  var date = /(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})/;
  var m = date.exec("on 2024-02-29!");
  r.push(m.groups.year, m.groups.month, m.groups.day, Object.keys(m.groups), m.index);
  r.push("2024-02-29".replace(date, "$<day>/$<month>/$<year>"));
  r.push("2024-02-29".replace(date, function () {
    var groups = arguments[arguments.length - 1];
    return groups.month + groups.day;
  }));
  r.push(/(?<ch>.)\k<ch>/.exec("abccd")[0], /(?<ch>.)\k<ch>/.test("abcd"));
  var d = /(?<word>[a-z]+)(\d)?/d.exec("12abc3");
  r.push(d.indices[0], d.indices[1], d.indices[2], d.indices.groups.word);
  var it = "a1b2c3".matchAll(/(?<l>[a-z])(?<n>\d)/g), seq = [];
  var step = it.next();
  while (!step.done) {
    seq.push(step.value.groups.l + step.value.groups.n + "@" + step.value.index);
    step = it.next();
  }
  r.push(seq);
  r.push(/(a)(?:b)(c)/.exec("abc").length, /(a)(?:b)(c)/.exec("abc").groups);
  return r;
}
