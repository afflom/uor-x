// The JS register: every construct of ECMA-262 16th edition (ES2025) that a JS lowering must handle,
// generated from the specification's own structure (docs/completeness.md C2).
//
//   npm run register              (from js/; fetches the pinned spec.html)
//   node register/gen.mjs FILE    (reads a local copy; its SHA-256 must still match the pin)
//
// Structure comes from real parsers only: parse5 for the HTML (with source locations, as ecmarkup reads
// it), grammarkdown for the text of <emu-grammar> (ecmarkup's own grammar parser), ecmarkup's own
// header parser for the structured headers of typed clauses, and the TypeScript scanner for the
// property-path headers of built-in clauses (which ecmarkup leaves unparsed).
//
// Rows:
//   production alternatives  every alternative of every <emu-grammar type="definition"> production;
//                            the kind names the grammar by its colon token (§5.1): ":" syntactic,
//                            "::" lexical (also the RegExp grammar, §22.2.1), ":::" numeric string
//   operations               every clause with a type attribute (kind = that type: abstract operation,
//                            sdo, internal method, ...) and every clause with an aoid attribute
//   built-ins                every clause whose header is a property path (Array.prototype.map ( ... ),
//                            get RegExp.prototype.flags, Math.PI, Math [ %Symbol.toStringTag% ])
//                            inside the built-in chapters (§19 to §28) and Annex B.2 (escape,
//                            String.prototype.substr, ...), and elsewhere every such header rooted at an
//                            intrinsic (%ThrowTypeError%, %ForInIteratorPrototype%.next). A one-name value
//                            header (length, Math, Infinity) is a property only on a leaf clause that
//                            defines no terms, which tells it from one-word prose titles (Notation, Patterns);
//                            a prose-titled clause there with steps of its own is an anonymous built-in
//                            function (Promise Resolve Functions)
//   annex changes            every other leaf clause, or clause with steps, of a normative annex (Annex B:
//                            its RegExp semantics, FunctionDeclarationInstantiation changes, [[IsHTMLDDA]])
// Clauses left out: prose, notation, the memory model's relations (§29), and two concrete methods the
// spec says are never used (Object Environment Record CreateImmutableBinding, Module Environment Record
// DeleteBinding), whose headers are untyped.
// Every row starts "open"; a lowering marks it "lowered: <function>" (register/check.mjs holds it to that).
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parse } from "parse5";
import { CoreAsyncHost, Grammar, SyntaxKind as G } from "grammarkdown";
import ts from "typescript";

const require = createRequire(import.meta.url);
const { parseH1, printSimpleParamList } = require("ecmarkup/lib/header-parser.js");

export const SOURCE = {
  edition: "ECMA-262 16th edition (ECMAScript 2025)",
  repository: "tc39/ecma262",
  tag: "es2025",
  url: "https://raw.githubusercontent.com/tc39/ecma262/es2025/spec.html",
  sha256: "525626fffc5737ad2eab8898f36e2a29189ada2d31316cc5beffeea1b4122321",
};
export const COMMAND = "npm run register";
export const STATUS_OPEN = "open";

export const REGISTER_JSON = fileURLToPath(new URL("ecma262.json", import.meta.url));
export const REGISTER_MD = fileURLToPath(new URL("../REGISTER.md", import.meta.url));

// The clauses that define the standard built-in objects, by clause id: the chapters §19 The Global
// Object to §28 Reflection (§18 states their common rules; §29 is the memory model), and Annex B.2,
// the web-compatibility built-ins every host that runs npm packages has.
const BUILT_IN_SCOPES = new Set([
  "sec-global-object", "sec-fundamental-objects", "sec-numbers-and-dates", "sec-text-processing",
  "sec-indexed-collections", "sec-keyed-collections", "sec-structured-data", "sec-managing-memory",
  "sec-control-abstraction-objects", "sec-reflection", "sec-additional-built-in-properties",
]);
// The annex that collects the grammar (Annex A): every name it lists must have a definition.
const GRAMMAR_SUMMARY = "sec-grammar-summary";

const PRODUCTION_KIND = new Map([
  [G.ColonToken, "syntactic production"],
  [G.ColonColonToken, "lexical production"],
  [G.ColonColonColonToken, "numeric string production"],
]);
const KIND_BUILT_IN_FUNCTION = "built-in function";
const KIND_BUILT_IN_ACCESSOR = "built-in accessor";
const KIND_BUILT_IN_PROPERTY = "built-in property";
const KIND_ANONYMOUS_FUNCTION = "anonymous built-in function";
const KIND_NORMATIVE_ANNEX = "normative annex change";
const KIND_AOID = "abstract operation";

// ---- the DOM ----

const CLAUSE_TAGS = new Set(["emu-clause", "emu-annex"]);
const children = (node) => node.childNodes ?? node.content?.childNodes ?? [];
const attr = (node, name) => node.attrs?.find((a) => a.name === name)?.value;
const hasAttr = (node, name) => node.attrs?.some((a) => a.name === name) ?? false;
const textContent = (node) => (node.nodeName === "#text" ? node.value : children(node).map(textContent).join(""));
// the source text between a node's tags, as ecmarkup reads headers and grammars
const innerSource = (source, node) =>
  source.slice(node.sourceCodeLocation.startTag.endOffset, node.sourceCodeLocation.endTag.startOffset);

function* elements(node, tag) {
  for (const child of children(node)) {
    if (child.nodeName === tag) yield child;
    yield* elements(child, tag);
  }
}

// Clause numbers as ecmarkup's clauseNums gives them: numbered clauses, then lettered annexes.
function collectClauses(document, source) {
  const clauses = [];
  const byNode = new Map();
  let annexLetter = null;
  const walk = (node, parent, number) => {
    let ordinal = 0;
    for (const child of children(node)) {
      if (!CLAUSE_TAGS.has(child.nodeName)) {
        walk(child, parent, number);
        continue;
      }
      let section;
      if (number.length === 0 && child.nodeName === "emu-annex") {
        annexLetter = annexLetter === null ? "A" : String.fromCharCode(annexLetter.charCodeAt(0) + 1);
        section = [annexLetter];
      } else {
        ordinal += 1;
        section = [...number, String(ordinal)];
      }
      const h1 = children(child).find((c) => c.nodeName === "h1");
      const type = attr(child, "type") ?? null;
      // a typed clause's structured header, parsed by ecmarkup, which names the operation by it
      const header = type !== null && h1 ? parseH1(innerSource(source, h1)) : null;
      if (header?.type === "failure") throw new Error(`§${section.join(".")}: ecmarkup cannot parse the header of a ${type}`);
      const clause = {
        node: child,
        id: attr(child, "id"),
        section: section.join("."),
        // the title as ecmarkup renders it: a structured header as name and parameter list
        title: header ? [header.prefix, header.name, printSimpleParamList(header.params, header.optionalParams)].filter(Boolean).join(" ")
          : h1 ? textContent(h1).trim() : null,
        type,
        header,
        aoid: attr(child, "aoid") ?? null,
        parent,
        leaf: !children(child).some((c) => CLAUSE_TAGS.has(c.nodeName)),
        definesTerms: !elements(child, "dfn").next().done,
        steps: children(child).some((c) => c.nodeName === "emu-alg"),
      };
      clause.builtInScope = BUILT_IN_SCOPES.has(clause.id) || (parent !== null && parent.builtInScope);
      // a normative annex (ecmarkup's isNormative): Annex B, the web-compatibility semantics node has
      clause.normativeAnnex = parent === null ? child.nodeName === "emu-annex" && hasAttr(child, "normative") : parent.normativeAnnex;
      clauses.push(clause);
      byNode.set(child, clause);
      walk(child, clause, section);
    }
  };
  walk(document, null, []);
  return { clauses, byNode };
}

function nearestClause(node, parents, byNode) {
  for (let n = parents.get(node); n; n = parents.get(n)) {
    if (byNode.has(n)) return byNode.get(n);
  }
  return null;
}

function parentMap(document) {
  const parents = new Map();
  const walk = (node) => {
    for (const child of children(node)) {
      parents.set(child, node);
      walk(child);
    }
  };
  walk(document);
  return parents;
}

// ---- built-in headers, read with the TypeScript scanner ----
//   Header    := ("get" | "set")? Path Call?
//   Path      := Base ( "." Name | "[" Intrinsic "]" )*
//   Base      := Name | Intrinsic
//   Intrinsic := "%" Name ("." Name)* "%"
//   Call      := "(" ...balanced... ")"
// Anything else (prose titles such as "Properties of the Array Constructor") is not a built-in header.

function tokens(text) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
  const out = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    out.push({ kind, text: scanner.getTokenText() });
  }
  return out;
}

function parseBuiltInHeader(text) {
  const toks = tokens(text);
  let i = 0;
  const peek = () => toks[i]?.kind;
  const isName = () => i < toks.length && ts.tokenIsIdentifierOrKeyword(peek());
  let accessor = null;
  if ((peek() === ts.SyntaxKind.GetKeyword || peek() === ts.SyntaxKind.SetKeyword) && i + 1 < toks.length &&
      toks[i + 1].kind !== ts.SyntaxKind.DotToken && toks[i + 1].kind !== ts.SyntaxKind.OpenParenToken) {
    accessor = toks[i].text;
    i += 1;
  }
  const intrinsic = () => {
    if (peek() !== ts.SyntaxKind.PercentToken) return null;
    const parts = [];
    i += 1;
    while (true) {
      if (!isName()) return null;
      parts.push(toks[i].text);
      i += 1;
      if (peek() === ts.SyntaxKind.DotToken) { i += 1; continue; }
      if (peek() !== ts.SyntaxKind.PercentToken) return null;
      i += 1;
      return `%${parts.join(".")}%`;
    }
  };
  let path;
  let segments = 1;
  const rootedAtIntrinsic = !isName();
  if (isName()) { path = toks[i].text; i += 1; } else { path = intrinsic(); if (path === null) return null; }
  while (true) {
    if (peek() === ts.SyntaxKind.DotToken) {
      i += 1;
      if (!isName()) return null;
      path += `.${toks[i].text}`;
      i += 1;
    } else if (peek() === ts.SyntaxKind.OpenBracketToken) {
      i += 1;
      const key = intrinsic();
      if (key === null || peek() !== ts.SyntaxKind.CloseBracketToken) return null;
      i += 1;
      path += ` [ ${key} ]`;
    } else break;
    segments += 1;
  }
  let call = false;
  if (peek() === ts.SyntaxKind.OpenParenToken) {
    let depth = 0;
    for (; i < toks.length; i += 1) {
      if (toks[i].kind === ts.SyntaxKind.OpenParenToken) depth += 1;
      if (toks[i].kind === ts.SyntaxKind.CloseParenToken) depth -= 1;
      if (depth === 0) break;
    }
    if (depth !== 0) return null;
    i += 1;
    call = true;
  }
  if (i !== toks.length) return null;
  return { accessor, path, segments, call, rootedAtIntrinsic };
}

// ---- rows ----

// The row a clause defines, as { kind, name }, or null.
function classify(clause) {
  if (clause.type !== null) {
    if (clause.header === null) throw new Error(`§${clause.section} ${clause.id}: a ${clause.type} without a header`);
    return { kind: clause.type, name: clause.header.name };
  }
  if (clause.aoid !== null) return { kind: KIND_AOID, name: clause.aoid || clause.id };
  if (clause.title === null) return null;
  const header = parseBuiltInHeader(clause.title);
  if (header === null) {
    // a prose-titled clause in the built-in scope with steps of its own defines an anonymous
    // built-in function (Promise Resolve Functions, `Promise.all` Resolve Element Functions)
    return clause.builtInScope && clause.steps ? { kind: KIND_ANONYMOUS_FUNCTION, name: clause.title } : null;
  }
  if (!clause.builtInScope && !header.rootedAtIntrinsic) return null;
  const oneName = header.segments === 1 && !header.call && header.accessor === null && !header.rootedAtIntrinsic;
  if (oneName && (!clause.leaf || clause.definesTerms)) return null;
  if (header.accessor !== null) return { kind: KIND_BUILT_IN_ACCESSOR, name: `${header.accessor} ${header.path}` };
  return { kind: header.call ? KIND_BUILT_IN_FUNCTION : KIND_BUILT_IN_PROPERTY, name: header.path };
}

function clauseRows(clauses) {
  const rows = [];
  for (const clause of clauses) {
    let row = classify(clause);
    // what a normative annex changes (B.1.2's RegExp semantics, B.3's FunctionDeclarationInstantiation and
    // [[IsHTMLDDA]] changes) is a row of its own when no clause rule above registers it (a clause that also
    // defines grammar, such as B.1.1 HTML-like Comments, keeps its production rows beside this one)
    if (row === null && clause.normativeAnnex && (clause.leaf || clause.steps)) {
      row = { kind: KIND_NORMATIVE_ANNEX, name: clause.title };
    }
    if (row !== null) rows.push({ id: clause.id, kind: row.kind, clause: clause.id, section: clause.section, name: row.name });
  }
  return rows;
}

async function productionRows(document, source, parents, byNode) {
  const rows = [];
  const defined = new Map(); // nonterminal -> clauses defining it
  for (const grammar of elements(document, "emu-grammar")) {
    if (attr(grammar, "type") !== "definition" || hasAttr(grammar, "example")) continue;
    const clause = nearestClause(grammar, parents, byNode);
    const text = innerSource(source, grammar);
    // parsed as ecmarkup parses it (ecmarkup/lib/Grammar.js), and refused on any parse diagnostic
    const host = CoreAsyncHost.forFile(text);
    const grammarFile = new Grammar([host.file], { noChecks: true }, host);
    await grammarFile.parse();
    if (grammarFile.diagnostics.size > 0) {
      const messages = grammarFile.diagnostics.getDiagnosticInfos({ formatMessage: true }).map((d) => d.formattedMessage);
      throw new Error(`§${clause.section} ${clause.id}: grammarkdown reports ${messages.join("; ")}`);
    }
    const [file] = grammarFile.rootFiles;
    for (const production of file.elements) {
      if (production.kind !== G.Production) {
        throw new Error(`§${clause.section} ${clause.id}: grammar element of kind ${G[production.kind]} is not a production`);
      }
      const kind = PRODUCTION_KIND.get(production.colonToken?.kind);
      if (kind === undefined) throw new Error(`§${clause.section} ${clause.id}: production ${production.name.text} has no known separator`);
      const nonterminal = production.name.text;
      const name = production.parameterList ? `${nonterminal}${production.parameterList.getText(file)}` : nonterminal;
      const body = production.body;
      const alternatives =
        body.kind === G.OneOfList ? body.terminals.map((t) => `one of ${t.getText(file)}`)
          : body.kind === G.RightHandSideList ? body.elements.map((rhs) => rhs.getText(file))
            : [body.getText(file)];
      if (!defined.has(nonterminal)) defined.set(nonterminal, []);
      defined.get(nonterminal).push(clause);
      alternatives.forEach((alternative, index) => {
        rows.push({
          id: `${clause.id}:${nonterminal}:${index + 1}`,
          kind,
          clause: clause.id,
          section: clause.section,
          name,
          alternative,
        });
      });
    }
  }
  return { rows, defined };
}

// Annex A lists every production by reference: every name it lists must have a definition. Definitions in
// the body that Annex A leaves out (Function.prototype.toString's NativeFunction) are recorded in the header.
function checkGrammarSummary(clauses, defined) {
  const summary = clauses.find((c) => c.id === GRAMMAR_SUMMARY);
  if (!summary) throw new Error(`no clause ${GRAMMAR_SUMMARY} (Annex A)`);
  const listed = new Set([...elements(summary.node, "emu-prodref")].map((ref) => attr(ref, "name")));
  const undefinedNames = [...listed].filter((name) => !defined.has(name));
  if (undefinedNames.length) throw new Error(`Annex A lists ${undefinedNames.join(", ")}, which no definition defines`);
  const unlisted = [...defined]
    .filter(([name, where]) => !listed.has(name) && where.some((c) => topClause(c).node.nodeName === "emu-clause"))
    .map(([name]) => name);
  return { listed: listed.size, unlisted };
}
const topClause = (clause) => (clause.parent ? topClause(clause.parent) : clause);

async function readSpec(path) {
  const bytes = path
    ? await readFile(path)
    : Buffer.from(await (await fetch(SOURCE.url)).arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== SOURCE.sha256) {
    throw new Error(`spec.html has SHA-256 ${sha256}; the register is pinned to ${SOURCE.sha256} (${SOURCE.url})`);
  }
  return bytes.toString("utf8");
}

export function totals(rows) {
  const count = (key) => {
    const m = new Map();
    for (const row of rows) m.set(row[key], (m.get(row[key]) ?? 0) + 1);
    return Object.fromEntries([...m].sort(([a], [b]) => a.localeCompare(b)));
  };
  return { rows: rows.length, byKind: count("kind"), byStatus: count("status") };
}

export async function generate(path) {
  const source = await readSpec(path);
  const document = parse(source, { sourceCodeLocationInfo: true });
  const { clauses, byNode } = collectClauses(document, source);
  const parents = parentMap(document);
  const ids = new Set();
  for (const clause of clauses) {
    if (!clause.id) throw new Error(`§${clause.section} has no id`);
    if (ids.has(clause.id)) throw new Error(`clause id ${clause.id} is not unique`);
    ids.add(clause.id);
  }
  const productions = await productionRows(document, source, parents, byNode);
  const annexA = checkGrammarSummary(clauses, productions.defined);
  const order = new Map(clauses.map((c, i) => [c.id, i]));
  const rows = [...clauseRows(clauses), ...productions.rows]
    .sort((a, b) => order.get(a.clause) - order.get(b.clause))
    .map((row) => ({ ...row, status: STATUS_OPEN }));
  const rowIds = new Set();
  for (const row of rows) {
    if (rowIds.has(row.id)) throw new Error(`row id ${row.id} is not unique`);
    rowIds.add(row.id);
  }
  const used = new Set(rows.map((r) => r.clause));
  const clauseIndex = clauses
    .filter((c) => used.has(c.id))
    .map((c) => ({ id: c.id, section: c.section, title: c.title }));
  return {
    header: {
      generatedBy: `${COMMAND} (js/register/gen.mjs)`,
      source: SOURCE,
      clauses: clauses.length,
      annexA: { nonterminals: annexA.listed, bodyDefinitionsNotListed: annexA.unlisted },
      totals: totals(rows),
    },
    clauses: clauseIndex,
    rows,
  };
}

// ---- REGISTER.md ----

const cell = (s) => String(s).split("|").join("\\|");

export function markdown(register) {
  const { header, clauses, rows } = register;
  const lines = [
    "# The JS register (ECMA-262, ES2025)",
    "",
    `Generated by \`${COMMAND}\` (\`js/register/gen.mjs\`) from ${header.source.edition}: \`${header.source.url}\``,
    `(tag \`${header.source.tag}\`, SHA-256 \`${header.source.sha256}\`). Do not edit by hand.`,
    "Each row is a construct a JS lowering must handle; `npm run register:check` (`js/register/check.mjs`) fails",
    "on every row without a handler and every handler that names no row.",
    "",
    "TypeScript's own syntax (erasable types, enums, namespaces, decorators, parameter properties) is handled by the TypeScript compiler's emit, not by this register.",
    "",
    `${header.totals.rows} rows from ${header.clauses} clauses; Annex A lists ${header.annexA.nonterminals} nonterminals, all defined; defined in the body but not listed there: ${header.annexA.bodyDefinitionsNotListed.join(", ") || "none"}.`,
    "",
    "| Kind | Rows |",
    "|---|---|",
    ...Object.entries(header.totals.byKind).map(([k, n]) => `| ${k} | ${n} |`),
    "",
    "| Status | Rows |",
    "|---|---|",
    ...Object.entries(header.totals.byStatus).map(([k, n]) => `| ${k} | ${n} |`),
    "",
  ];
  const byClause = new Map(clauses.map((c) => [c.id, []]));
  for (const row of rows) byClause.get(row.clause).push(row);
  for (const clause of clauses) {
    lines.push(`## ${clause.section} ${cell(clause.title)} (\`${clause.id}\`)`, "", "| Id | Kind | Name | Status |", "|---|---|---|---|");
    for (const row of byClause.get(clause.id)) {
      const name = row.alternative === undefined ? row.name : `${row.name} → ${row.alternative}`;
      lines.push(`| \`${cell(row.id)}\` | ${row.kind} | ${cell(name)} | ${row.status} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

async function main() {
  const register = await generate(process.argv[2]);
  await writeFile(REGISTER_JSON, `${JSON.stringify(register, null, 1)}\n`);
  await writeFile(REGISTER_MD, markdown(register));
  const { totals: t } = register.header;
  console.log(`${t.rows} rows: ${Object.entries(t.byKind).map(([k, n]) => `${n} ${k}`).join(", ")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
