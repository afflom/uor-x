function main() {
  var o = null;
  try {
    return o.x;
  } catch (e) {
    return e.message;
  }
}
