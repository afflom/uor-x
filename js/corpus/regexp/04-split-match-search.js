function main() {
  var r = [];
  r.push("a, b ,c".split(/\s*,\s*/), "a1b2c3".split(/\d/), "a1b2c3".split(/(\d)/));
  r.push("abc".split(/(?:)/), "abc".split(/b/, 1), "a,b,c".split(/,/, 2), "".split(/x/), "".split(/(?:)/));
  r.push("one  two".split(/(\s)+/), "a,b".split(","), "a,b,c".split(",", 2), "abc".split(""));
  r.push("test1 test22 test333".match(/test(\d+)/), "test1 test22 test333".match(/test(\d+)/g));
  r.push("abc".match(/x/g), "abc".match(/x/), "abc".match("b").index);
  r.push("hello world".search(/o/), "hello".search(/z/), "a.b".search("."));
  var re = /o/g;
  re.lastIndex = 5;
  r.push("foo".search(re), re.lastIndex);
  return r;
}
