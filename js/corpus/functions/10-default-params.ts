function greet(name: string, greeting: string = "hi") {
  return greeting + " " + name;
}
function main() {
  return [greet("a"), greet("b", "yo"), greet("c", undefined)];
}
