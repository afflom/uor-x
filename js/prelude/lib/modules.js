// CommonJS modules. The front end lowers a module as node's module wrapper
// function (frontend/front.mjs MODULE_PARAMETERS) and each require of a
// module, by a string literal, as __require(name, wrapper): `name` the
// module's resolved name, `wrapper` a function whose body is that module's
// wrapper (a κ object of the module graph, loaded when it is first run). The
// realm keeps each module by name, as node's require cache does: a module's
// wrapper runs once and every require of it gives its exports; a require
// that comes back to a module still loading (a cycle) gives the exports it
// has so far; a module whose wrapper throws is forgotten, so a later require
// runs it again.

var __modules_cache = Object.create(null);

function __require(name, wrapper) {
  if (name in __modules_cache) return __modules_cache[name].exports;
  var module = { id: name, filename: name, loaded: false, exports: {} };
  __modules_cache[name] = module;
  var threw = true;
  try {
    wrapper.call(module.exports, module.exports, __modules_dynamicRequire, module, name, __modules_dirname(name));
    threw = false;
  } finally {
    if (threw) delete __modules_cache[name];
  }
  module.loaded = true;
  return module.exports;
}

// a module's own `require` as a value: a require the front end could not
// resolve to a module by its literal is refused
function __modules_dynamicRequire() {
  __unsupported("dynamic require");
}

// the directory part of a module's name: what precedes its last "/"
function __modules_dirname(name) {
  var at = name.lastIndexOf("/");
  return at < 0 ? "." : name.slice(0, at);
}
