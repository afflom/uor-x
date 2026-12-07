function Animal(name) { this.name = name; }
Animal.prototype.speak = function () { return this.name + " makes a sound"; };
function Dog(name) { Animal.call(this, name); }
Dog.prototype = Object.create(Animal.prototype);
Dog.prototype.constructor = Dog;
Dog.prototype.speak = function () { return this.name + " barks"; };
function main() {
  var d = new Dog("rex");
  var a = new Animal("cat");
  return [d instanceof Dog, d instanceof Animal, d instanceof Object, a instanceof Dog,
          [] instanceof Array, [] instanceof Object, d.speak(), a.speak(), (function () {}) instanceof Function];
}
