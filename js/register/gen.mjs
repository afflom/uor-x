// The JS register: every construct of ECMA-262 16th edition (ES2025) that a JS lowering must handle,
// generated from the specification's own structure (docs/completeness.md C2).
//
//   npm run register         regenerate register/ecma262.json and REGISTER.md
//   npm run register:fresh   test that the committed register equals a fresh run
//
// The sources are pinned by tag and SHA-256 (SOURCE below) and cached by SHA-256 under
// node_modules/.cache, so a run downloads each file at most once.
//
// Structure comes from real parsers only: parse5 for the HTML (with source locations, as ecmarkup reads
// it), grammarkdown for the text of <emu-grammar> (ecmarkup's own grammar parser), and ecmarkup's own
// header parser (parseH1) for every clause heading. Nothing names a clause by its id or number except
// the one anchor below, the spec's own name for its table of intrinsics.
//
// Rows:
//   production alternatives  every alternative of every <emu-grammar type="definition"> production;
//                            the kind names the grammar by its colon token (§5.1): ":" syntactic,
//                            "::" lexical (also the RegExp grammar, §22.2.1), ":::" numeric string;
//                            each row carries its nonterminal (the production's name, without parameters)
// Clauses: each clause that holds a row, with its section, title and ancestors (the ids of the clauses that contain
// it, outermost first), so a lowering can name a whole subtree of the specification by its root clause.
//   operations               every clause with a type attribute (kind = that type: abstract operation,
//                            sdo, internal method, ...) and every clause with an aoid attribute
//   built-ins                in the built-in scope (below), every clause whose heading ecmarkup parses as
//                            an operation with parameters (Array.prototype.map ( callbackfn [ , thisArg ] )),
//                            or without parameters on a leaf clause that defines no terms (Math.PI,
//                            Math.random ( ), length); and every clause there with steps of its own whose
//                            heading ecmarkup rejects (get RegExp.prototype.flags, Array.prototype
//                            [ %Symbol.iterator% ] ( ), Promise Resolve Functions), named by its title.
//                            Anywhere, a clause whose heading names a well-known intrinsic (%ThrowTypeError%)
//   built-in clauses         every other leaf clause in the built-in scope, named by its title: instance
//                            layouts (Properties of X Instances), record and interface shapes, and the
//                            properties whose headings ecmarkup rejects and whose value is another
//                            intrinsic or a string (Array ( . . . ), Math [ %Symbol.toStringTag% ])
//   Unicode properties       every row of the property tables §22.2 imports for \p{...}
//   annex changes            every other leaf clause, or clause with steps, of a normative annex (Annex B:
//                            B.2's escape and String.prototype.substr, B.1.2's RegExp semantics, B.3's
//                            FunctionDeclarationInstantiation and [[IsHTMLDDA]] changes)
//
// The built-in scope is the spec's own: CreateIntrinsics, the step that fills a realm's intrinsics from
// the Well-Known Intrinsic Objects table, says the objects' properties are "defined by the specification
// of each object in clauses <first> through <last>"; the scope is those sibling clauses, plus every
// clause the table itself cites as an intrinsic's definition (For-In Iterator Objects in §14).
// Rows named by the clause title, not by ecmarkup's header parser, carry heading: "title" and are counted
// in the totals (namedByTitle).
// Every row starts "open"; a lowering marks it "lowered: <function>" (register/check.mjs holds it to that).
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parse, parseFragment } from "parse5";
import { CoreAsyncHost, Grammar, SyntaxKind as G } from "grammarkdown";

const require = createRequire(import.meta.url);
const { parseH1, printSimpleParamList } = require("ecmarkup/lib/header-parser.js");

export const SOURCE = {
  edition: "ECMA-262 16th edition (ECMAScript 2025)",
  repository: "tc39/ecma262",
  tag: "es2025",
  base: "https://raw.githubusercontent.com/tc39/ecma262/es2025/",
  spec: "spec.html",
  // every file, the spec and the tables it imports (<emu-import>), by SHA-256
  sha256: {
    "spec.html": "525626fffc5737ad2eab8898f36e2a29189ada2d31316cc5beffeea1b4122321",
    "table-nonbinary-unicode-properties.html": "65557792e43d2f439f8f80674f25e37dff23c14eac0db4e35d231132237c940c",
    "table-binary-unicode-properties.html": "a839144ad1c169dbb94d103f94652214d1d680559dacd429f69e570124ce66fb",
    "table-binary-unicode-properties-of-strings.html": "d438f691783b01b1c0c45111df3cc06c0a127c3bde9da5b0262745b4d45b2a33",
  },
};
// The one anchor: the spec's id for its Well-Known Intrinsic Objects table (§6.1.7.4).
const INTRINSICS_TABLE = "table-well-known-intrinsic-objects";

export const COMMAND = "npm run register";
export const STATUS_OPEN = "open";
export const REGISTER_JSON = fileURLToPath(new URL("ecma262.json", import.meta.url));
export const REGISTER_MD = fileURLToPath(new URL("../REGISTER.md", import.meta.url));
const CACHE = fileURLToPath(new URL("../node_modules/.cache/uor-x-register/", import.meta.url));

const PRODUCTION_KIND = new Map([
  [G.ColonToken, "syntactic production"],
  [G.ColonColonToken, "lexical production"],
  [G.ColonColonColonToken, "numeric string production"],
]);
const KIND_BUILT_IN = "built-in";
const KIND_BUILT_IN_CLAUSE = "built-in clause";
const KIND_UNICODE_PROPERTY = "unicode property";
const KIND_NORMATIVE_ANNEX = "normative annex change";
const KIND_AOID = "abstract operation";

// ---- sources ----

async function pinned(name) {
  const sha256 = SOURCE.sha256[name];
  if (sha256 === undefined) throw new Error(`${name} is not pinned in SOURCE.sha256`);
  const cached = `${CACHE}${sha256}`;
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  try {
    const bytes = await readFile(cached);
    if (digest(bytes) === sha256) return bytes.toString("utf8");
  } catch {
    // not cached yet
  }
  const response = await fetch(new URL(name, SOURCE.base));
  if (!response.ok) throw new Error(`${SOURCE.base}${name}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (digest(bytes) !== sha256) throw new Error(`${SOURCE.base}${name} has SHA-256 ${digest(bytes)}; pinned ${sha256}`);
  await mkdir(CACHE, { recursive: true });
  await writeFile(cached, bytes);
  return bytes.toString("utf8");
}

// ---- the DOM ----

const CLAUSE_TAGS = new Set(["emu-clause", "emu-annex"]);
const children = (node) => node.childNodes ?? node.content?.childNodes ?? [];
const attr = (node, name) => node.attrs?.find((a) => a.name === name)?.value;
const hasAttr = (node, name) => node.attrs?.some((a) => a.name === name) ?? false;
const textContent = (node) => (node.nodeName === "#text" ? node.value : children(node).map(textContent).join(""));
const isTag = (tag) => (node) => node.nodeName === tag;
// the source text between a node's tags, as ecmarkup reads headings and grammars
const innerSource = (source, node) =>
  source.slice(node.sourceCodeLocation.startTag.endOffset, node.sourceCodeLocation.endTag.startOffset);
// an <emu-xref href="#id">'s target id: the fragment of its href, read by the URL parser
// an <emu-xref href="#id"> points at the element with that id: its href is "#" and the id
const hrefOf = (id) => `#${id}`;
const cites = (xref, id) => attr(xref, "href") === hrefOf(id);

function* elements(node, tag) {
  for (const child of children(node)) {
    if (child.nodeName === tag) yield child;
    yield* elements(child, tag);
  }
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
      const h1 = children(child).find(isTag("h1"));
      // every heading as ecmarkup's header parser reads it
      const heading = h1 ? parseH1(innerSource(source, h1)) : null;
      // parsed: ecmarkup reports no error (it can return a parse with errors, such as unknown extra text)
      const parsed = heading !== null && heading.type !== "failure" && heading.errors.length === 0;
      const clause = {
        node: child,
        id: attr(child, "id"),
        section: section.join("."),
        heading: parsed ? heading : null,
        title: h1 ? textContent(h1).trim() : null,
        type: attr(child, "type") ?? null,
        aoid: attr(child, "aoid") ?? null,
        parent,
        leaf: !children(child).some((c) => CLAUSE_TAGS.has(c.nodeName)),
        definesTerms: !elements(child, "dfn").next().done,
        steps: children(child).some(isTag("emu-alg")),
        builtInScope: parent !== null && parent.builtInScope,
        // a normative annex (ecmarkup's isNormative): Annex B, the web-compatibility semantics node has
        normativeAnnex: parent === null ? child.nodeName === "emu-annex" && hasAttr(child, "normative") : parent.normativeAnnex,
      };
      if (clause.type !== null && !parsed) throw new Error(`§${clause.section}: ecmarkup cannot parse the heading of a ${clause.type}`);
      // a structured heading is titled as ecmarkup renders it: name and parameter list
      if (clause.type !== null) {
        clause.title = [heading.prefix, heading.name, printSimpleParamList(heading.params, heading.optionalParams)].filter(Boolean).join(" ");
      }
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

// ---- the built-in scope, from the Well-Known Intrinsic Objects table ----

function builtInScope(document, clauses, byNode, parents) {
  const byHref = new Map(clauses.map((c) => [hrefOf(c.id), c]));
  const target = (xref) => byHref.get(attr(xref, "href"));
  const table = [...elements(document, "emu-table")].find((t) => attr(t, "id") === INTRINSICS_TABLE);
  if (!table) throw new Error(`no <emu-table id="${INTRINSICS_TABLE}">`);
  const rows = [...elements(table, "tr")].map((tr) => children(tr).filter(isTag("td"))).filter((tds) => tds.length > 0);
  // column one: the intrinsics' names; the last column cites each one's defining clause
  const intrinsics = new Set(rows.map(([name]) => textContent(name).trim()));
  const cited = rows.flatMap((tds) => [...elements(tds.at(-1), "emu-xref")].map(target)).filter(Boolean);

  // CreateIntrinsics: the algorithm that cites the table also cites the first and last clause of the built-ins
  const citing = [...elements(document, "emu-alg")].filter((alg) => [...elements(alg, "emu-xref")].some((x) => cites(x, INTRINSICS_TABLE)));
  if (citing.length !== 1) throw new Error(`${citing.length} algorithms cite ${INTRINSICS_TABLE}; expected CreateIntrinsics alone`);
  const ends = [...elements(citing[0], "emu-xref")].map(target).filter(Boolean);
  if (ends.length !== 2 || ends[0].parent !== ends[1].parent) {
    throw new Error(`CreateIntrinsics cites ${ends.map((c) => c.id).join(", ")}; expected the first and last of a run of sibling clauses`);
  }
  const siblings = clauses.filter((c) => c.parent === ends[0].parent);
  const range = siblings.slice(siblings.indexOf(ends[0]), siblings.indexOf(ends[1]) + 1);
  if (range.length === 0) throw new Error(`CreateIntrinsics cites ${ends[0].id} after ${ends[1].id}`);

  const roots = new Set([...range, ...cited]);
  for (const clause of clauses) clause.builtInScope = roots.has(clause) || (clause.parent !== null && clause.parent.builtInScope);
  return { intrinsics, range: [ends[0].id, ends[1].id], cited: cited.filter((c) => !range.includes(topClause(c))).map((c) => c.id) };
}
const topClause = (clause) => (clause.parent ? topClause(clause.parent) : clause);

// ---- rows from clauses ----

// The row a clause defines, as { kind, name, ... }, or null.
function classify(clause, intrinsics) {
  if (clause.type !== null) return { kind: clause.type, name: clause.heading.name };
  if (clause.aoid !== null) return { kind: KIND_AOID, name: clause.aoid || clause.id };
  const { heading } = clause;
  if (heading !== null && intrinsics.has(heading.name)) return { kind: KIND_BUILT_IN, name: heading.name, heading: "parsed" };
  if (!clause.builtInScope) return null;
  if (heading !== null) {
    const params = heading.params.length + heading.optionalParams.length > 0;
    if (params || ((clause.leaf || clause.steps) && !clause.definesTerms)) return { kind: KIND_BUILT_IN, name: heading.name, heading: "parsed" };
    return null;
  }
  if (clause.steps) return { kind: KIND_BUILT_IN, name: clause.title, heading: "title" };
  // every other leaf clause in the scope states semantics the compile carries: an instance layout
  // (Properties of X Instances), a record or interface shape, a property whose value is another
  // intrinsic or a string (Array ( . . . ), Math [ %Symbol.toStringTag% ])
  return clause.leaf ? { kind: KIND_BUILT_IN_CLAUSE, name: clause.title, heading: "title" } : null;
}

function clauseRows(clauses, intrinsics) {
  const rows = [];
  for (const clause of clauses) {
    let row = classify(clause, intrinsics);
    // what a normative annex changes is a row of its own when no rule above registers it (a clause that
    // also defines grammar, such as B.1.1 HTML-like Comments, keeps its production rows beside this one)
    if (row === null && clause.normativeAnnex && (clause.leaf || clause.steps)) row = { kind: KIND_NORMATIVE_ANNEX, name: clause.title, heading: "title" };
    if (row !== null) {
      rows.push({ id: clause.id, kind: row.kind, clause: clause.id, section: clause.section, name: row.name, ...(row.heading && { heading: row.heading }) });
    }
  }
  return rows;
}

// ---- rows from grammars ----

async function productionRows(document, source, parents, byNode) {
  const rows = [];
  const defined = new Map(); // nonterminal -> clauses defining it
  for (const grammar of elements(document, "emu-grammar")) {
    if (attr(grammar, "type") !== "definition" || hasAttr(grammar, "example")) continue;
    const clause = nearestClause(grammar, parents, byNode);
    // parsed as ecmarkup parses it (ecmarkup/lib/Grammar.js), and refused on any parse diagnostic
    const host = CoreAsyncHost.forFile(innerSource(source, grammar));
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
        rows.push({ id: `${clause.id}:${nonterminal}:${index + 1}`, kind, clause: clause.id, section: clause.section, name, nonterminal, alternative });
      });
    }
  }
  return { rows, defined };
}

// Annex A lists every production by reference (<emu-prodref>, which only the grammar summary uses):
// every name it lists must have a definition. Body definitions it leaves out (Function.prototype.toString's
// NativeFunction) are recorded in the header.
function checkGrammarSummary(document, defined, parents, byNode) {
  const refs = [...elements(document, "emu-prodref")];
  const summaries = new Set(refs.map((ref) => topClause(nearestClause(ref, parents, byNode))));
  if (summaries.size !== 1) throw new Error(`<emu-prodref> appears under ${summaries.size} top-level clauses; expected the grammar summary alone`);
  const listed = new Set(refs.map((ref) => attr(ref, "name")));
  const undefinedNames = [...listed].filter((name) => !defined.has(name));
  if (undefinedNames.length) throw new Error(`Annex A lists ${undefinedNames.join(", ")}, which no definition defines`);
  const unlisted = [...defined]
    .filter(([name, where]) => !listed.has(name) && where.some((c) => topClause(c).node.nodeName === "emu-clause"))
    .map(([name]) => name);
  return { summary: [...summaries][0].id, nonterminals: listed.size, bodyDefinitionsNotListed: unlisted };
}

// ---- rows from imported tables ----

// The Unicode property tables (<emu-import>ed into §22.2): a row per name or alias, with its canonical
// name from the second column, whose cells span the aliases below them (rowspan).
async function importRows(document, parents, byNode) {
  const rows = [];
  const imports = [...elements(document, "emu-import")];
  const hrefs = new Set(imports.map((i) => attr(i, "href")));
  const unpinned = Object.keys(SOURCE.sha256).filter((name) => name !== SOURCE.spec && !hrefs.has(name));
  if (unpinned.length) throw new Error(`pinned but not imported: ${unpinned.join(", ")}`);
  for (const imp of imports) {
    const clause = nearestClause(imp, parents, byNode);
    const fragment = parseFragment(await pinned(attr(imp, "href")));
    for (const table of elements(fragment, "emu-table")) {
      const tableId = attr(table, "id");
      let canonical = null;
      let spanLeft = 0;
      for (const tr of elements(table, "tr")) {
        const tds = children(tr).filter(isTag("td"));
        if (tds.length === 0) continue;
        const [nameCell, canonicalCell] = tds;
        if (canonicalCell !== undefined) {
          canonical = textContent(canonicalCell).trim();
          spanLeft = Number(attr(canonicalCell, "rowspan") ?? 1);
        }
        const name = textContent(nameCell).trim();
        rows.push({
          id: `${tableId}:${name}`, kind: KIND_UNICODE_PROPERTY, clause: clause.id, section: clause.section, name,
          ...(spanLeft > 0 && { canonical }),
        });
        spanLeft -= 1;
      }
    }
  }
  return rows;
}

// ---- the register ----

export function totals(rows) {
  const count = (key) => {
    const m = new Map();
    for (const row of rows) m.set(row[key], (m.get(row[key]) ?? 0) + 1);
    return Object.fromEntries([...m].sort(([a], [b]) => a.localeCompare(b)));
  };
  const namedByTitle = rows.filter((row) => row.heading === "title").length;
  return { rows: rows.length, namedByTitle, byKind: count("kind"), byStatus: count("status") };
}

// The ids of the clauses that contain a clause, outermost first.
function ancestors(clause) {
  const ids = [];
  for (let parent = clause.parent; parent !== null; parent = parent.parent) ids.unshift(parent.id);
  return ids;
}

export async function generate() {
  const source = await pinned(SOURCE.spec);
  const document = parse(source, { sourceCodeLocationInfo: true });
  const { clauses, byNode } = collectClauses(document, source);
  const parents = parentMap(document);
  const ids = new Set();
  for (const clause of clauses) {
    if (!clause.id) throw new Error(`§${clause.section} has no id`);
    if (ids.has(clause.id)) throw new Error(`clause id ${clause.id} is not unique`);
    ids.add(clause.id);
  }
  const scope = builtInScope(document, clauses, byNode, parents);
  const productions = await productionRows(document, source, parents, byNode);
  const annexA = checkGrammarSummary(document, productions.defined, parents, byNode);
  const order = new Map(clauses.map((c, i) => [c.id, i]));
  const rows = [...clauseRows(clauses, scope.intrinsics), ...productions.rows, ...(await importRows(document, parents, byNode))]
    .sort((a, b) => order.get(a.clause) - order.get(b.clause))
    .map((row) => ({ ...row, status: STATUS_OPEN }));
  const rowIds = new Set();
  for (const row of rows) {
    if (rowIds.has(row.id)) throw new Error(`row id ${row.id} is not unique`);
    rowIds.add(row.id);
  }
  const used = new Set(rows.map((r) => r.clause));
  return {
    header: {
      generatedBy: `${COMMAND} (js/register/gen.mjs)`,
      source: SOURCE,
      clauses: clauses.length,
      builtInScope: { anchor: INTRINSICS_TABLE, intrinsics: scope.intrinsics.size, range: scope.range, alsoCited: scope.cited },
      annexA,
      totals: totals(rows),
    },
    clauses: clauses.filter((c) => used.has(c.id)).map((c) => ({ id: c.id, section: c.section, title: c.title, ancestors: ancestors(c) })),
    rows,
  };
}

// ---- REGISTER.md ----

const cell = (s) => String(s).split("|").join("\\|");

export function markdown(register) {
  const { header, clauses, rows } = register;
  const { source, builtInScope: scope, annexA } = header;
  const lines = [
    "# The JS register (ECMA-262, ES2025)",
    "",
    `Generated by \`${COMMAND}\` (\`js/register/gen.mjs\`) from ${source.edition}, \`${source.repository}\` tag \`${source.tag}\`. Do not edit by hand.`,
    "Each row is a construct a JS lowering must handle; `npm run register:check` (`js/register/check.mjs`) fails",
    "on every row without a handler and every handler that names no row; `npm run register:fresh` fails when this file",
    "or `register/ecma262.json` differs from a fresh run.",
    "",
    "TypeScript's own syntax (erasable types, enums, namespaces, decorators, parameter properties) is handled by the TypeScript compiler's emit, not by this register.",
    "",
    "| Source | SHA-256 |",
    "|---|---|",
    ...Object.entries(source.sha256).map(([name, sha]) => `| \`${source.base}${name}\` | \`${sha}\` |`),
    "",
    `${header.totals.rows} rows from ${header.clauses} clauses. Built-in scope: \`${scope.range[0]}\` through \`${scope.range[1]}\` (as CreateIntrinsics cites them beside \`${scope.anchor}\`, ${scope.intrinsics} intrinsics), plus ${scope.alsoCited.map((id) => `\`${id}\``).join(", ") || "nothing"} cited by the table.`,
    `Annex A (\`${annexA.summary}\`) lists ${annexA.nonterminals} nonterminals, all defined; defined in the body but not listed there: ${annexA.bodyDefinitionsNotListed.join(", ") || "none"}.`,
    `${header.totals.namedByTitle} rows are named by their clause title, where ecmarkup's header parser rejects the heading; the rest by ecmarkup, grammarkdown or the table they come from.`,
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
      const name = row.alternative !== undefined ? `${row.name} → ${row.alternative}`
        : row.canonical !== undefined && row.canonical !== row.name ? `${row.name} (${row.canonical})` : row.name;
      // a double-backtick code span, since ids may hold the spec's own `code` marks (Unicode property names)
      lines.push(`| \`\` ${cell(row.id)} \`\` | ${row.kind} | ${cell(name)} | ${row.status} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

export const serialise = (register) => `${JSON.stringify(register, null, 1)}\n`;

async function main() {
  const register = await generate();
  await writeFile(REGISTER_JSON, serialise(register));
  await writeFile(REGISTER_MD, markdown(register));
  const { totals: t } = register.header;
  console.log(`${t.rows} rows: ${Object.entries(t.byKind).map(([k, n]) => `${n} ${k}`).join(", ")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
