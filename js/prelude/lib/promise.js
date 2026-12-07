// Promise and the job queue (ECMAScript 27.2 and 9.5). Jobs run in order
// when __drainJobs is called, which the observer does after main returns,
// as a host runs its microtask queue once the script has finished.
// async functions are TypeScript's __awaiter over this Promise. ES5 only.

var __jobs = [], __jobHead = 0;
function __enqueueJob(f, a, b) {
  __jobs.push([f, a, b]);
}
function __drainJobs() {
  while (__jobHead < __jobs.length) {
    var j = __jobs[__jobHead];
    __jobs[__jobHead++] = undefined;
    j[0](j[1], j[2]);
  }
  __jobs = [];
  __jobHead = 0;
}
var __promiseSlot = __symbolPrivate("PromiseState");
// [[PromiseState]], and the kind of a reaction (fulfilled or rejected)
var __promise_PENDING = 0, __promise_FULFILLED = 1, __promise_REJECTED = 2;

function __describe(v) {
  if (typeof v === "function") return "function";
  if (typeof v === "object" && v !== null) return Array.isArray(v) ? String(v) : "#<Object>";
  if (typeof v === "string") return v;
  return String(v);
}
function __isCallableObject(v) {
  return typeof v === "function";
}

var Promise = function Promise(executor) {
  if (!(this instanceof Promise) || Object.prototype.hasOwnProperty.call(this, __promiseSlot))
    throw new TypeError("Promise constructor cannot be invoked without 'new'");
  if (typeof executor !== "function") throw new TypeError("Promise resolver " + __describe(executor) + " is not a function");
  Object.defineProperty(this, __promiseSlot, { value: { state: __promise_PENDING, value: undefined, fulfil: [], reject: [] } });
  __setBuiltinTag(this, "Promise");
  var fns = __resolvingFunctions(this);
  try {
    executor(fns.resolve, fns.reject);
  } catch (e) {
    fns.reject(e);
  }
};
function __promiseState(p) {
  if ((typeof p === "object" || typeof p === "function") && p !== null && Object.prototype.hasOwnProperty.call(p, __promiseSlot))
    return p[__promiseSlot];
  return null;
}
function __settle(p, state, value) {
  var s = p[__promiseSlot], reactions = state === __promise_FULFILLED ? s.fulfil : s.reject;
  s.state = state;
  s.value = value;
  s.fulfil = undefined;
  s.reject = undefined;
  for (var i = 0; i < reactions.length; i++) __enqueueJob(__reactionJob, reactions[i], value);
}
function __resolvingFunctions(p) {
  var done = false;
  function resolve(resolution) {
    if (done) return;
    done = true;
    if (resolution === p) return __settle(p, __promise_REJECTED, new TypeError("Chaining cycle detected for promise #<Promise>"));
    if ((typeof resolution !== "object" || resolution === null) && typeof resolution !== "function") return __settle(p, __promise_FULFILLED, resolution);
    var then;
    try {
      then = resolution.then;
    } catch (e) {
      return __settle(p, __promise_REJECTED, e);
    }
    if (typeof then !== "function") return __settle(p, __promise_FULFILLED, resolution);
    __enqueueJob(__resolveThenableJob, p, [resolution, then]);
  }
  function reject(reason) {
    if (done) return;
    done = true;
    __settle(p, __promise_REJECTED, reason);
  }
  return { resolve: resolve, reject: reject };
}
function __resolveThenableJob(p, args) {
  var fns = __resolvingFunctions(p);
  try {
    args[1].call(args[0], fns.resolve, fns.reject);
  } catch (e) {
    fns.reject(e);
  }
}
// a reaction: [capability or null, kind (fulfilled or rejected), handler]
function __reactionJob(r, argument) {
  var cap = r[0], handler = r[2], result, ok = true;
  if (handler === undefined) {
    result = argument;
    ok = r[1] === __promise_FULFILLED;
  } else {
    try {
      result = handler(argument);
    } catch (e) {
      result = e;
      ok = false;
    }
  }
  if (cap === null) return;
  if (ok) cap.resolve(result);
  else cap.reject(result);
}
function __newCapability(C) {
  var cap = { promise: undefined, resolve: undefined, reject: undefined };
  if (typeof C !== "function") throw new TypeError("Promise resolve or reject function is not callable");
  cap.promise = new C(function (res, rej) {
    if (cap.resolve !== undefined || cap.reject !== undefined) throw new TypeError("Promise executor has already been invoked with non-undefined arguments");
    cap.resolve = res;
    cap.reject = rej;
  });
  if (typeof cap.resolve !== "function" || typeof cap.reject !== "function") throw new TypeError("Promise resolve or reject function is not callable");
  return cap;
}
function __speciesOf(p) {
  var C = p.constructor;
  if (C === undefined) return Promise;
  if ((typeof C !== "object" || C === null) && typeof C !== "function") throw new TypeError("The .constructor property is not an object");
  var S = C[Symbol.species];
  return S === undefined || S === null ? Promise : S;
}
function __performThen(p, onFulfilled, onRejected, cap) {
  var s = p[__promiseSlot];
  var f = [cap, __promise_FULFILLED, typeof onFulfilled === "function" ? onFulfilled : undefined];
  var r = [cap, __promise_REJECTED, typeof onRejected === "function" ? onRejected : undefined];
  if (s.state === __promise_PENDING) {
    s.fulfil.push(f);
    s.reject.push(r);
  } else __enqueueJob(__reactionJob, s.state === __promise_FULFILLED ? f : r, s.value);
  return cap === null ? undefined : cap.promise;
}

__define(Promise.prototype, "then", function then(onFulfilled, onRejected) {
  if (__promiseState(this) === null) throw new TypeError("Method Promise.prototype.then called on incompatible receiver " + __describe(this));
  return __performThen(this, onFulfilled, onRejected, __newCapability(__speciesOf(this)));
});
__define(Promise.prototype, "catch", function (onRejected) {
  return this.then(undefined, onRejected);
});
__define(Promise.prototype, "finally", function (onFinally) {
  if ((typeof this !== "object" || this === null) && typeof this !== "function")
    throw new TypeError("Method Promise.prototype.finally called on incompatible receiver " + __describe(this));
  var C = __speciesOf(this);
  if (typeof onFinally !== "function") return this.then(onFinally, onFinally);
  return this.then(
    function (value) {
      return __promiseResolve(C, onFinally()).then(function () { return value; });
    },
    function (reason) {
      return __promiseResolve(C, onFinally()).then(function () { throw reason; });
    }
  );
});
Object.defineProperty(Promise.prototype, Symbol.toStringTag, { value: "Promise", writable: false, enumerable: false, configurable: true });
Object.defineProperty(Promise, Symbol.species, { get: function () { return this; }, enumerable: false, configurable: true });

function __promiseResolve(C, x) {
  if (__promiseState(x) !== null && x.constructor === C) return x;
  var cap = __newCapability(C);
  cap.resolve(x);
  return cap.promise;
}
__define(Promise, "resolve", function resolve(x) {
  if ((typeof this !== "object" || this === null) && typeof this !== "function") throw new TypeError("PromiseResolve called on non-object");
  return __promiseResolve(this, x);
});
__define(Promise, "reject", function reject(r) {
  var cap = __newCapability(this);
  cap.reject(r);
  return cap.promise;
});
__define(Promise, "withResolvers", function withResolvers() {
  var cap = __newCapability(this);
  return { promise: cap.promise, resolve: cap.resolve, reject: cap.reject };
});

// all, allSettled, any: count remaining elements, starting at 1
function __promiseCombinator(C, iterable, kind) {
  var cap = __newCapability(C);
  try {
    var resolveFn = C.resolve;
    if (typeof resolveFn !== "function") throw new TypeError("Promise resolve or reject function is not callable");
    var items = __iterableToList(iterable), values = [], remaining = 1;
    for (var i = 0; i < items.length; i++) {
      values.push(undefined);
      var next = resolveFn.call(C, items[i]);
      (function (index) {
        var called = false;
        function settle(v) {
          if (called) return;
          called = true;
          values[index] = v;
          if (--remaining === 0) finish();
        }
        remaining++;
        if (kind === "all") next.then(settle, cap.reject);
        else if (kind === "allSettled")
          next.then(
            function (v) { settle({ status: "fulfilled", value: v }); },
            function (r) { settle({ status: "rejected", reason: r }); }
          );
        else if (kind === "any") next.then(cap.resolve, settle);
        else next.then(cap.resolve, cap.reject);
      })(i);
    }
    function finish() {
      if (kind === "any") {
        var e = new AggregateError(values, "All promises were rejected");
        cap.reject(e);
      } else cap.resolve(values);
    }
    if (kind !== "race" && --remaining === 0) finish();
  } catch (e) {
    cap.reject(e);
  }
  return cap.promise;
}
__define(Promise, "all", function all(iterable) { return __promiseCombinator(this, iterable, "all"); });
__define(Promise, "allSettled", function allSettled(iterable) { return __promiseCombinator(this, iterable, "allSettled"); });
__define(Promise, "any", function any(iterable) { return __promiseCombinator(this, iterable, "any"); });
__define(Promise, "race", function race(iterable) { return __promiseCombinator(this, iterable, "race"); });


var AggregateError = function AggregateError(errors, message) {
  var self = this instanceof AggregateError ? this : Object.create(AggregateError.prototype);
  if (message !== undefined) Object.defineProperty(self, "message", { value: String(message), writable: true, enumerable: false, configurable: true });
  Object.defineProperty(self, "errors", { value: __iterableToList(errors), writable: true, enumerable: false, configurable: true });
  return self;
};
AggregateError.prototype = Object.create(Error.prototype);
__define(AggregateError.prototype, "constructor", AggregateError);
__define(AggregateError.prototype, "name", "AggregateError");
__define(AggregateError.prototype, "message", "");
Object.setPrototypeOf(AggregateError, Error);
