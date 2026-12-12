// The JS/TS intake (docs/completeness.md C6): a package or a set of files, as
// the TypeScript compiler's ES2025 output, given as plain, serialisable data
// for the JS lowering (C7) and package resolution (C9).
//
// 1. The TypeScript compiler emits every file at TARGET (below) with
//    module `preserve`: only TypeScript's own syntax is erased (types, and the
//    constructs TypeScript generates code for: enums, namespaces, parameter
//    properties, `import x = require()`, legacy decorators). Every ECMAScript
//    construct stays as written: classes, generators, async functions,
//    destructuring, spread, optional chaining, BigInt, RegExp and template
//    literals, modules, private names, static blocks.
// 2. The emitted JavaScript is parsed again (ts.createSourceFile), and its
//    tree is written out as plain JSON nodes: `kind` is the node's
//    ts.SyntaxKind name, `production` the ECMA-262 nonterminal the node
//    instantiates where that is the node's identity (PRODUCTIONS), and each
//    child is under the property name TypeScript gives it (ts.forEachChild
//    names the children; SCALARS the few non-node fields that carry meaning).
// 3. Every specifier a module names (import and export declarations,
//    import(), require()) is resolved by TypeScript's own module resolution
//    (ts.resolveModuleName, `bundler`: node's algorithm with package.json
//    `exports` maps under the import or require condition), and the files it
//    reaches join the intake until the graph is closed. An import() or
//    require() of anything but a string literal is kept as a node with no
//    specifier; C9 resolves it against the compiled graph.
// 4. A node of a kind the intake cannot carry (not an ECMA-262 2025
//    construct, or a syntax error) is still written out, and is reported as a
//    typed refusal naming its SyntaxKind. Nothing is dropped.
//
// The intake (intakeFiles, intakePackage) is
//   { compiler, target, root, modules: [Module], refusals: [Refusal] }
//   Module    = { name, file, format, specifiers: [Specifier], ast: Node }
//               name: the file's path from root, or for a file of a package
//               <package>@<version>/<path in the package>, as modules.mjs
//               names modules; file: its path from root;
//               format: "module" (ES module syntax), "commonjs" (a file
//               reached as a module without it) or "script"
//   Specifier = { kind, specifier, at, resolved }
//               kind: "import" | "export" | "import()" | "require";
//               specifier: the string, or null when not a literal;
//               at: the path of the naming node in `ast` (property names and
//               indices); resolved: { name, file, extension, external } or
//               null
//   Node      = { kind, production?, flags?, <scalars>, <children> }
//               a literal's text that is not well formed UTF-16 is { codeUnits: [u16] } (LITERAL_TEXT)
//   Refusal   = { module, kind, at, line, column, reason }
//               line and column (1-based) are in the module's emitted text
//
// Usage: node frontend/intake.mjs [--script] <file|package dir>...   (prints the intake as JSON)
// printModule(module) gives a module's AST back as JavaScript (ts.createPrinter).

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const K = ts.SyntaxKind;

// TypeScript 5.9 (js/package.json) has no ScriptTarget.ES2025: its newest
// named target is ES2024, and ESNext is the target that erases types and
// downlevels nothing. The newest target the installed compiler names is used.
export const TARGET = ts.ScriptTarget.ES2025 ?? ts.ScriptTarget.ESNext;
/** The name of TARGET in ts.ScriptTarget (its first name: Latest is ESNext's alias). */
export const TARGET_NAME = Object.keys(ts.ScriptTarget).find((name) => ts.ScriptTarget[name] === TARGET);

export const COMPILER_OPTIONS = {
  target: TARGET,
  module: ts.ModuleKind.Preserve,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowJs: true,
  checkJs: false,
  // as the node reference erases types (harness/node-run.mjs): legacy
  // decorators, fields with [[Define]] semantics
  experimentalDecorators: true,
  useDefineForClassFields: true,
  removeComments: true,
  noEmitOnError: false,
  declaration: false,
  sourceMap: false,
  skipLibCheck: true,
  types: [],
  // the emit erases and keeps syntax; it needs no declarations of the
  // built-ins (import elision asks only what a file's own imports bind)
  noLib: true,
};

// A specifier resolves to the code a run loads, never to a declaration file
// (as TypeScript resolves a JavaScript file's requires).
const RESOLUTION = { ...COMPILER_OPTIONS, noDtsResolution: true };

// The extensions of the files the intake compiles: TypeScript's and JavaScript's own.
const SOURCE_EXTENSIONS = [ts.Extension.Ts, ts.Extension.Mts, ts.Extension.Cts, ts.Extension.Tsx,
  ts.Extension.Js, ts.Extension.Mjs, ts.Extension.Cjs, ts.Extension.Jsx];
// The emitted files are kept in memory (writeFile below); the output folder
// only keeps TypeScript from refusing to overwrite a JavaScript input.
const OUT_DIR = "intake-emit";
// A package's own sources exclude its dependencies, which join by resolution.
const DEPENDENCIES = ["**/node_modules/**"];

// ------------------------------------------------------------- kind names --

/**
 * The name of each ts.SyntaxKind: the first name the enum declares for it. ts.SyntaxKind[kind] gives the last, which
 * for some kinds is a range marker (FirstStatement for VariableStatement, FirstAssignment for EqualsToken).
 */
const KIND_NAMES = new Map();
for (const [name, kind] of Object.entries(K)) if (typeof kind === "number" && !KIND_NAMES.has(kind)) KIND_NAMES.set(kind, name);
export const kindName = (kind) => KIND_NAMES.get(kind);

// The NodeFlags that are syntax (the declaration's keyword, membership of an
// optional chain), carried by name; the others are parse context or caches.
const DECLARATION_FLAGS = ["Let", "Const", "Using", "AwaitUsing"];
const CHAIN_FLAG = "OptionalChain";
const declarationKeyword = (list) => DECLARATION_FLAGS.find((name) => (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags[name]) ?? null;
const flagNames = (node) => [declarationKeyword(node), node.flags & ts.NodeFlags[CHAIN_FLAG] ? CHAIN_FLAG : null].filter((name) => name !== null);

// The non-node fields that carry meaning, each with its encoding: a
// SyntaxKind is written as its name. Identifier text is unescaped (ts.idText).
const KIND_FIELD = { write: kindName, read: (name) => K[name] };
const PLAIN = { write: (v) => v, read: (v) => v };
// A literal's text is a String value, any sequence of UTF-16 code units (§6.1.4), but JSON text is Unicode, where a
// lone surrogate has no meaning (RFC 8259 §8.2). A text that is not well formed is written as its code units:
// { codeUnits: [u16] }.
const LITERAL_TEXT = {
  write: (v) => (v.isWellFormed() ? v : { codeUnits: Array.from({ length: v.length }, (_, i) => v.charCodeAt(i)) }),
  read: (v) => (typeof v === "string" ? v : String.fromCharCode(...v.codeUnits)),
};
const ANY_KIND = () => true;
const isLiteralText = (kind) => ts.isLiteralKind(kind) || ts.isTemplateLiteralKind(kind);
const SCALARS = {
  text: { ...LITERAL_TEXT, of: isLiteralText }, // literals and template parts (cooked; a SourceFile's text is not carried)
  rawText: { ...LITERAL_TEXT, of: isLiteralText }, // template parts as written
  operator: { ...KIND_FIELD, of: ANY_KIND }, // prefix and postfix unary expressions
  token: { ...KIND_FIELD, of: ANY_KIND }, // a heritage clause's keyword, an import attributes' keyword
  keywordToken: { ...KIND_FIELD, of: ANY_KIND }, // new.target, import.meta
  isExportEquals: { ...PLAIN, of: ANY_KIND },
  isTypeOnly: { ...PLAIN, of: ANY_KIND },
  phaseModifier: { ...KIND_FIELD, of: ANY_KIND },
};

// ------------------------------------------------- ECMA-262 productions --

const hasModifier = (node, kind) => !!node.modifiers?.some((m) => m.kind === kind);
/** One of four names by a function's `async` modifier and `*`. */
const byAsyncGenerator = (plain, generator, async, asyncGenerator) => (node) => {
  const isAsync = hasModifier(node, K.AsyncKeyword);
  if (node.asteriskToken) return isAsync ? asyncGenerator : generator;
  return isAsync ? async : plain;
};
const isLexical = (list) => declarationKeyword(list) === "Let" || declarationKeyword(list) === "Const";
const isForInOf = (node) => node && (node.kind === K.ForInStatement || node.kind === K.ForOfStatement);
const inChain = (node) => !!(node.flags & ts.NodeFlags.OptionalChain);
const isSuper = (node) => node.expression.kind === K.SuperKeyword;
const memberOrSuper = (node) => (isSuper(node) ? "SuperProperty" : inChain(node) ? null : "MemberExpression");

// ECMA-262's nonterminals for binary operators, by operator token. The
// assignment operators are TypeScript's own range of them.
const BINARY = new Map([
  [K.CommaToken, "Expression"],
  [K.BarBarToken, "LogicalORExpression"],
  [K.AmpersandAmpersandToken, "LogicalANDExpression"],
  [K.QuestionQuestionToken, "CoalesceExpression"],
  [K.BarToken, "BitwiseORExpression"],
  [K.CaretToken, "BitwiseXORExpression"],
  [K.AmpersandToken, "BitwiseANDExpression"],
  ...[K.EqualsEqualsToken, K.ExclamationEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].map((k) => [k, "EqualityExpression"]),
  ...[K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken, K.InstanceOfKeyword, K.InKeyword].map((k) => [k, "RelationalExpression"]),
  ...[K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken].map((k) => [k, "ShiftExpression"]),
  ...[K.PlusToken, K.MinusToken].map((k) => [k, "AdditiveExpression"]),
  ...[K.AsteriskToken, K.SlashToken, K.PercentToken].map((k) => [k, "MultiplicativeExpression"]),
  [K.AsteriskAsteriskToken, "ExponentiationExpression"],
]);
for (let k = K.FirstAssignment; k <= K.LastAssignment; k++) BINARY.set(k, "AssignmentExpression");
const UPDATE_OPERATORS = [K.PlusPlusToken, K.MinusMinusToken];
// the productions a tagged template's tag makes it a CallExpression after
const CALLS = ["CallExpression", "SuperCall", "ImportCall"];

/**
 * The ECMA-262 nonterminal of each node kind that instantiates one: a name, or a function of the node (and its parents)
 * where the kind covers several (a function's async and generator forms, `var` and lexical declarations). A function
 * gives null where the node's production is not the kind's identity: TypeScript nests an optional chain's members
 * differently from ECMA-262's OptionalExpression and OptionalChain.
 */
export const PRODUCTIONS = new Map([
  // scripts and modules
  [K.SourceFile, (node) => (ts.isExternalModule(node) ? "Module" : "Script")],
  // statements
  [K.Block, "Block"],
  [K.EmptyStatement, "EmptyStatement"],
  [K.ExpressionStatement, "ExpressionStatement"],
  [K.IfStatement, "IfStatement"],
  [K.DoStatement, "DoWhileStatement"],
  [K.WhileStatement, "WhileStatement"],
  [K.ForStatement, "ForStatement"],
  [K.ForInStatement, "ForInOfStatement"],
  [K.ForOfStatement, "ForInOfStatement"],
  [K.ContinueStatement, "ContinueStatement"],
  [K.BreakStatement, "BreakStatement"],
  [K.ReturnStatement, "ReturnStatement"],
  [K.WithStatement, "WithStatement"],
  [K.SwitchStatement, "SwitchStatement"],
  [K.CaseBlock, "CaseBlock"],
  [K.CaseClause, "CaseClause"],
  [K.DefaultClause, "DefaultClause"],
  [K.LabeledStatement, "LabelledStatement"],
  [K.ThrowStatement, "ThrowStatement"],
  [K.TryStatement, "TryStatement"],
  [K.CatchClause, "Catch"],
  [K.DebuggerStatement, "DebuggerStatement"],
  // declarations
  [K.VariableStatement, (node) => (isLexical(node.declarationList) ? "LexicalDeclaration" : "VariableStatement")],
  [K.VariableDeclarationList, (node) => {
    if (isForInOf(node.parent)) return isLexical(node) ? "ForDeclaration" : null;
    if (node.parent.kind === K.ForStatement) return isLexical(node) ? "LexicalDeclaration" : "VariableDeclarationList";
    return isLexical(node) ? "BindingList" : "VariableDeclarationList";
  }],
  [K.VariableDeclaration, (node) => (isForInOf(node.parent.parent) ? "ForBinding" : isLexical(node.parent) ? "LexicalBinding" : "VariableDeclaration")],
  [K.FunctionDeclaration, byAsyncGenerator("FunctionDeclaration", "GeneratorDeclaration", "AsyncFunctionDeclaration", "AsyncGeneratorDeclaration")],
  [K.FunctionExpression, byAsyncGenerator("FunctionExpression", "GeneratorExpression", "AsyncFunctionExpression", "AsyncGeneratorExpression")],
  [K.ArrowFunction, (node) => (hasModifier(node, K.AsyncKeyword) ? "AsyncArrowFunction" : "ArrowFunction")],
  [K.Parameter, (node) => (node.dotDotDotToken ? "FunctionRestParameter" : "FormalParameter")],
  [K.ObjectBindingPattern, "ObjectBindingPattern"],
  [K.ArrayBindingPattern, "ArrayBindingPattern"],
  [K.BindingElement, (node) => {
    if (node.parent.kind === K.ObjectBindingPattern) return node.dotDotDotToken ? "BindingRestProperty" : "BindingProperty";
    return node.dotDotDotToken ? "BindingRestElement" : "BindingElement";
  }],
  // classes
  [K.ClassDeclaration, "ClassDeclaration"],
  [K.ClassExpression, "ClassExpression"],
  [K.HeritageClause, "ClassHeritage"],
  [K.PropertyDeclaration, "FieldDefinition"],
  [K.MethodDeclaration, byAsyncGenerator("MethodDefinition", "GeneratorMethod", "AsyncMethod", "AsyncGeneratorMethod")],
  [K.Constructor, "MethodDefinition"],
  [K.GetAccessor, "MethodDefinition"],
  [K.SetAccessor, "MethodDefinition"],
  [K.ClassStaticBlockDeclaration, "ClassStaticBlock"],
  [K.SemicolonClassElement, "ClassElement"],
  [K.PrivateIdentifier, "PrivateIdentifier"],
  // expressions
  [K.ThisKeyword, "PrimaryExpression"],
  [K.NullKeyword, "NullLiteral"],
  [K.TrueKeyword, "BooleanLiteral"],
  [K.FalseKeyword, "BooleanLiteral"],
  [K.NumericLiteral, "NumericLiteral"],
  [K.BigIntLiteral, "NumericLiteral"],
  [K.StringLiteral, "StringLiteral"],
  [K.RegularExpressionLiteral, "RegularExpressionLiteral"],
  [K.NoSubstitutionTemplateLiteral, "NoSubstitutionTemplate"],
  [K.TemplateExpression, "SubstitutionTemplate"],
  [K.TemplateHead, "TemplateHead"],
  [K.TemplateMiddle, "TemplateMiddle"],
  [K.TemplateTail, "TemplateTail"],
  [K.ArrayLiteralExpression, "ArrayLiteral"],
  [K.OmittedExpression, "Elision"],
  [K.SpreadElement, (node) => (node.parent.kind === K.ArrayLiteralExpression ? "SpreadElement" : null)],
  [K.ObjectLiteralExpression, "ObjectLiteral"],
  [K.PropertyAssignment, "PropertyDefinition"],
  [K.ShorthandPropertyAssignment, (node) => (node.objectAssignmentInitializer ? "CoverInitializedName" : "PropertyDefinition")],
  [K.SpreadAssignment, "PropertyDefinition"],
  [K.ComputedPropertyName, "ComputedPropertyName"],
  [K.ParenthesizedExpression, "ParenthesizedExpression"],
  [K.PropertyAccessExpression, memberOrSuper],
  [K.ElementAccessExpression, memberOrSuper],
  [K.CallExpression, (node) => {
    if (node.expression.kind === K.ImportKeyword) return "ImportCall";
    if (isSuper(node)) return "SuperCall";
    return inChain(node) ? null : "CallExpression";
  }],
  [K.NewExpression, (node) => (node.arguments ? "MemberExpression" : "NewExpression")],
  [K.TaggedTemplateExpression, (node) => (CALLS.includes(productionOf(node.tag)) ? "CallExpression" : "MemberExpression")],
  [K.MetaProperty, (node) => (node.keywordToken === K.NewKeyword ? "NewTarget" : "ImportMeta")],
  [K.DeleteExpression, "UnaryExpression"],
  [K.VoidExpression, "UnaryExpression"],
  [K.TypeOfExpression, "UnaryExpression"],
  [K.PrefixUnaryExpression, (node) => (UPDATE_OPERATORS.includes(node.operator) ? "UpdateExpression" : "UnaryExpression")],
  [K.PostfixUnaryExpression, "UpdateExpression"],
  [K.AwaitExpression, "AwaitExpression"],
  [K.YieldExpression, "YieldExpression"],
  [K.BinaryExpression, (node) => BINARY.get(node.operatorToken.kind) ?? null],
  [K.ConditionalExpression, "ConditionalExpression"],
  // modules
  [K.ImportDeclaration, "ImportDeclaration"],
  [K.ImportClause, "ImportClause"],
  [K.NamespaceImport, "NameSpaceImport"],
  [K.NamedImports, "NamedImports"],
  [K.ImportSpecifier, "ImportSpecifier"],
  [K.ImportAttributes, "WithClause"],
  [K.ExportDeclaration, "ExportDeclaration"],
  [K.NamedExports, "NamedExports"],
  [K.ExportSpecifier, "ExportSpecifier"],
  [K.NamespaceExport, "ExportFromClause"],
  [K.ExportAssignment, "ExportDeclaration"],
]);

// Kinds that are carried with no production of their own: names (whose
// production is their context's), keywords and punctuators that are parts of
// a production, and TypeScript's groupings inside one.
const PARTS = new Set([
  K.Identifier, K.SuperKeyword, K.ImportKeyword, K.EndOfFileToken, K.TemplateSpan, K.ExpressionWithTypeArguments, K.ImportAttribute,
  K.AsyncKeyword, K.StaticKeyword, K.ExportKeyword, K.DefaultKeyword, K.AwaitKeyword,
  K.AsteriskToken, K.QuestionDotToken, K.DotDotDotToken, K.EqualsGreaterThanToken, K.QuestionToken, K.ColonToken, K.EqualsToken,
  ...BINARY.keys(),
]);

// Constructs TypeScript keeps at TARGET that ECMA-262 2025 does not have,
// each with why the intake refuses it.
const BEYOND_ES2025 = new Map([
  [K.Decorator, "a decorator (TC39 proposal, not ECMA-262 2025; legacy decorators are emitted as calls)"],
  [K.AccessorKeyword, "an auto-accessor field (`accessor`, the decorators proposal, not ECMA-262 2025)"],
]);

/** The production of `node` (of a tree with parent pointers), or null. */
export function productionOf(node) {
  const entry = PRODUCTIONS.get(node.kind);
  return typeof entry === "function" ? entry(node) : entry ?? null;
}

/** Why the intake cannot carry `node`, or null. */
function refusalOf(node) {
  if (BEYOND_ES2025.has(node.kind)) return BEYOND_ES2025.get(node.kind);
  if (node.kind === K.VariableDeclarationList && !isLexical(node) && declarationKeyword(node) !== null)
    return "a `using` declaration (explicit resource management, not ECMA-262 2025)";
  if (node.kind === K.ExportAssignment && node.isExportEquals) return "`export =` (TypeScript's CommonJS export, not ECMA-262)";
  if (node.kind === K.ImportClause && node.phaseModifier === K.DeferKeyword) return "`import defer` (TC39 proposal, not ECMA-262 2025)";
  if (PRODUCTIONS.has(node.kind) || PARTS.has(node.kind)) return null;
  return "not an ECMA-262 2025 construct the intake carries";
}

// ------------------------------------------------------------- the tree --

/** The children of `node` by property name, in ts.forEachChild's order: [name, Node | NodeArray]. */
function childrenOf(node) {
  const values = [];
  ts.forEachChild(node, (child) => void values.push(child), (array) => void values.push(array));
  const names = new Map(Object.keys(node).filter((key) => node[key] !== null && typeof node[key] === "object").map((key) => [node[key], key]));
  return values.map((value) => {
    if (!names.has(value)) throw new Error(`a child of ${kindName(node.kind)} is under no property of it`);
    return [names.get(value), value];
  });
}

/**
 * `node` (at `at` in its tree) as a plain JSON node. `seen(node, at)` is called on every
 * node, before its children.
 */
function toJson(node, at, seen) {
  seen(node, at);
  const json = { kind: kindName(node.kind) };
  const production = productionOf(node);
  if (production !== null) json.production = production;
  const flags = flagNames(node);
  if (flags.length) json.flags = flags;
  if (node.kind === K.Identifier || node.kind === K.PrivateIdentifier) json.text = ts.idText(node);
  else for (const [field, { write, of }] of Object.entries(SCALARS)) if (of(node.kind) && node[field] !== undefined && node[field] !== false) json[field] = write(node[field]);
  for (const [name, value] of childrenOf(node)) {
    json[name] = Array.isArray(value)
      ? value.map((child, i) => toJson(child, [...at, name, i], seen))
      : toJson(value, [...at, name], seen);
  }
  return json;
}

/** A TypeScript node from the JSON node `json` (toJson's inverse, for printing). */
function fromJson(json) {
  const kind = K[json.kind];
  const base = ts.factory.baseFactory;
  const node = kind === K.Identifier ? base.createBaseIdentifierNode(kind)
    : kind === K.PrivateIdentifier ? base.createBasePrivateIdentifierNode(kind)
    : kind === K.SourceFile ? base.createBaseSourceFileNode(kind)
    : ts.isToken({ kind }) ? base.createBaseTokenNode(kind)
    : base.createBaseNode(kind);
  node.flags = ts.NodeFlags.Synthesized | (json.flags ?? []).reduce((all, name) => all | ts.NodeFlags[name], ts.NodeFlags.None);
  for (const [key, value] of Object.entries(json)) {
    if (key === "kind" || key === "production" || key === "flags") continue;
    if (key === "text" && (kind === K.Identifier || kind === K.PrivateIdentifier)) node.escapedText = ts.escapeLeadingUnderscores(value);
    else if (key in SCALARS) node[key] = SCALARS[key].read(value);
    else node[key] = Array.isArray(value) ? ts.factory.createNodeArray(value.map(fromJson)) : fromJson(value);
  }
  return node;
}

/** The JavaScript text of `module`'s AST, as ts.createPrinter prints it. */
export function printModule(module) {
  const parsed = fromJson(module.ast);
  const file = ts.factory.updateSourceFile(ts.createSourceFile(module.file, "", TARGET, false, ts.ScriptKind.JS), parsed.statements);
  ts.setParentRecursive(file, true);
  return ts.createPrinter({ removeComments: true }).printFile(file);
}

// ------------------------------------------------------- the module graph --

const posix = (p) => p.split(path.sep).join("/");

/** The name of the module in `file` (resolved: packageId as TypeScript found it), as modules.mjs names modules. */
function moduleName(file, packageId, root) {
  if (packageId) return `${packageId.name}@${packageId.version}/${packageId.subModuleName}`;
  return posix(path.relative(root, file));
}

/** The specifier and kind of a module `node` names, or null: { kind, literal: StringLiteral | null }. */
function namedModule(node) {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
    return { kind: ts.isImportDeclaration(node) ? "import" : "export", literal: node.moduleSpecifier };
  if (!ts.isCallExpression(node)) return null;
  const literalOf = (arg) => (arg && ts.isStringLiteralLike(arg) ? arg : null);
  if (node.expression.kind === K.ImportKeyword) return { kind: "import()", literal: literalOf(node.arguments[0]) };
  if (ts.isRequireCall(node, false)) return { kind: "require", literal: literalOf(node.arguments[0]) };
  return null;
}

// the resolution mode of each kind of naming: require resolves under the
// "require" condition, the others under "import"
const MODE = { import: ts.ModuleKind.ESNext, export: ts.ModuleKind.ESNext, "import()": ts.ModuleKind.ESNext, require: ts.ModuleKind.CommonJS };

/**
 * JavaScript text, parsed, as { format, ast, named, refusals }: the AST as JSON nodes, the modules it names (each
 * { kind, literal, at, position }) and its refusals (without their module). `goal` is its format if it has no ES
 * module syntax.
 */
export function readJs(text, fileName, goal = "commonjs") {
  const sourceFile = ts.createSourceFile(fileName, text, TARGET, /* setParentNodes */ true, ts.ScriptKind.JS);
  const refusals = [];
  const named = [];
  const positionOf = (node) => {
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    return { line: line + 1, column: character + 1 };
  };
  const seen = (node, at) => {
    const reason = refusalOf(node);
    if (reason !== null) refusals.push({ kind: kindName(node.kind), at, ...positionOf(node), reason });
    const naming = namedModule(node);
    if (naming) named.push({ ...naming, at, position: positionOf(node) });
  };
  // parse errors first: a construct the parser could not read is not in the tree
  for (const d of sourceFile.parseDiagnostics) {
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(d.start);
    refusals.push({ kind: kindName(K.SourceFile), at: [], line: line + 1, column: character + 1, reason: ts.flattenDiagnosticMessageText(d.messageText, " ") });
  }
  const ast = toJson(sourceFile, [], seen);
  const format = ts.isExternalModule(sourceFile) ? "module" : goal;
  return { format, ast, named, refusals };
}

/** The TypeScript compiler's emit of `files` (absolute), at TARGET: Map(file -> text), and its syntax diagnostics. */
function emitAll(files, root) {
  const program = ts.createProgram({ rootNames: files, options: { ...COMPILER_OPTIONS, outDir: path.join(root, OUT_DIR) } });
  const emitted = new Map();
  program.emit(undefined, (fileName, text, bom, onError, sourceFiles) => {
    for (const sf of sourceFiles ?? []) emitted.set(path.resolve(sf.fileName), text);
  });
  const diagnostics = new Map(files.map((f) => [f, program.getSyntacticDiagnostics(program.getSourceFile(f))]));
  return { emitted, diagnostics };
}

/**
 * The intake of `files` (paths) and the modules they reach, named from `root`. `goal` is the format of a given file
 * without ES module syntax: "commonjs" (a module) or "script"; a file reached by a specifier is a module.
 */
export function intakeFiles(files, { root = commonFolder(files), goal = "commonjs" } = {}) {
  root = path.resolve(root);
  const resolution = ts.createModuleResolutionCache(root, (f) => f, RESOLUTION);
  const names = new Map(); // file -> name
  for (const f of files) names.set(path.resolve(f), moduleName(path.resolve(f), null, root));
  // the files given; a file reached from them is a module
  const entries = new Set(names.keys());
  const modules = new Map(); // file -> Module
  const refusals = [];
  let pending = [...names.keys()];
  while (pending.length) {
    // one program per round: the files the previous round's specifiers reached
    const { emitted, diagnostics } = emitAll(pending, root);
    const reached = [];
    for (const file of pending) {
      const name = names.get(file);
      const fileFromRoot = posix(path.relative(root, file));
      for (const d of diagnostics.get(file)) {
        const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
        refusals.push({ module: name, kind: kindName(K.SourceFile), at: [], line: line + 1, column: character + 1, reason: ts.flattenDiagnosticMessageText(d.messageText, " ") });
      }
      if (!emitted.has(file)) {
        refusals.push({ module: name, kind: kindName(K.SourceFile), at: [], line: 1, column: 1, reason: "the TypeScript compiler emitted nothing for this file" });
        continue;
      }
      const { format, ast, named, refusals: own } = readJs(emitted.get(file), fileFromRoot, entries.has(file) ? goal : "commonjs");
      refusals.push(...own.map((r) => ({ module: name, ...r })));
      const specifiers = named.map(({ kind, literal, at, position }) => {
        if (literal === null) return { kind, specifier: null, at, resolved: null };
        const { resolvedModule } = ts.resolveModuleName(literal.text, file, RESOLUTION, ts.sys, resolution, undefined, MODE[kind]);
        if (!resolvedModule) return { kind, specifier: literal.text, at, resolved: null };
        const target = path.resolve(resolvedModule.resolvedFileName);
        const compiled = SOURCE_EXTENSIONS.includes(resolvedModule.extension);
        if (compiled && !names.has(target)) {
          names.set(target, moduleName(target, resolvedModule.packageId, root));
          reached.push(target);
        }
        if (!compiled) refusals.push({ module: name, kind: kindName(literal.kind), at, ...position, reason: `a module of extension ${resolvedModule.extension}, which the intake does not compile` });
        return { kind, specifier: literal.text, at, resolved: {
          name: compiled ? names.get(target) : null, file: posix(path.relative(root, target)),
          extension: resolvedModule.extension, external: !!resolvedModule.isExternalLibraryImport,
        } };
      });
      modules.set(file, { name, file: fileFromRoot, format, specifiers, ast });
    }
    pending = reached;
  }
  return { compiler: ts.version, target: TARGET_NAME, root, modules: [...modules.values()], refusals };
}

/** The intake of the package in `dir`: its own sources (not its node_modules, not declaration files) and what they reach. */
export function intakePackage(dir, options = {}) {
  const sources = ts.sys.readDirectory(path.resolve(dir), SOURCE_EXTENSIONS, DEPENDENCIES)
    .filter((f) => !ts.isDeclarationFileName(f)).sort();
  return intakeFiles(sources, { root: dir, ...options });
}

/** The deepest folder holding every one of `files`. */
function commonFolder(files) {
  const folders = files.map((f) => path.dirname(path.resolve(f)).split(path.sep));
  const [first, ...rest] = folders;
  let depth = first.length;
  for (const f of rest) {
    let i = 0;
    while (i < depth && i < f.length && f[i] === first[i]) i++;
    depth = i;
  }
  return first.slice(0, depth).join(path.sep) || path.sep;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const goal = args.includes("--script") ? "script" : "commonjs";
  const paths = args.filter((a) => a !== "--script");
  const result = paths.length === 1 && fs.statSync(paths[0]).isDirectory() ? intakePackage(paths[0], { goal }) : intakeFiles(paths, { goal });
  process.stdout.write(JSON.stringify(result) + "\n");
}
