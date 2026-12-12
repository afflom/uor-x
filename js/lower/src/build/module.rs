//! Modules: imports and exports (ECMA-262 §16.2).

use boa_engine::ast::declaration::Variable;
use boa_engine::ast::declaration::{
    ExportDeclaration, ExportSpecifier, ImportAttribute, ImportDeclaration, ImportKind, ImportSpecifier,
    ModuleSpecifier, ReExportKind,
};
use boa_engine::ast::expression::{Identifier, Parenthesized};
use boa_engine::ast::function::{FormalParameter, FormalParameterList, FunctionBody, FunctionExpression};
use boa_engine::ast::{
    Declaration, Expression, LinearSpan, ModuleItem, ModuleItemList, Statement, StatementList, StatementListItem,
};
use boa_engine::interner::Sym;

use super::{Builder, linear_end, span};
use crate::intake::{Built, Node};

/// The name of the function that loads a CommonJS module.
pub const REQUIRE: &str = "require";

/// The parameters of node's CommonJS module wrapper (node's `Module.wrapper`), in order.
pub const WRAPPER_PARAMETERS: [&str; 5] = ["exports", REQUIRE, "module", "__filename", "__dirname"];

impl Builder<'_> {
    /// The module `source` (a `SourceFile` whose production is `Module`). All of a module is strict code.
    ///
    /// Builds [Module](https://tc39.es/ecma262/#prod-Module),
    /// [ModuleBody](https://tc39.es/ecma262/#prod-ModuleBody),
    /// [ModuleItemList](https://tc39.es/ecma262/#prod-ModuleItemList) and
    /// [ModuleItem](https://tc39.es/ecma262/#prod-ModuleItem).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§16.2.1.14)](https://tc39.es/ecma262/#sec-module-semantics-runtime-semantics-evaluation),
    /// [ImportEntriesForModule](https://tc39.es/ecma262/#sec-static-semantics-importentriesformodule) and
    /// [ExportEntriesForModule](https://tc39.es/ecma262/#sec-static-semantics-exportentriesformodule).
    ///
    /// # Errors
    ///
    /// The refusal of the first node that cannot be built.
    pub fn module(&mut self, source: Node<'_>) -> Built<boa_engine::ast::Module> {
        if source.production() != Some("Module") {
            return Err(source.refuse("not a module"));
        }
        self.with_strict(true, |b| {
            let items = source.children("statements").map(|s| b.module_item(s)).collect::<Built<Vec<ModuleItem>>>()?;
            Ok(boa_engine::ast::Module::new(ModuleItemList::from(items)))
        })
    }

    /// The module `source`, with the host's `require` bound in it: an import of the default export of `specifier`
    /// named `require`, before its own items. TypeScript keeps `import x = require("m")` in a module as a call of
    /// `require` (`module: preserve`), which the program's reference meaning (TypeScript's CommonJS emit, run by
    /// node) gives the module through its wrapper; the import gives it the same binding, the module's own require.
    ///
    /// # Errors
    ///
    /// The refusal of the first node that cannot be built.
    pub fn module_requiring(&mut self, source: Node<'_>, specifier: &str) -> Built<boa_engine::ast::Module> {
        let module = self.module(source)?;
        let require = Identifier::new(self.interner.get_or_intern(REQUIRE), span());
        let import = ImportDeclaration::new(
            Some(require),
            ImportKind::DefaultOrUnnamed,
            ModuleSpecifier::new(self.interner.get_or_intern(specifier)),
            Box::new([]),
        );
        let items =
            std::iter::once(ModuleItem::ImportDeclaration(import)).chain(module.items().items().iter().cloned());
        Ok(boa_engine::ast::Module::new(ModuleItemList::from(items.collect::<Vec<_>>())))
    }

    /// The CommonJS module `source` (a `SourceFile` whose production is `Script`) as node's module wrapper gives
    /// it: a script whose value is `(function (exports, require, module, __filename, __dirname) { <source> })`, the
    /// function the host calls with the module's bindings. The function is strict when the module's directive
    /// prologue says so.
    ///
    /// # Errors
    ///
    /// The refusal of the first node that cannot be built.
    pub fn commonjs(&mut self, source: Node<'_>) -> Built<boa_engine::ast::Script> {
        if source.production() != Some("Script") {
            return Err(source.refuse("not a CommonJS module"));
        }
        let parameters = WRAPPER_PARAMETERS
            .iter()
            .map(|name| {
                let binding = Identifier::new(self.interner.get_or_intern(*name), span());
                FormalParameter::new(Variable::from_identifier(binding, None), false)
            })
            .collect::<Vec<_>>();
        let parameters = FormalParameterList::from_parameters(parameters);
        let (body, _) = self.function_statements(source)?;
        let function = FunctionExpression::new(
            None,
            parameters,
            FunctionBody::new(body, span()),
            Some(LinearSpan::default()),
            false,
            span(),
        );
        let wrapper = Expression::from(Parenthesized::new(function.into(), span()));
        let item = StatementListItem::from(Statement::Expression(wrapper));
        Ok(boa_engine::ast::Script::new(StatementList::new([item], linear_end(), false)))
    }

    /// One item of a module: an import, an export, or a statement list item.
    fn module_item(&mut self, node: Node<'_>) -> Built<ModuleItem> {
        if node.production() == Some("ImportDeclaration") {
            return Ok(ModuleItem::ImportDeclaration(self.import_declaration(node)?));
        }
        if node.production() == Some("ExportDeclaration") || node.has_modifier("ExportKeyword") {
            return Ok(ModuleItem::ExportDeclaration(Box::new(self.export_declaration(node)?)));
        }
        Ok(ModuleItem::StatementListItem(self.statement_list_item(node)?))
    }

    /// A module specifier, from its string literal.
    ///
    /// Builds [ModuleSpecifier](https://tc39.es/ecma262/#prod-ModuleSpecifier) and
    /// [FromClause](https://tc39.es/ecma262/#prod-FromClause).
    fn module_specifier(&mut self, node: Node<'_>) -> Built<ModuleSpecifier> {
        Ok(ModuleSpecifier::new(self.intern_text(node.required("moduleSpecifier")?)?))
    }

    /// An import's or re-export's attributes (`with { type: "json" }`).
    ///
    /// Builds [WithClause](https://tc39.es/ecma262/#prod-WithClause),
    /// [WithEntries](https://tc39.es/ecma262/#prod-WithEntries) and
    /// [AttributeKey](https://tc39.es/ecma262/#prod-AttributeKey).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [WithClauseToAttributes](https://tc39.es/ecma262/#sec-withclausetoattributes).
    fn attributes(&mut self, node: Node<'_>) -> Built<Box<[ImportAttribute]>> {
        let Some(clause) = node.child("attributes") else { return Ok(Box::new([])) };
        clause
            .children("elements")
            .map(|a| {
                Ok(ImportAttribute::new(
                    self.export_name(a.required("name")?)?,
                    self.intern_text(a.required("value")?)?,
                ))
            })
            .collect::<Built<Vec<_>>>()
            .map(Vec::into_boxed_slice)
    }

    /// A name imported or exported: an identifier name or a string literal.
    ///
    /// Builds [ModuleExportName](https://tc39.es/ecma262/#prod-ModuleExportName).
    fn export_name(&mut self, node: Node<'_>) -> Built<Sym> {
        match node.kind() {
            "Identifier" => Ok(self.identifier(node)?.sym()),
            _ => self.intern_text(node),
        }
    }

    /// `import ... from "m"` and `import "m"`.
    ///
    /// Builds [ImportDeclaration](https://tc39.es/ecma262/#prod-ImportDeclaration),
    /// [ImportClause](https://tc39.es/ecma262/#prod-ImportClause),
    /// [ImportedDefaultBinding](https://tc39.es/ecma262/#prod-ImportedDefaultBinding),
    /// [NameSpaceImport](https://tc39.es/ecma262/#prod-NameSpaceImport),
    /// [NamedImports](https://tc39.es/ecma262/#prod-NamedImports),
    /// [ImportsList](https://tc39.es/ecma262/#prod-ImportsList),
    /// [ImportSpecifier](https://tc39.es/ecma262/#prod-ImportSpecifier) and
    /// [ImportedBinding](https://tc39.es/ecma262/#prod-ImportedBinding).
    fn import_declaration(&mut self, node: Node<'_>) -> Built<ImportDeclaration> {
        let specifier = self.module_specifier(node)?;
        let attributes = self.attributes(node)?;
        let Some(clause) = node.child("importClause") else {
            return Ok(ImportDeclaration::new(None, ImportKind::DefaultOrUnnamed, specifier, attributes));
        };
        let default = clause.child("name").map(|n| self.identifier(n)).transpose()?;
        let kind = match clause.child("namedBindings") {
            None => ImportKind::DefaultOrUnnamed,
            Some(bindings) if bindings.production() == Some("NameSpaceImport") => {
                ImportKind::Namespaced { binding: self.identifier(bindings.required("name")?)? }
            }
            Some(bindings) => {
                let names = bindings
                    .children("elements")
                    .map(|s| {
                        let binding = self.identifier(s.required("name")?)?;
                        let export_name = match s.child("propertyName") {
                            Some(name) => self.export_name(name)?,
                            None => binding.sym(),
                        };
                        Ok(ImportSpecifier::new(binding, export_name))
                    })
                    .collect::<Built<Vec<_>>>()?;
                ImportKind::Named { names: names.into() }
            }
        };
        Ok(ImportDeclaration::new(default, kind, specifier, attributes))
    }

    /// `export` in each of its forms: named exports and re-exports, `export *`, exported declarations, and the
    /// `export default` declarations and expression.
    ///
    /// Builds [ExportDeclaration](https://tc39.es/ecma262/#prod-ExportDeclaration),
    /// [ExportFromClause](https://tc39.es/ecma262/#prod-ExportFromClause),
    /// [NamedExports](https://tc39.es/ecma262/#prod-NamedExports),
    /// [ExportsList](https://tc39.es/ecma262/#prod-ExportsList) and
    /// [ExportSpecifier](https://tc39.es/ecma262/#prod-ExportSpecifier).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [ReferencedBindings](https://tc39.es/ecma262/#sec-static-semantics-referencedbindings) and
    /// [Evaluation (§16.2.3.7)](https://tc39.es/ecma262/#sec-exports-runtime-semantics-evaluation).
    fn export_declaration(&mut self, node: Node<'_>) -> Built<ExportDeclaration> {
        match node.kind() {
            "ExportAssignment" => {
                Ok(ExportDeclaration::DefaultAssignmentExpression(self.expression(node.required("expression")?)?))
            }
            "ExportDeclaration" => {
                let reexport = node.has("moduleSpecifier");
                let kind = match node.child("exportClause") {
                    None => ReExportKind::Namespaced { name: None },
                    Some(clause) if clause.production() == Some("ExportFromClause") => {
                        ReExportKind::Namespaced { name: Some(self.export_name(clause.required("name")?)?) }
                    }
                    Some(clause) => {
                        let names = clause
                            .children("elements")
                            .map(|s| {
                                let name = s.required("name")?;
                                let alias = self.export_name(name)?;
                                let (local, string_literal) = match s.child("propertyName") {
                                    Some(local) => (self.export_name(local)?, local.kind() != "Identifier"),
                                    None => (alias, name.kind() != "Identifier"),
                                };
                                Ok(ExportSpecifier::new(alias, local, string_literal))
                            })
                            .collect::<Built<Vec<_>>>()?;
                        ReExportKind::Named { names: names.into() }
                    }
                };
                match (reexport, kind) {
                    (true, kind) => Ok(ExportDeclaration::ReExport {
                        kind,
                        specifier: self.module_specifier(node)?,
                        attributes: self.attributes(node)?,
                    }),
                    (false, ReExportKind::Named { names }) => Ok(ExportDeclaration::List(names)),
                    (false, ReExportKind::Namespaced { .. }) => Err(node.refuse("an `export *` without a module")),
                }
            }
            _ if node.has_modifier("DefaultKeyword") => Ok(match self.declaration(node)? {
                Declaration::FunctionDeclaration(f) => ExportDeclaration::DefaultFunctionDeclaration(f),
                Declaration::GeneratorDeclaration(f) => ExportDeclaration::DefaultGeneratorDeclaration(f),
                Declaration::AsyncFunctionDeclaration(f) => ExportDeclaration::DefaultAsyncFunctionDeclaration(f),
                Declaration::AsyncGeneratorDeclaration(f) => ExportDeclaration::DefaultAsyncGeneratorDeclaration(f),
                Declaration::ClassDeclaration(c) => ExportDeclaration::DefaultClassDeclaration(c),
                Declaration::Lexical(_) => return Err(node.refuse("`export default` of a lexical declaration")),
            }),
            _ if node.production() == Some("VariableStatement") => {
                Ok(ExportDeclaration::VarStatement(self.var_declaration(node.required("declarationList")?)?))
            }
            _ => Ok(ExportDeclaration::Declaration(self.declaration(node)?)),
        }
    }
}
