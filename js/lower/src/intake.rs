//! The C6 intake as the builders read it (js/frontend/intake.mjs): `{ compiler, target, root, modules, refusals }`,
//! each module `{ name, file, format, specifiers, ast }`, and each AST node `{ kind, production?, flags?, <scalars>,
//! <children> }`: `kind` is the node's `ts.SyntaxKind` name, `production` the ECMA-262 nonterminal it instantiates,
//! and each child is under the property name TypeScript gives it. The lexical grammar (§12) is TypeScript's scanner's:
//! identifiers, literals and template parts arrive as their values, and a literal's text that is not well-formed
//! UTF-16 arrives as its code units (`{ codeUnits }`).
//!
//! [spec]: https://tc39.es/ecma262/#sec-ecmascript-language-lexical-grammar

use serde_json::Value;

/// One node of a module's AST.
#[derive(Clone, Copy)]
pub struct Node<'a> {
    value: &'a Value,
}

/// A string value as the intake carries it: Unicode text, or UTF-16 code units where it is not well formed.
pub enum Text<'a> {
    /// Well-formed text.
    Unicode(&'a str),
    /// The code units of a String value that is not well formed.
    Units(Vec<u16>),
}

/// Why the builders cannot read the intake, or cannot build a node: a typed refusal naming the node's kind and
/// production.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    /// The node's `ts.SyntaxKind` name.
    pub kind: String,
    /// The node's ECMA-262 production, where it has one.
    pub production: Option<String>,
    /// Why it is refused.
    pub reason: String,
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.production {
            Some(production) => write!(f, "{} ({production}): {}", self.kind, self.reason),
            None => write!(f, "{}: {}", self.kind, self.reason),
        }
    }
}

impl std::error::Error for Refusal {}

/// What a builder gives: the built node, or the refusal of the intake node it was given.
pub type Built<T> = Result<T, Refusal>;

impl<'a> Node<'a> {
    /// The node `value` holds.
    #[must_use]
    pub const fn new(value: &'a Value) -> Self {
        Self { value }
    }

    /// The node's `ts.SyntaxKind` name.
    #[must_use]
    pub fn kind(self) -> &'a str {
        self.value["kind"].as_str().unwrap_or_default()
    }

    /// The ECMA-262 nonterminal the node instantiates, where that is its identity.
    #[must_use]
    pub fn production(self) -> Option<&'a str> {
        self.value["production"].as_str()
    }

    /// Whether the node carries the `ts.NodeFlags` flag `name` (`Let`, `Const`, `OptionalChain`).
    #[must_use]
    pub fn has_flag(self, name: &str) -> bool {
        self.value["flags"].as_array().is_some_and(|flags| flags.iter().any(|f| f.as_str() == Some(name)))
    }

    /// The child under property `name`, if present.
    #[must_use]
    pub fn child(self, name: &str) -> Option<Node<'a>> {
        self.value.get(name).filter(|v| v.is_object()).map(Node::new)
    }

    /// The child under property `name`, which the node's kind always has.
    ///
    /// # Errors
    ///
    /// A refusal when the intake gives the node no such child.
    pub fn required(self, name: &str) -> Built<Node<'a>> {
        self.child(name).ok_or_else(|| self.refuse(&format!("the intake gives no `{name}`")))
    }

    /// The children under property `name` (a list), empty when absent.
    pub fn children(self, name: &str) -> impl Iterator<Item = Node<'a>> + 'a {
        self.value.get(name).and_then(Value::as_array).into_iter().flatten().map(Node::new)
    }

    /// Whether the node has a child (or a non-empty list) under property `name`.
    #[must_use]
    pub fn has(self, name: &str) -> bool {
        self.value.get(name).is_some_and(|v| !v.is_null())
    }

    /// Whether one of the node's `modifiers` is of kind `kind` (`AsyncKeyword`, `StaticKeyword`, `ExportKeyword`,
    /// `DefaultKeyword`).
    #[must_use]
    pub fn has_modifier(self, kind: &str) -> bool {
        self.children("modifiers").any(|m| m.kind() == kind)
    }

    /// A scalar that names a syntax kind (`operator`, `keywordToken`, `token`).
    #[must_use]
    pub fn kind_scalar(self, name: &str) -> Option<&'a str> {
        self.value[name].as_str()
    }

    /// A boolean scalar (`isTypeOnly`, `isExportEquals`), false when absent.
    #[must_use]
    pub fn flag_scalar(self, name: &str) -> bool {
        self.value[name].as_bool().unwrap_or_default()
    }

    /// The string scalar `name` (`text`, `rawText`): an identifier's name, a literal's value, a template part's
    /// cooked or raw text. `None` when absent (a tagged template's part with no cooked value).
    ///
    /// # Errors
    ///
    /// A refusal when the scalar is neither a string nor code units.
    pub fn text_scalar(self, name: &str) -> Built<Option<Text<'a>>> {
        match &self.value[name] {
            Value::Null => Ok(None),
            Value::String(s) => Ok(Some(Text::Unicode(s))),
            Value::Object(o) => {
                let units = o
                    .get("codeUnits")
                    .and_then(Value::as_array)
                    .ok_or_else(|| self.refuse("a text that is neither a string nor code units"))?;
                units
                    .iter()
                    .map(|u| u.as_u64().and_then(|u| u16::try_from(u).ok()))
                    .collect::<Option<Vec<u16>>>()
                    .map(|units| Some(Text::Units(units)))
                    .ok_or_else(|| self.refuse("a code unit that is not a 16-bit integer"))
            }
            _ => Err(self.refuse(&format!("a `{name}` that is not text"))),
        }
    }

    /// The node's `text` scalar, which its kind always has.
    ///
    /// # Errors
    ///
    /// A refusal when the node has no text.
    pub fn text(self) -> Built<Text<'a>> {
        self.text_scalar("text")?.ok_or_else(|| self.refuse("the intake gives no `text`"))
    }

    /// The node's `text`, which must be well formed (an identifier's name, a numeric literal's digits).
    ///
    /// # Errors
    ///
    /// A refusal when the node has no text, or text that is not well formed.
    pub fn unicode_text(self) -> Built<&'a str> {
        match self.text()? {
            Text::Unicode(s) => Ok(s),
            Text::Units(_) => Err(self.refuse("text that is not well formed where a name or a numeral is")),
        }
    }

    /// A refusal of this node.
    #[must_use]
    pub fn refuse(self, reason: &str) -> Refusal {
        Refusal {
            kind: self.kind().to_owned(),
            production: self.production().map(str::to_owned),
            reason: reason.to_owned(),
        }
    }
}

/// A module of the intake.
#[derive(Clone, Copy)]
pub struct Module<'a> {
    value: &'a Value,
}

impl<'a> Module<'a> {
    /// The module's name (its path from the intake's root, or `<package>@<version>/<path>`).
    #[must_use]
    pub fn name(self) -> &'a str {
        self.value["name"].as_str().unwrap_or_default()
    }

    /// `module` (ES module syntax), `commonjs` or `script`.
    #[must_use]
    pub fn format(self) -> &'a str {
        self.value["format"].as_str().unwrap_or_default()
    }

    /// The module's AST: a `SourceFile`.
    #[must_use]
    pub fn ast(self) -> Node<'a> {
        Node::new(&self.value["ast"])
    }

    /// The modules each of this module's specifiers names: `(kind, specifier, resolved module name)`.
    pub fn specifiers(self) -> impl Iterator<Item = (&'a str, Option<&'a str>, Option<&'a str>)> + 'a {
        self.value["specifiers"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|s| (s["kind"].as_str().unwrap_or_default(), s["specifier"].as_str(), s["resolved"]["name"].as_str()))
    }
}

/// A whole intake.
pub struct Intake {
    value: Value,
}

impl Intake {
    /// The intake in the JSON text `json`.
    ///
    /// # Errors
    ///
    /// A refusal when the text is not JSON.
    pub fn parse(json: &str) -> Built<Self> {
        serde_json::from_str(json).map(|value| Self { value }).map_err(|e| Refusal {
            kind: "Intake".into(),
            production: None,
            reason: format!("not JSON: {e}"),
        })
    }

    /// The intake's modules, entry modules first.
    pub fn modules(&self) -> impl Iterator<Item = Module<'_>> {
        self.value["modules"].as_array().into_iter().flatten().map(|value| Module { value })
    }

    /// The refusals C6 made: `(module, kind, reason)`.
    pub fn refusals(&self) -> impl Iterator<Item = (&str, &str, &str)> {
        self.value["refusals"].as_array().into_iter().flatten().map(|r| {
            (
                r["module"].as_str().unwrap_or_default(),
                r["kind"].as_str().unwrap_or_default(),
                r["reason"].as_str().unwrap_or_default(),
            )
        })
    }
}
