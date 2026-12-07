function main() {
  var s = "hello world";
  return [s.concat("!", 1), s.slice(0, 5), s.slice(-5), s.slice(3, 1), s.substring(6), s.substring(5, 0),
          s.indexOf("o"), s.indexOf("o", 5), s.indexOf("z"), s.lastIndexOf("o")];
}
