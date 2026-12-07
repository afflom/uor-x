// What TypeScript's ES5 emit loses, put back into the ES5 it writes. An
// "after" transformer of the emit (front.mjs), so it sees each emitted node
// and, through ts.getOriginalNode, the source construct it came from:
//
// - an arrow function is not a constructor: its function expression is
//   wrapped in __arrow (prelude/lib/tshelpers.js), which makes it one that
//   `new` refuses and that has no `prototype`;
// - a class constructor cannot be called without `new`: its function starts
//   with __classCallCheck(this, C);
// - `let`, `const` and `class` bindings have a temporal dead zone: entering
//   the block that declares them sets them to the prelude's __uninitialized,
//   and each reference that may run before the declaration (it comes before
//   it in the text, or sits in a function nested in the declaring one) goes
//   through __tdz, which throws V8's ReferenceError on __uninitialized. A
//   reference that names some other variable of the same name only passes
//   through __tdz, since no other variable ever holds __uninitialized;
// - a decorated class's decorators run after its binding is assigned, as
//   in ES2015+ (`let C = class C {}; __decorate(...)`): the __decorate
//   statements at the end of the class's IIFE move after its `var`.
import ts from "typescript";

const f = ts.factory;
const LEXICAL = ts.NodeFlags.Let | ts.NodeFlags.Const;
const call = (name, ...args) => f.createCallExpression(f.createIdentifier(name), undefined, args);
const text = (id) => f.createStringLiteral(ts.idText(id));

// the emitted names a statement declares, if its source was let, const or class
function lexicalNames(stmt) {
  if (!ts.isVariableStatement(stmt)) return [];
  const o = ts.getOriginalNode(stmt);
  const lexical = ts.isClassDeclaration(o) || (ts.isVariableStatement(o) && (o.declarationList.flags & LEXICAL));
  if (!lexical) return [];
  const names = [];
  const collect = (b) => (ts.isIdentifier(b) ? names.push(b) : b.elements && b.elements.forEach((e) => e.name && collect(e.name)));
  stmt.declarationList.declarations.forEach((d) => collect(d.name));
  return names.map((n) => ({ name: ts.idText(n), end: o.end }));
}

// the statements of a class IIFE `var C = (function () { ...; return C; }())`
function classIife(stmt) {
  if (!ts.isVariableStatement(stmt) || !ts.isClassDeclaration(ts.getOriginalNode(stmt))) return null;
  const [d] = stmt.declarationList.declarations;
  const e = d && d.initializer && ts.skipOuterExpressions(d.initializer);
  if (!e || !ts.isCallExpression(e)) return null;
  const fn = ts.skipOuterExpressions(e.expression);
  if (!ts.isFunctionExpression(fn) || !ts.isIdentifier(d.name)) return null;
  return { name: ts.idText(d.name), decl: d, call: e, fn };
}

const isDecorate = (s) => {
  if (!ts.isExpressionStatement(s)) return false;
  let e = s.expression;
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) e = e.right;
  return ts.isCallExpression(e) && ts.isIdentifier(e.expression) && ts.idText(e.expression) === "__decorate";
};

export function faithful(context) {
  const sourcePos = (n) => ts.getOriginalNode(n).pos;
  // per function: {names: name -> the source ends of its lexical
  // declarations, expression: a function expression made at source `pos`}
  const frames = [];
  const declared = (stmts) => {
    const m = new Map();
    const scan = (n) => {
      if (ts.isFunctionLike(n)) return;
      for (const { name, end } of lexicalNames(n)) (m.get(name) || m.set(name, []).get(name)).push(end);
      ts.forEachChild(n, scan);
    };
    stmts.forEach(scan);
    return m;
  };
  // the other names a function declares (vars, functions, parameters, its own
  // name): they shadow an outer lexical binding
  const shadowing = (n) => {
    const own = new Set();
    const bind = (b) => (ts.isIdentifier(b) ? own.add(ts.idText(b)) : b.elements && b.elements.forEach((e) => e.name && bind(e.name)));
    if (n.name) own.add(ts.idText(n.name));
    n.parameters.forEach((p) => bind(p.name));
    const scan = (c) => {
      if (ts.isFunctionDeclaration(c) && c.name) own.add(ts.idText(c.name));
      if (ts.isFunctionLike(c)) return;
      if (ts.isVariableDeclaration(c)) bind(c.name);
      ts.forEachChild(c, scan);
    };
    if (n.body) n.body.statements.forEach(scan);
    return own;
  };
  const frame = (names, n) => ({ names, own: n ? shadowing(n) : new Set(), expression: !!n && ts.isFunctionExpression(n), pos: n ? sourcePos(n) : 0 });
  // does a reference to `name` at source position `pos` need the check? In
  // the declaring function, if it comes before a declaration; in a nested
  // one, unless that function is an expression made after every
  // declaration (a function declaration is hoisted: it can run earlier)
  const needsCheck = (name, pos) => {
    for (let i = frames.length - 1; i >= 0; i--) {
      const ends = frames[i].names.get(name);
      if (!ends) {
        if (frames[i].own.has(name)) return false;
        continue;
      }
      if (i === frames.length - 1) return pos < 0 || ends.some((end) => pos < end);
      const inner = frames[i + 1];
      return !(inner.expression && inner.pos >= 0 && ends.every((end) => inner.pos >= end));
    }
    return false;
  };
  const checked = (id) => (needsCheck(ts.idText(id), sourcePos(id)) ? call("__tdz", id, text(id)) : id);

  const inFunction = (n, visitBody) => {
    frames.push(frame(declared(n.body ? n.body.statements : []), n));
    const out = visitBody();
    frames.pop();
    return out;
  };

  // a statement list: lexical bindings start uninitialized, class decorators
  // move after the class
  const statements = (list) => {
    const out = [];
    const names = list.flatMap(lexicalNames).map((n) => n.name);
    if (names.length) {
      out.push(f.createExpressionStatement(names.map((n) => f.createAssignment(f.createIdentifier(n), f.createIdentifier("__uninitialized")))
        .reduce((a, b) => f.createComma(a, b))));
    }
    for (const s of list) {
      const iife = classIife(s);
      if (iife) {
        const body = iife.fn.body.statements;
        const own = new Set();
        body.forEach((b) => {
          if (ts.isFunctionDeclaration(b) && b.name) own.add(ts.idText(b.name));
          if (ts.isVariableStatement(b)) b.declarationList.declarations.forEach((d) => ts.isIdentifier(d.name) && own.add(ts.idText(d.name)));
        });
        own.delete(iife.name);
        let k = body.length - 1;
        while (k > 0 && isDecorate(body[k - 1])) k--;
        const moved = body.slice(k, body.length - 1);
        const usesOwn = (n) => (ts.isIdentifier(n) && own.has(ts.idText(n))) || ts.forEachChild(n, usesOwn);
        if (moved.length && ts.isReturnStatement(body[body.length - 1]) && !moved.some(usesOwn)) {
          const fn = f.updateFunctionExpression(iife.fn, iife.fn.modifiers, iife.fn.asteriskToken, iife.fn.name, iife.fn.typeParameters, iife.fn.parameters, iife.fn.type,
            f.updateBlock(iife.fn.body, [...body.slice(0, k), body[body.length - 1]]));
          const replaced = ts.visitEachChild(s, function swap(n) { return n === iife.fn ? fn : ts.visitEachChild(n, swap, context); }, context);
          out.push(visit(replaced), ...moved.map(visit));
          continue;
        }
      }
      const v = visit(s);
      if (Array.isArray(v)) out.push(...v); else if (v) out.push(v);
    }
    return out;
  };

  // the constructor's own `this`: a derived class's emit substitutes `_this`
  // for `this`, which is not yet assigned where the check runs
  const receiver = () => ts.setEmitFlags(f.createThis(), ts.EmitFlags.NoSubstitution);
  const constructorCheck = (fnDecl, className) =>
    f.updateFunctionDeclaration(fnDecl, fnDecl.modifiers, fnDecl.asteriskToken, fnDecl.name, fnDecl.typeParameters, fnDecl.parameters, fnDecl.type,
      f.updateBlock(fnDecl.body, [f.createExpressionStatement(call("__classCallCheck", receiver(), f.createIdentifier(className))), ...fnDecl.body.statements]));

  function visit(n) {
    if (ts.isIdentifier(n)) return checked(n);
    if (ts.isSourceFile(n)) {
      frames.push(frame(declared(n.statements), null));
      const out = f.updateSourceFile(n, statements(n.statements));
      frames.pop();
      return out;
    }
    if (ts.isBlock(n)) return f.updateBlock(n, statements(n.statements));
    if (ts.isCaseClause(n)) return f.updateCaseClause(n, visit(n.expression), statements(n.statements));
    if (ts.isDefaultClause(n)) return f.updateDefaultClause(n, statements(n.statements));
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)) {
      const body = inFunction(n, () => n.body && f.updateBlock(n.body, statements(n.body.statements)));
      const fn = ts.isFunctionDeclaration(n)
        ? f.updateFunctionDeclaration(n, n.modifiers, n.asteriskToken, n.name, n.typeParameters, n.parameters, n.type, body)
        : f.updateFunctionExpression(n, n.modifiers, n.asteriskToken, n.name, n.typeParameters, n.parameters, n.type, body);
      if (ts.isFunctionExpression(n) && ts.isArrowFunction(ts.getOriginalNode(n))) return call("__arrow", fn);
      // a class IIFE's constructor: the function declaration named as the class
      if (ts.isFunctionExpression(n) && classOf.has(n)) {
        const name = classOf.get(n);
        const stmts = fn.body.statements.map((s) => (ts.isFunctionDeclaration(s) && s.name && ts.idText(s.name) === name ? constructorCheck(s, name) : s));
        return f.updateFunctionExpression(fn, fn.modifiers, fn.asteriskToken, fn.name, fn.typeParameters, fn.parameters, fn.type, f.updateBlock(fn.body, stmts));
      }
      return fn;
    }
    if (ts.isVariableStatement(n)) {
      const iife = classIife(n);
      if (iife) classOf.set(iife.fn, iife.name);
    }
    if (ts.isPropertyAccessExpression(n)) return f.updatePropertyAccessExpression(n, visit(n.expression), n.name);
    if (ts.isPropertyAssignment(n)) return f.updatePropertyAssignment(n, ts.isComputedPropertyName(n.name) ? visit(n.name) : n.name, visit(n.initializer));
    if (ts.isVariableDeclaration(n)) return f.updateVariableDeclaration(n, n.name, n.exclamationToken, n.type, n.initializer && visit(n.initializer));
    if (ts.isParameter(n) || ts.isBreakOrContinueStatement(n)) return n;
    if (ts.isLabeledStatement(n)) return f.updateLabeledStatement(n, n.label, visit(n.statement));
    if (ts.isCatchClause(n)) return f.updateCatchClause(n, n.variableDeclaration, visit(n.block));
    if (ts.isForInStatement(n) && ts.isIdentifier(n.initializer)) return f.updateForInStatement(n, n.initializer, visit(n.expression), visit(n.statement));
    if (ts.isBinaryExpression(n) && ts.isIdentifier(n.left) && ts.isAssignmentOperator(n.operatorToken.kind)) {
      const id = n.left;
      if (!needsCheck(ts.idText(id), sourcePos(id))) return f.updateBinaryExpression(n, id, n.operatorToken, visit(n.right));
      // `x = v` evaluates v, then refuses; a compound assignment reads x first
      if (n.operatorToken.kind === ts.SyntaxKind.EqualsToken) return f.updateBinaryExpression(n, id, n.operatorToken, call("__tdzSet", id, text(id), visit(n.right)));
      return f.createComma(call("__tdz", id, text(id)), f.updateBinaryExpression(n, id, n.operatorToken, visit(n.right)));
    }
    if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && ts.isIdentifier(n.operand)
      && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) {
      return needsCheck(ts.idText(n.operand), sourcePos(n.operand)) ? f.createComma(call("__tdz", n.operand, text(n.operand)), n) : n;
    }
    return ts.visitEachChild(n, visit, context);
  }
  const classOf = new Map();
  return (sf) => visit(sf);
}
