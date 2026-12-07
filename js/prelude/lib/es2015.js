// What TypeScript's ES5 emit loses, put back by frontend/faithful.mjs, which
// calls these from a program's ES5 text (the runtime provides __arrow). ES5
// only. A let, const or class binding holds __uninitialized from the start of
// its block to its declaration; nothing else ever holds it.

var __uninitialized = Object.freeze(Object.create(null));

function __tdz(value, name) {
  if (value === __uninitialized) throw new ReferenceError("Cannot access '" + name + "' before initialization");
  return value;
}

// `name = next` where name may still be uninitialized: next is evaluated first
function __tdzSet(value, name, next) {
  __tdz(value, name);
  return next;
}

function __classCallCheck(self, C) {
  if (!(self instanceof C)) throw new TypeError("Class constructor " + C.name + " cannot be invoked without 'new'");
}
