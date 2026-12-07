function main() {
  var f = () => 1;
  try {
    new (f as any)();
    return "constructed";
  } catch (e) {
    return e instanceof TypeError;
  }
}
