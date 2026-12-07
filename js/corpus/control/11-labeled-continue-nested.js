function main() {
  var out = [];
  outer: for (var i = 0; i < 4; i++) {
    inner: for (var j = 0; j < 4; j++) {
      if (j === i) continue outer;
      if (i + j === 5) break outer;
      for (var k = 0; k < 3; k++) {
        if (k === 1) continue inner;
        out.push("" + i + j + k);
      }
    }
  }
  var w = [];
  var n = 0;
  lbl: while (n < 10) {
    n++;
    do {
      if (n % 3 === 0) continue lbl;
      w.push(n);
    } while (false);
  }
  var b = [];
  blk: { b.push(1); if (n) break blk; b.push(2); }
  return [out.join(" "), w, b, i, j, k];
}
