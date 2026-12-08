// The JS/TS front end: source text -> JS syntax (a post-order node arena).
//
// 1. TypeScript and JavaScript both go through the TypeScript emitter with
//    target ES5. For TypeScript this erases types and emits the constructs
//    TypeScript itself generates code for: enums, namespaces, parameter
//    properties and decorators. For both, it lowers ES2015+ syntax (let/const,
//    arrows, classes, templates, spread, for-of over arrays) to ES5. The
//    emitter's helpers (__extends, __decorate, __spreadArray, ...) are not
//    emitted (noEmitHelpers); the JS prelude defines them.
//    For a program, faithful.mjs puts back what ES5 loses: arrows that are
//    not constructors, classes that need `new`, temporal dead zones and
//    ES2015 decorator order.
// 2. The ES5 text is parsed again and resolved: every identifier becomes a
//    local slot of its function, a captured cell of an enclosing function, or
//    a global name. Var and function declarations are hoisted to their
//    function.
//    A module (options.module, frontend/modules.mjs) is emitted as CommonJS
//    and its top level is one function, node's module wrapper; a require of
//    a module by a string literal is resolved when compiled (requireOf).
// 3. The result is an arena: a list of nodes in post order, so every child
//    has a smaller index than its parent, plus a table of functions. Anything
//    outside the ES5 subset is an `unsupported` node naming the construct, so
//    the front end never refuses a program. uor-x has no regular
//    expressions: a regex literal and any use of the global RegExp are
//    unsupported nodes, and a run that reaches one is refused.
//
// Usage: node front.mjs <file.ts|file.js> [--json] [--es5]

import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
import { faithful } from "./faithful.mjs";

export const COMPILER_OPTIONS = {
  target: ts.ScriptTarget.ES5,
  module: ts.ModuleKind.None,
  experimentalDecorators: true,
  noEmitHelpers: true,
  removeComments: true,
  downlevelIteration: true,
  useDefineForClassFields: true,
  alwaysStrict: false,
};

// The prelude names a character by its glyph, `"{".charCodeAt(0)`, or a code
// point as Unicode writes it, `"\u0080".charCodeAt(0)`: its emit has the code
// itself, as the built-in String.prototype.charCodeAt gives it (a program's
// call is left to run: a program may replace the method). Sums, differences
// and products of such codes and numerals are emitted as their binary64
// value, as the model computes it. A top-level `const` of the prelude whose
// value folds so is a named constant: each read of it in the same source is
// emitted as that value (the prelude is one source; it is still declared, for
// a library loaded on its own, as prelude/tests do). Its name may be declared
// nowhere else in the source, so no read means another binding.
const FOLD = new Map([
  [ts.SyntaxKind.PlusToken, (a, b) => a + b],
  [ts.SyntaxKind.MinusToken, (a, b) => a - b],
  [ts.SyntaxKind.AsteriskToken, (a, b) => a * b],
]);
function glyphCodes(context) {
  const f = context.factory;
  const numeral = (x) => (x < 0 || Object.is(x, -0) ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, f.createNumericLiteral(-x)) : f.createNumericLiteral(x));
  const valueOf = (n) => {
    if (ts.isNumericLiteral(n)) return Number(n.text);
    if (ts.isParenthesizedExpression(n)) return valueOf(n.expression);
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(n.operand)) return -Number(n.operand.text);
    return undefined;
  };
  // the named constants of the source being visited, by name
  const named = new Map();
  // a name a declaration binds: a constant is read where it is not one of these
  const binds = (n) => (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)
    || ts.isPropertyAssignment(n) || ts.isPropertyAccessExpression(n)) && n.name;
  const visit = (node) => {
    if (ts.isIdentifier(node) && named.has(node.text) && !(node.parent && binds(node.parent) === node)) return numeral(named.get(node.text));
    if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyAccessExpression(node)) {
      // the name a declaration, a property or a member access holds is not a read
      const n = ts.visitEachChild(node, (c) => (c === node.name ? c : visit(c)), context);
      return n;
    }
    const n = ts.visitEachChild(node, visit, context);
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "charCodeAt"
      && ts.isStringLiteral(n.expression.expression) && n.arguments.length === 1 && ts.isNumericLiteral(n.arguments[0])) {
      const code = n.expression.expression.text.charCodeAt(Number(n.arguments[0].text));
      if (code === code) return numeral(code);
    }
    if (ts.isBinaryExpression(n) && FOLD.has(n.operatorToken.kind)) {
      const a = valueOf(n.left), b = valueOf(n.right);
      if (a !== undefined && b !== undefined) {
        const r = FOLD.get(n.operatorToken.kind)(a, b);
        if (Number.isFinite(r)) return numeral(r);
      }
    }
    return n;
  };
  return (sf) => {
    named.clear();
    const declared = new Map();
    (function count(n) {
      if (binds(n) && ts.isIdentifier(n.name) && !ts.isPropertyAssignment(n) && !ts.isPropertyAccessExpression(n))
        declared.set(n.name.text, (declared.get(n.name.text) ?? 0) + 1);
      ts.forEachChild(n, count);
    })(sf);
    for (const statement of sf.statements) {
      if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
      for (const d of statement.declarationList.declarations) {
        const value = ts.isIdentifier(d.name) && d.initializer ? valueOf(visit(d.initializer)) : undefined;
        if (value === undefined) continue;
        if (declared.get(d.name.text) !== 1) throw new Error(`the prelude's constant ${d.name.text} is declared more than once`);
        named.set(d.name.text, value);
      }
    }
    return ts.visitNode(sf, visit);
  };
}

// A module is emitted as CommonJS: its imports are require calls and its
// exports properties of `exports` (frontEnd lowers it as node's module
// wrapper function).
export const MODULE_OPTIONS = { module: ts.ModuleKind.CommonJS };
// The parameters of node's module wrapper function (node's Module.wrapper),
// in its order: what a CommonJS module's top level sees
export const MODULE_PARAMETERS = ["exports", "require", "module", "__filename", "__dirname"];
// the names the top level of a script and a module's wrapper function take
export const PROGRAM_NAME = "%program";
export const MODULE_NAME = "%module";
// The realm's natives a script's prologue calls (Js.Runtime): __declareGlobal
// gives a var its global property, __declareFunction binds a function
// declaration's, and __declareInternal binds a realm-internal function's
// (options.internal), non-writable, non-enumerable and non-configurable.
export const DECLARE_GLOBAL = "__declareGlobal";
export const DECLARE_FUNCTION = "__declareFunction";
export const DECLARE_INTERNAL = "__declareInternal";

// A program's emit is made faithful (faithful.mjs); the prelude's is not: it
// is written against ES5 and defines the helpers faithful.mjs calls.
export function toES5(source, fileName, { program = true, module = null } = {}) {
  const out = ts.transpileModule(source, {
    compilerOptions: { ...COMPILER_OPTIONS, ...(module ? MODULE_OPTIONS : {}), allowJs: true },
    fileName,
    reportDiagnostics: true,
    transformers: program ? { after: [faithful] } : { before: [glyphCodes] },
  });
  const errors = (out.diagnostics || []).filter(
    // transpileModule always sets isolatedModules; its complaint about
    // module: None is not about the program
    (d) => d.category === ts.DiagnosticCategory.Error
      && d.code !== ts.Diagnostics.Option_isolatedModules_can_only_be_used_when_either_option_module_is_provided_or_option_target_is_ES2015_or_higher.code,
  );
  return { text: out.outputText, errors: errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")) };
}

// ---------------------------------------------------------------- numbers --

const f64 = new Float64Array(1);
const u64 = new BigUint64Array(f64.buffer);
export function bitsOf(x) {
  f64[0] = x;
  return u64[0].toString();
}

export function unitsOf(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out;
}

// ----------------------------------------------------------------- scopes --

class FnScope {
  constructor(parent, index) {
    this.parent = parent;
    this.index = index;
    this.bindings = []; // {name, captured}
    this.byName = new Map();
    this.captures = []; // {from: 'slot'|'capture', index}
    this.captureByKey = new Map();
    this.usesArguments = false;
    this.blockNames = []; // stack of Map(name -> slot) for catch parameters
  }
  declare(name) {
    if (this.byName.has(name)) return this.byName.get(name);
    const slot = this.bindings.length;
    this.bindings.push({ name, captured: false });
    this.byName.set(name, slot);
    return slot;
  }
  fresh(name) {
    const slot = this.bindings.length;
    this.bindings.push({ name, captured: false });
    return slot;
  }
  // the scope that binds `name` (null: a global), without capturing it
  ownerOf(name) {
    if (!this.parent) return null;
    return this.lookupOwn(name) !== undefined ? this : this.parent.ownerOf(name);
  }
  lookupOwn(name) {
    for (let i = this.blockNames.length - 1; i >= 0; i--) {
      if (this.blockNames[i].has(name)) return this.blockNames[i].get(name);
    }
    return this.byName.has(name) ? this.byName.get(name) : undefined;
  }
  // Resolve a name to {k:'local',slot} | {k:'capture',index} | {k:'global',name}
  resolve(name) {
    if (!this.parent) {
      // the top level of a script: var and function declarations are
      // properties of the global object; only catch parameters are local
      for (let i = this.blockNames.length - 1; i >= 0; i--) {
        if (this.blockNames[i].has(name)) return { k: "local", slot: this.blockNames[i].get(name) };
      }
      return { k: "global", name };
    }
    const own = this.lookupOwn(name);
    if (own !== undefined) return { k: "local", slot: own };
    if (name === "arguments" && this.parent) {
      this.usesArguments = true;
      return { k: "local", slot: this.declare("arguments") };
    }
    if (!this.parent) return { k: "global", name };
    const outer = this.parent.resolve(name);
    if (outer.k === "global") return outer;
    let from;
    if (outer.k === "local") {
      this.parent.bindings[outer.slot].captured = true;
      from = { from: "slot", index: outer.slot };
    } else {
      from = { from: "capture", index: outer.index };
    }
    const key = from.from + ":" + from.index;
    if (!this.captureByKey.has(key)) {
      this.captureByKey.set(key, this.captures.length);
      this.captures.push(from);
    }
    return { k: "capture", index: this.captureByKey.get(key) };
  }
}

// ------------------------------------------------------------------ arena --

const SK = ts.SyntaxKind;

const BINARY = new Map([
  [SK.PlusToken, "add"], [SK.MinusToken, "sub"], [SK.AsteriskToken, "mul"],
  [SK.SlashToken, "div"], [SK.PercentToken, "rem"], [SK.AsteriskAsteriskToken, "exp"],
  [SK.EqualsEqualsToken, "looseEq"], [SK.ExclamationEqualsToken, "looseNe"],
  [SK.EqualsEqualsEqualsToken, "strictEq"], [SK.ExclamationEqualsEqualsToken, "strictNe"],
  [SK.LessThanToken, "lt"], [SK.LessThanEqualsToken, "le"],
  [SK.GreaterThanToken, "gt"], [SK.GreaterThanEqualsToken, "ge"],
  [SK.AmpersandToken, "bitAnd"], [SK.BarToken, "bitOr"], [SK.CaretToken, "bitXor"],
  [SK.LessThanLessThanToken, "shl"], [SK.GreaterThanGreaterThanToken, "shr"],
  [SK.GreaterThanGreaterThanGreaterThanToken, "ushr"],
  [SK.InstanceOfKeyword, "instanceOf"], [SK.InKeyword, "hasIn"],
]);
const COMPOUND = new Map([
  [SK.PlusEqualsToken, "add"], [SK.MinusEqualsToken, "sub"], [SK.AsteriskEqualsToken, "mul"],
  [SK.SlashEqualsToken, "div"], [SK.PercentEqualsToken, "rem"], [SK.AsteriskAsteriskEqualsToken, "exp"],
  [SK.AmpersandEqualsToken, "bitAnd"], [SK.BarEqualsToken, "bitOr"], [SK.CaretEqualsToken, "bitXor"],
  [SK.LessThanLessThanEqualsToken, "shl"], [SK.GreaterThanGreaterThanEqualsToken, "shr"],
  [SK.GreaterThanGreaterThanGreaterThanEqualsToken, "ushr"],
]);
const LOGICAL = new Map([
  [SK.AmpersandAmpersandToken, "and"], [SK.BarBarToken, "or"], [SK.QuestionQuestionToken, "coalesce"],
]);
const UNARY = new Map([
  [SK.MinusToken, "neg"], [SK.PlusToken, "plus"], [SK.ExclamationToken, "not"], [SK.TildeToken, "bitNot"],
]);

// options: { program } (false for the prelude, see toES5); { internal }, a
// prefix: a script's top-level function declaration whose name has it is
// bound by __declareInternal (the prelude's internal helpers,
// frontend/prelude.mjs INTERNAL_PREFIX); and { module,
// requireOf } for one file of a program of modules: with `module` the file is
// a CommonJS module, lowered as one function, node's module wrapper
// (MODULE_PARAMETERS), its function 0; without it a script whose global
// `require` is the module system's. Each `require("<specifier>")` the
// emit holds is `__require(name, wrapper)` (prelude/lib/modules.js), where
// requireOf(specifier) gives { name, path }: the required module's name and
// the path of its wrapper's body, which `wrapper`, a stub, names. A require
// of anything but a string literal is an `unsupported` node.
export function frontEnd(source, fileName = "input.ts", options = {}) {
  const { module = false, requireOf = null, internal = null } = options;
  const es5 = toES5(source, fileName, options);
  const sf = ts.createSourceFile(ts.removeFileExtension(fileName) + ".js", es5.text, ts.ScriptTarget.ES5, true, ts.ScriptKind.JS);
  const nodes = [];
  const functions = [];
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const push = (node, n) => {
    if (n) node.line = lineOf(n);
    nodes.push(node);
    return nodes.length - 1;
  };
  const unsupported = (n, what) => push({ k: "unsupported", what: what || SK[n.kind] }, n);

  // The modules the source requires, by name, in the order of their first
  // require; and the stub of each required wrapper, by its body's path: a
  // function of no body of its own, whose closures run that path's.
  const requires = [];
  const stubs = new Map();
  const stubOf = (path, n) => {
    if (!stubs.has(path)) {
      functions.push({ name: "", params: MODULE_PARAMETERS.map((_, i) => i), bindings: [], captures: [], selfSlot: null,
        argumentsSlot: null, hoisted: [], body: [], line: lineOf(n), unsupported: null, path });
      stubs.set(path, functions.length - 1);
    }
    return stubs.get(path);
  };
  // the module wrapper's scope, whose `require` is the module system's
  let moduleScope = null;
  // a call of the module system's `require`: __require(name, wrapper), or
  // null for any other call
  function requireCall(fs, n) {
    const callee = skipParens(n.expression);
    if (!requireOf || !ts.isIdentifier(callee) || callee.text !== "require") return null;
    if (module ? fs.ownerOf(callee.text) !== moduleScope : fs.ownerOf(callee.text) !== null) return null;
    const [specifier] = n.arguments;
    if (n.arguments.length !== 1 || !ts.isStringLiteral(specifier)) return unsupported(n, "dynamic require");
    const target = requireOf(specifier.text);
    if (target === null) return unsupported(n, `require of ${specifier.text}, which resolves to no module`);
    if (!requires.includes(target.name)) requires.push(target.name);
    const fn = push({ k: "read", ref: { k: "global", name: "__require" } }, n);
    const name = push({ k: "text", units: unitsOf(target.name) }, specifier);
    const wrapper = push({ k: "function", fn: stubOf(target.path, n) }, n);
    return push({ k: "call", callee: fn, args: [name, wrapper] }, n);
  }

  // Hoisting: collect var names and function declarations of a function body
  // (not descending into nested functions).
  function hoist(scope, stmts) {
    const fns = [];
    const visit = (n) => {
      if (!n) return;
      if (ts.isFunctionDeclaration(n)) {
        if (n.name) scope.declare(n.name.text);
        fns.push(n);
        return;
      }
      if (ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isClassLike(n)) return;
      if (ts.isVariableDeclarationList(n)) {
        for (const d of n.declarations) if (ts.isIdentifier(d.name)) scope.declare(d.name.text);
      }
      ts.forEachChild(n, visit);
    };
    stmts.forEach(visit);
    return fns;
  }

  // kind: "program" (a script's top level), "module" (a module's, as its
  // wrapper function) or "function"
  function lowerFunction(scope, node, kind = "function") {
    const isProgram = kind === "program";
    const index = functions.length;
    functions.push(null); // reserve: functions are numbered in pre-order
    const fs = new FnScope(scope, index);
    const params = [];
    let defaultsOrRest = false;
    if (kind === "module") {
      moduleScope = fs;
      for (const p of MODULE_PARAMETERS) params.push(fs.declare(p));
    } else if (!isProgram) {
      for (const p of node.parameters) {
        if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken) defaultsOrRest = true;
        params.push(ts.isIdentifier(p.name) ? fs.declare(p.name.text) : fs.fresh("%pattern"));
      }
    }
    // a named function expression sees its own name
    let selfSlot = null;
    if (!isProgram && ts.isFunctionExpression(node) && node.name) {
      selfSlot = fs.declare(node.name.text);
    }
    const stmts = kind !== "function" ? node.statements : node.body ? (ts.isBlock(node.body) ? node.body.statements : null) : [];
    const hoisted = stmts ? hoist(fs, stmts) : [];
    let hoistedDecls = hoisted.map((f) => ({ slot: fs.lookupOwn(f.name.text), fn: lowerFunction(fs, f) }));
    let body;
    if (stmts) body = stmts.map((s) => stmt(fs, s));
    else {
      // concise arrow body (only if the emitter left one)
      const e = expr(fs, node.body);
      body = [push({ k: "return", value: e }, node.body)];
    }
    if (isProgram) {
      // global declaration instantiation: each var name gets an undefined
      // global property unless one exists, then each function declaration
      // is bound, before any statement runs
      const prologue = [];
      const fnNames = new Set(hoisted.map((f) => f.name.text));
      for (const b of fs.bindings) {
        if (fnNames.has(b.name) || b.name.startsWith("%")) continue;
        const callee = push({ k: "read", ref: { k: "global", name: DECLARE_GLOBAL } }, node);
        const arg = push({ k: "text", units: unitsOf(b.name) }, node);
        prologue.push(push({ k: "expression", expr: push({ k: "call", callee, args: [arg] }, node) }, node));
      }
      for (const h of hoistedDecls) {
        const name = fs.bindings[h.slot].name;
        const value = push({ k: "function", fn: h.fn }, node);
        const declare = internal !== null && name.startsWith(internal) ? DECLARE_INTERNAL : DECLARE_FUNCTION;
        const callee = push({ k: "read", ref: { k: "global", name: declare } }, node);
        const arg = push({ k: "text", units: unitsOf(name) }, node);
        prologue.push(push({ k: "expression", expr: push({ k: "call", callee, args: [arg, value] }, node) }, node));
      }
      hoistedDecls = [];
      body = prologue.concat(body);
      // the observer's result is the program's completion value
      if (fs.byName.has("__result")) {
        const r = push({ k: "read", ref: { k: "global", name: "__result" } }, node);
        body.push(push({ k: "return", value: r }, node));
      }
    }
    const record = {
      name: isProgram ? PROGRAM_NAME : kind === "module" ? MODULE_NAME : node.name && ts.isIdentifier(node.name) ? node.name.text : "",
      params,
      bindings: fs.bindings,
      captures: fs.captures,
      selfSlot,
      argumentsSlot: fs.usesArguments ? fs.lookupOwn("arguments") : null,
      hoisted: hoistedDecls,
      body,
      line: lineOf(node),
      unsupported: defaultsOrRest ? "parameter pattern" : null,
      // the function's own body (a stub naming another's has its path)
      path: null,
    };
    functions[index] = record;
    return index;
  }

  function target(fs, n) {
    n = skipParens(n);
    if (ts.isIdentifier(n)) return { k: "binding", ref: fs.resolve(n.text) };
    if (ts.isPropertyAccessExpression(n)) return { k: "member", object: expr(fs, n.expression), key: unitsOf(n.name.text) };
    if (ts.isElementAccessExpression(n)) return { k: "index", object: expr(fs, n.expression), key: expr(fs, n.argumentExpression) };
    return { k: "unsupported", what: SK[n.kind] };
  }

  function skipParens(n) {
    while (ts.isParenthesizedExpression(n)) n = n.expression;
    return n;
  }

  // `value` held in a fresh local while `steps(tmp)` run; the result is the local
  function withTemp(fs, n, value, steps) {
    const slot = fs.fresh("%tmp");
    const tmp = () => push({ k: "read", ref: { k: "local", slot } }, n);
    const first = push({ k: "assign", op: null, target: { k: "binding", ref: { k: "local", slot } }, value }, n);
    const rest = steps(tmp);
    return push({ k: "sequence", exprs: [first, ...rest, tmp()] }, n);
  }

  function propertyKeyUnits(nm) {
    if (ts.isIdentifier(nm) || ts.isStringLiteral(nm)) return unitsOf(nm.text);
    if (ts.isNumericLiteral(nm)) return unitsOf(String(Number(nm.text)));
    return null;
  }

  // An object literal with get/set accessors: each property is defined in
  // source order with Object.defineProperty (a getter and a setter of the same
  // name form one property, at the place of the first)
  function objectWithAccessors(fs, n) {
    const order = [], byKey = new Map();
    for (const p of n.properties) {
      const key = propertyKeyUnits(p.name);
      if (!key) return unsupported(p, "computed property name");
      const k = key.join(",");
      if (!byKey.has(k) || ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) {
        const entry = { key, data: null, get: null, set: null };
        if (byKey.has(k)) order.splice(order.indexOf(byKey.get(k)), 1);
        byKey.set(k, entry);
        order.push(entry);
      }
      const e = byKey.get(k);
      if (ts.isGetAccessorDeclaration(p)) { e.get = p; e.data = null; }
      else if (ts.isSetAccessorDeclaration(p)) { e.set = p; e.data = null; }
      else e.data = p;
    }
    const empty = push({ k: "object", props: [] }, n);
    const bool = (v) => push({ k: "boolean", value: v }, n);
    return withTemp(fs, n, empty, (tmp) => order.map((e) => {
      const props = [];
      if (e.data) {
        const value = ts.isShorthandPropertyAssignment(e.data)
          ? push({ k: "read", ref: fs.resolve(e.data.name.text) }, e.data) : expr(fs, e.data.initializer);
        props.push({ key: unitsOf("value"), value }, { key: unitsOf("writable"), value: bool(true) });
      } else {
        if (e.get) props.push({ key: unitsOf("get"), value: push({ k: "function", fn: lowerFunction(fs, e.get) }, e.get) });
        if (e.set) props.push({ key: unitsOf("set"), value: push({ k: "function", fn: lowerFunction(fs, e.set) }, e.set) });
      }
      props.push({ key: unitsOf("enumerable"), value: bool(true) }, { key: unitsOf("configurable"), value: bool(true) });
      const desc = push({ k: "object", props }, n);
      const object = push({ k: "read", ref: { k: "global", name: "Object" } }, n);
      return push({ k: "callMember", object, key: { k: "static", units: unitsOf("defineProperty") },
        args: [tmp(), push({ k: "text", units: e.key }, n), desc] }, n);
    }));
  }

  function expr(fs, n) {
    switch (n.kind) {
      case SK.ParenthesizedExpression:
        return expr(fs, n.expression);
      case SK.NumericLiteral:
        return push({ k: "number", bits: bitsOf(Number(n.text)) }, n);
      case SK.StringLiteral:
      case SK.NoSubstitutionTemplateLiteral:
        return push({ k: "text", units: unitsOf(n.text) }, n);
      case SK.TrueKeyword:
        return push({ k: "boolean", value: true }, n);
      case SK.FalseKeyword:
        return push({ k: "boolean", value: false }, n);
      case SK.NullKeyword:
        return push({ k: "null" }, n);
      case SK.ThisKeyword:
        return push({ k: "this" }, n);
      case SK.Identifier: {
        const ref = fs.resolve(n.text);
        if (ref.k === "global" && ref.name === "RegExp") return unsupported(n, "regular expression (RegExp)");
        return push({ k: "read", ref }, n);
      }
      case SK.ArrayLiteralExpression: {
        const elems = [], holes = [];
        n.elements.forEach((e, i) => {
          if (ts.isOmittedExpression(e)) {
            holes.push(i);
            elems.push(push({ k: "unary", op: "void", arg: push({ k: "number", bits: "0" }, e) }, e));
          } else if (ts.isSpreadElement(e)) elems.push(unsupported(e, "SpreadElement"));
          else elems.push(expr(fs, e));
        });
        const array = push({ k: "array", elements: elems }, n);
        if (!holes.length) return array;
        // [a, , b]: the array with undefined in each hole, then the holes deleted
        return withTemp(fs, n, array, (tmp) => holes.map((i) =>
          push({ k: "delete", target: { k: "index", object: tmp(), key: push({ k: "number", bits: bitsOf(i) }, n) } }, n)));
      }
      case SK.RegularExpressionLiteral:
        return unsupported(n, "regular expression");
      case SK.ObjectLiteralExpression: {
        const props = [];
        for (const p of n.properties) {
          if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) {
            let key;
            const nm = p.name;
            if (ts.isIdentifier(nm) || ts.isStringLiteral(nm)) key = unitsOf(nm.text);
            else if (ts.isNumericLiteral(nm)) key = unitsOf(String(Number(nm.text)));
            else return unsupported(p, "computed property name");
            const value = ts.isShorthandPropertyAssignment(p)
              ? push({ k: "read", ref: fs.resolve(p.name.text) }, p)
              : expr(fs, p.initializer);
            props.push({ key, value });
          } else if (ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)) {
            return objectWithAccessors(fs, n);
          } else {
            return unsupported(p, SK[p.kind]); // methods and spread are lowered by the emitter
          }
        }
        return push({ k: "object", props }, n);
      }
      case SK.FunctionExpression:
      case SK.ArrowFunction: {
        if (n.asteriskToken) return unsupported(n, "generator function");
        if (n.modifiers && n.modifiers.some((m) => m.kind === SK.AsyncKeyword)) return unsupported(n, "async function");
        const index = lowerFunction(fs, n);
        return push({ k: "function", fn: index }, n);
      }
      case SK.PrefixUnaryExpression: {
        if (n.operator === SK.PlusPlusToken || n.operator === SK.MinusMinusToken) {
          const t = target(fs, n.operand);
          return push({ k: "update", op: n.operator === SK.PlusPlusToken ? "increment" : "decrement", prefix: true, target: t }, n);
        }
        // fold a negative numeric literal into one constant (-0 included)
        if (n.operator === SK.MinusToken && ts.isNumericLiteral(n.operand)) {
          return push({ k: "number", bits: bitsOf(-Number(n.operand.text)) }, n);
        }
        const arg = expr(fs, n.operand);
        return push({ k: "unary", op: UNARY.get(n.operator), arg }, n);
      }
      case SK.PostfixUnaryExpression: {
        const t = target(fs, n.operand);
        return push({ k: "update", op: n.operator === SK.PlusPlusToken ? "increment" : "decrement", prefix: false, target: t }, n);
      }
      case SK.TypeOfExpression: {
        const inner = skipParens(n.expression);
        // typeof of an undeclared global does not throw
        if (ts.isIdentifier(inner)) {
          const ref = fs.resolve(inner.text);
          if (ref.k === "global" && inner.text === "RegExp") return unsupported(n, "regular expression (RegExp)");
          if (ref.k === "global") return push({ k: "typeofGlobal", name: inner.text }, n);
        }
        return push({ k: "unary", op: "typeOf", arg: expr(fs, n.expression) }, n);
      }
      case SK.VoidExpression:
        return push({ k: "unary", op: "void", arg: expr(fs, n.expression) }, n);
      case SK.DeleteExpression: {
        const t = target(fs, n.expression);
        if (t.k !== "member" && t.k !== "index") return unsupported(n, "delete of a non-property");
        return push({ k: "delete", target: t }, n);
      }
      case SK.BinaryExpression: {
        const op = n.operatorToken.kind;
        if (op === SK.EqualsToken) {
          const left = skipParens(n.left);
          if (ts.isObjectLiteralExpression(left) || ts.isArrayLiteralExpression(left)) return unsupported(n, "destructuring assignment");
          const t = target(fs, left);
          const v = expr(fs, n.right);
          return push({ k: "assign", op: null, target: t, value: v }, n);
        }
        if (COMPOUND.has(op)) {
          const t = target(fs, n.left);
          const v = expr(fs, n.right);
          return push({ k: "assign", op: COMPOUND.get(op), target: t, value: v }, n);
        }
        if (op === SK.AmpersandAmpersandEqualsToken || op === SK.BarBarEqualsToken || op === SK.QuestionQuestionEqualsToken) {
          return unsupported(n, "logical assignment");
        }
        if (op === SK.CommaToken) {
          const a = expr(fs, n.left);
          const b = expr(fs, n.right);
          return push({ k: "sequence", exprs: [a, b] }, n);
        }
        if (LOGICAL.has(op)) {
          const a = expr(fs, n.left);
          const b = expr(fs, n.right);
          return push({ k: "logical", op: LOGICAL.get(op), left: a, right: b }, n);
        }
        if (BINARY.has(op)) {
          const a = expr(fs, n.left);
          const b = expr(fs, n.right);
          return push({ k: "binary", op: BINARY.get(op), left: a, right: b }, n);
        }
        return unsupported(n, "binary " + SK[op]);
      }
      case SK.ConditionalExpression: {
        const c = expr(fs, n.condition);
        const a = expr(fs, n.whenTrue);
        const b = expr(fs, n.whenFalse);
        return push({ k: "conditional", test: c, then: a, else: b }, n);
      }
      case SK.PropertyAccessExpression: {
        if (n.questionDotToken) return unsupported(n, "optional chain");
        const o = expr(fs, n.expression);
        return push({ k: "member", object: o, key: unitsOf(n.name.text) }, n);
      }
      case SK.ElementAccessExpression: {
        if (n.questionDotToken) return unsupported(n, "optional chain");
        const o = expr(fs, n.expression);
        const key = expr(fs, n.argumentExpression);
        return push({ k: "index", object: o, key }, n);
      }
      case SK.CallExpression: {
        if (n.questionDotToken) return unsupported(n, "optional chain");
        if (n.expression.kind === SK.SuperKeyword) return unsupported(n, "super call");
        const callee = skipParens(n.expression);
        for (const a of n.arguments) if (ts.isSpreadElement(a)) return unsupported(a, "SpreadElement");
        const required = requireCall(fs, n);
        if (required !== null) return required;
        // __unsupported("what"): the prelude refusing a construct the model lacks
        if (ts.isIdentifier(callee) && callee.text === "__unsupported" && fs.resolve(callee.text).k === "global" &&
            n.arguments.length === 1 && ts.isStringLiteral(n.arguments[0]))
          return push({ k: "unsupported", what: n.arguments[0].text, declared: true }, n);
        // a method call keeps its receiver
        if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken) {
          const o = expr(fs, callee.expression);
          const args = n.arguments.map((a) => expr(fs, a));
          return push({ k: "callMember", object: o, key: { k: "static", units: unitsOf(callee.name.text) }, args }, n);
        }
        if (ts.isElementAccessExpression(callee) && !callee.questionDotToken) {
          const o = expr(fs, callee.expression);
          const key = expr(fs, callee.argumentExpression);
          const args = n.arguments.map((a) => expr(fs, a));
          return push({ k: "callMember", object: o, key: { k: "computed", node: key }, args }, n);
        }
        const c = expr(fs, n.expression);
        const args = n.arguments.map((a) => expr(fs, a));
        return push({ k: "call", callee: c, args }, n);
      }
      case SK.NewExpression: {
        const c = expr(fs, n.expression);
        const argsList = n.arguments || [];
        for (const a of argsList) if (ts.isSpreadElement(a)) return unsupported(a, "SpreadElement");
        const args = argsList.map((a) => expr(fs, a));
        return push({ k: "new", callee: c, args }, n);
      }
      default:
        return unsupported(n);
    }
  }

  function block(fs, stmts) {
    return stmts.map((s) => stmt(fs, s));
  }

  function stmt(fs, n) {
    switch (n.kind) {
      case SK.VariableStatement: {
        const parts = [];
        for (const d of n.declarationList.declarations) {
          if (!ts.isIdentifier(d.name)) {
            parts.push(unsupported(d, "destructuring declaration"));
            continue;
          }
          if (!d.initializer) continue;
          const t = { k: "binding", ref: fs.resolve(d.name.text) };
          const v = expr(fs, d.initializer);
          const a = push({ k: "assign", op: null, target: t, value: v }, d);
          parts.push(push({ k: "expression", expr: a }, d));
        }
        return push({ k: "block", body: parts }, n);
      }
      case SK.FunctionDeclaration:
        return push({ k: "empty" }, n); // hoisted
      case SK.ExpressionStatement:
        return push({ k: "expression", expr: expr(fs, n.expression) }, n);
      case SK.Block:
        return push({ k: "block", body: block(fs, n.statements) }, n);
      case SK.EmptyStatement:
      case SK.DebuggerStatement:
        return push({ k: "empty" }, n);
      case SK.IfStatement: {
        const c = expr(fs, n.expression);
        const a = stmt(fs, n.thenStatement);
        const b = n.elseStatement ? stmt(fs, n.elseStatement) : null;
        return push({ k: "if", test: c, then: a, else: b }, n);
      }
      case SK.WhileStatement: {
        const c = expr(fs, n.expression);
        const b = stmt(fs, n.statement);
        return push({ k: "while", test: c, body: b }, n);
      }
      case SK.DoStatement: {
        const b = stmt(fs, n.statement);
        const c = expr(fs, n.expression);
        return push({ k: "doWhile", body: b, test: c }, n);
      }
      case SK.ForStatement: {
        let init = null;
        if (n.initializer) {
          if (ts.isVariableDeclarationList(n.initializer)) {
            const parts = [];
            for (const d of n.initializer.declarations) {
              if (!ts.isIdentifier(d.name)) { parts.push(unsupported(d, "destructuring declaration")); continue; }
              if (!d.initializer) continue;
              const v = expr(fs, d.initializer);
              const a = push({ k: "assign", op: null, target: { k: "binding", ref: fs.resolve(d.name.text) }, value: v }, d);
              parts.push(push({ k: "expression", expr: a }, d));
            }
            init = push({ k: "block", body: parts }, n.initializer);
          } else {
            init = push({ k: "expression", expr: expr(fs, n.initializer) }, n.initializer);
          }
        }
        const test = n.condition ? expr(fs, n.condition) : null;
        const update = n.incrementor ? expr(fs, n.incrementor) : null;
        const body = stmt(fs, n.statement);
        return push({ k: "for", init, test, update, body }, n);
      }
      case SK.ForInStatement: {
        let t;
        if (ts.isVariableDeclarationList(n.initializer)) {
          const d = n.initializer.declarations[0];
          if (!ts.isIdentifier(d.name)) return unsupported(n, "destructuring declaration");
          t = { k: "binding", ref: fs.resolve(d.name.text) };
        } else t = target(fs, n.initializer);
        const o = expr(fs, n.expression);
        const body = stmt(fs, n.statement);
        return push({ k: "forIn", target: t, object: o, body }, n);
      }
      case SK.ReturnStatement:
        return push({ k: "return", value: n.expression ? expr(fs, n.expression) : null }, n);
      case SK.BreakStatement:
        return push({ k: "break", label: n.label ? n.label.text : null }, n);
      case SK.ContinueStatement:
        return push({ k: "continue", label: n.label ? n.label.text : null }, n);
      case SK.ThrowStatement:
        return push({ k: "throw", value: expr(fs, n.expression) }, n);
      case SK.TryStatement: {
        const body = block(fs, n.tryBlock.statements);
        let param = null;
        let handler = null;
        if (n.catchClause) {
          const decl = n.catchClause.variableDeclaration;
          const scopeMap = new Map();
          if (decl) {
            if (!ts.isIdentifier(decl.name)) return unsupported(n, "destructuring catch parameter");
            param = fs.fresh(decl.name.text);
            scopeMap.set(decl.name.text, param);
          }
          fs.blockNames.push(scopeMap);
          handler = block(fs, n.catchClause.block.statements);
          fs.blockNames.pop();
        }
        const finalizer = n.finallyBlock ? block(fs, n.finallyBlock.statements) : null;
        return push({ k: "try", body, param, handler, finalizer }, n);
      }
      case SK.SwitchStatement: {
        const d = expr(fs, n.expression);
        const cases = n.caseBlock.clauses.map((c) => ({
          test: ts.isCaseClause(c) ? expr(fs, c.expression) : null,
          body: block(fs, c.statements),
        }));
        return push({ k: "switch", discriminant: d, cases }, n);
      }
      case SK.LabeledStatement: {
        const b = stmt(fs, n.statement);
        return push({ k: "labeled", label: n.label.text, body: b }, n);
      }
      default:
        return unsupported(n);
    }
  }

  // a module's wrapper sees the script's global scope around it
  const program = module ? lowerFunction(new FnScope(null, null), sf, "module") : lowerFunction(null, sf, "program");
  // a "use strict" directive is an expression statement of a string: harmless
  return { source: fileName, es5: es5.text, errors: es5.errors, program, nodes, functions, requires };
}

// --------------------------------------------------------------- the CLI --

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  const src = fs.readFileSync(file, "utf8");
  const result = frontEnd(src, path.basename(file));
  if (process.argv.includes("--es5")) process.stdout.write(result.es5);
  else process.stdout.write(JSON.stringify(result, null, 1) + "\n");
}
