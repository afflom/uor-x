function main() {
  try {
    x = 1;
    let x = 2;
    return x;
  } catch (e) {
    return e instanceof ReferenceError;
  }
}
