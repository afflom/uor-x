function main() {
  var o = { n: 3 };
  try {
    throw o;
  } finally {
    o.n = 4;
  }
}
