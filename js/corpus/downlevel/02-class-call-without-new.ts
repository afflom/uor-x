class A {
  constructor() {}
}
function main() {
  try {
    (A as any)();
    return "called";
  } catch (e) {
    return e instanceof TypeError;
  }
}
