function main() {
  var pairs = [];
  outer: for (var i = 0; i < 5; i++) {
    for (var j = 0; j < 5; j++) {
      if (j === i) continue outer;
      if (i === 4) break outer;
      pairs.push(i * 10 + j);
    }
  }
  var k = 0;
  block: {
    k = 1;
    if (k === 1) break block;
    k = 2;
  }
  return [pairs, k, i];
}
