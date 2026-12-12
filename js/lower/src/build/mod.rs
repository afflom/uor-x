//! The builders: each C6 intake node turned into the `boa_ast` node of its production, keyed by the node's
//! `production` (C6's `PRODUCTIONS`, js/frontend/intake.mjs) and, where several TypeScript kinds instantiate one
//! production or a node has none of its own (a name, an optional chain's members), by its kind. Each builder's doc
//! links the ECMA-262 productions it builds; those links are the register's handlers for the productions
//! (tests/register.rs reads them with rustdoc and a Markdown parser).
//!
//! The builders build the tree Boa's parser builds for the same source (`boa_parser` 0.22.0), node for node: the
//! same constructors, the same anonymous function names given where the parser gives them (NamedEvaluation), the
//! same directive-prologue strictness, the same tagged template site numbering. Boa's parser also checks early
//! errors; those are the TypeScript compiler's (C6 refuses a program it reports a syntax error in). Source positions
//! are not in the intake, so every span is the start of the text, and the script has no source text: a function's
//! `toString` is the NativeFunction form (§20.2.3.5).

mod expression;
mod function;
mod module;
mod pattern;
mod statement;

pub use module::{REQUIRE, WRAPPER_PARAMETERS};

use boa_engine::ast::{self, LinearPosition, Position, Span, StatementList, StatementListItem};
use boa_engine::interner::{Interner, Sym};

use crate::intake::{Built, Node, Text};

/// The state of a build: the interner the AST's names are interned in, the strictness of the code being built, and
/// the tagged template sites numbered so far.
pub struct Builder<'i> {
    interner: &'i mut Interner,
    strict: bool,
    /// The parser identifier this tree's tagged template sites carry (`Context::next_parser_identifier`).
    parser_identifier: u32,
    /// The tagged template sites built so far: the next site's index.
    templates: u32,
}

/// The span every node is given: the intake carries no source positions.
fn span() -> Span {
    Span::from(Position::default())
}

/// The linear position every statement list ends at: the intake carries no source text.
fn linear_end() -> LinearPosition {
    LinearPosition::default()
}

impl<'i> Builder<'i> {
    /// A builder interning names in `interner`, numbering tagged template sites under `parser_identifier`.
    pub fn new(interner: &'i mut Interner, parser_identifier: u32) -> Self {
        Self { interner, strict: false, parser_identifier, templates: 0 }
    }

    /// `text` interned.
    fn intern(&mut self, text: &Text<'_>) -> Sym {
        match text {
            Text::Unicode(s) => self.interner.get_or_intern(*s),
            Text::Units(units) => self.interner.get_or_intern(units.as_slice()),
        }
    }

    /// The node's `text` interned.
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [SV](https://tc39.es/ecma262/#sec-static-semantics-sv).
    fn intern_text(&mut self, node: Node<'_>) -> Built<Sym> {
        let text = node.text()?;
        Ok(self.intern(&text))
    }

    /// An identifier (any IdentifierName: IdentifierReference, BindingIdentifier, LabelIdentifier, a property's
    /// name) from its `Identifier` node.
    ///
    /// Builds [IdentifierReference](https://tc39.es/ecma262/#prod-IdentifierReference),
    /// [BindingIdentifier](https://tc39.es/ecma262/#prod-BindingIdentifier),
    /// [LabelIdentifier](https://tc39.es/ecma262/#prod-LabelIdentifier),
    /// [Identifier](https://tc39.es/ecma262/#prod-Identifier) and
    /// [IdentifierName](https://tc39.es/ecma262/#prod-IdentifierName)'s value as TypeScript's scanner gives it
    /// ([IdentifierCodePoints](https://tc39.es/ecma262/#sec-identifiercodepoints)).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [StringValue](https://tc39.es/ecma262/#sec-static-semantics-stringvalue),
    /// [Evaluation (§13.1.3)](https://tc39.es/ecma262/#sec-identifiers-runtime-semantics-evaluation) and
    /// [IdentifierCodePoint](https://tc39.es/ecma262/#sec-identifiercodepoint).
    fn identifier(&mut self, node: Node<'_>) -> Built<ast::expression::Identifier> {
        match node.kind() {
            "Identifier" => Ok(ast::expression::Identifier::new(self.intern_text(node)?, span())),
            _ => Err(node.refuse("not an identifier")),
        }
    }

    /// Run `build` with the code it builds strict when `strict` (or already strict), restoring the strictness after.
    fn with_strict<T>(&mut self, strict: bool, build: impl FnOnce(&mut Self) -> Built<T>) -> Built<T> {
        let outer = self.strict;
        self.strict = outer || strict;
        let built = build(self);
        self.strict = outer;
        built
    }

    /// Whether a list of statements starts with a `"use strict"` directive: its directive prologue (the leading
    /// expression statements of string literals) holds one. TypeScript gives the literal's value; ECMA-262 asks for
    /// the exact code points `"use strict"` or `'use strict'`, which an escape changes, so a TypeScript-scanned value
    /// of `use strict` written with escapes is the one case read otherwise (TypeScript's own `isPrologueDirective`
    /// reads it the same way).
    ///
    /// Reads [Directive Prologues](https://tc39.es/ecma262/#sec-directive-prologues-and-the-use-strict-directive).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [ScriptIsStrict](https://tc39.es/ecma262/#sec-scriptisstrict).
    fn has_use_strict<'a>(statements: impl Iterator<Item = Node<'a>>) -> bool {
        for statement in statements {
            let literal = statement
                .child("expression")
                .filter(|e| statement.kind() == "ExpressionStatement" && e.kind() == "StringLiteral");
            let Some(literal) = literal else { return false };
            if let Ok(Text::Unicode(USE_STRICT)) = literal.text() {
                return true;
            }
        }
        false
    }

    /// A statement list from its intake statements, `strict` as its directive prologue makes it.
    ///
    /// Builds [StatementList](https://tc39.es/ecma262/#prod-StatementList) and
    /// [StatementListItem](https://tc39.es/ecma262/#prod-StatementListItem).
    fn statement_list<'a>(&mut self, statements: impl Iterator<Item = Node<'a>>, strict: bool) -> Built<StatementList> {
        let items = statements.map(|s| self.statement_list_item(s)).collect::<Built<Vec<StatementListItem>>>()?;
        Ok(StatementList::new(items, linear_end(), strict))
    }

    /// The script `source` (a `SourceFile` whose production is `Script`).
    ///
    /// Builds [Script](https://tc39.es/ecma262/#prod-Script) and
    /// [ScriptBody](https://tc39.es/ecma262/#prod-ScriptBody).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§8.1)](https://tc39.es/ecma262/#sec-evaluation) and
    /// [Evaluation (§16.1.3)](https://tc39.es/ecma262/#sec-script-semantics-runtime-semantics-evaluation).
    ///
    /// # Errors
    ///
    /// The refusal of the first node that cannot be built.
    pub fn script(&mut self, source: Node<'_>) -> Built<ast::Script> {
        if source.production() != Some("Script") {
            return Err(source.refuse("not a script"));
        }
        let strict = Self::has_use_strict(source.children("statements"));
        self.with_strict(strict, |b| Ok(ast::Script::new(b.statement_list(source.children("statements"), strict)?)))
    }
}

/// The directive that makes code strict (§11.2.2).
const USE_STRICT: &str = "use strict";
