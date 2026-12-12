//! Statements and declarations (ECMA-262 §14).

use boa_engine::ast::declaration::{Binding, LexicalDeclaration, VarDeclaration, Variable, VariableList};
use boa_engine::ast::statement::iteration::{
    Break, Continue, DoWhileLoop, ForInLoop, ForLoop, ForLoopInitializer, ForOfLoop, IterableLoopInitializer, WhileLoop,
};
use boa_engine::ast::statement::{
    Block, Case, Catch, ErrorHandler, Finally, If, Labelled, LabelledItem, Return, Switch, Throw, Try, With,
};
use boa_engine::ast::{Declaration, Expression, Statement, StatementList, StatementListItem};

use super::{Builder, linear_end};
use crate::intake::{Built, Node};

impl Builder<'_> {
    /// A statement list item: a declaration or a statement.
    ///
    /// Builds [StatementListItem](https://tc39.es/ecma262/#prod-StatementListItem) and
    /// [Declaration](https://tc39.es/ecma262/#prod-Declaration).
    pub(super) fn statement_list_item(&mut self, node: Node<'_>) -> Built<StatementListItem> {
        match node.production() {
            Some(
                "FunctionDeclaration"
                | "GeneratorDeclaration"
                | "AsyncFunctionDeclaration"
                | "AsyncGeneratorDeclaration"
                | "ClassDeclaration"
                | "LexicalDeclaration",
            ) => Ok(self.declaration(node)?.into()),
            _ => Ok(self.statement(node)?.into()),
        }
    }

    /// A declaration: a hoistable declaration, a class or a lexical declaration.
    ///
    /// Builds [HoistableDeclaration](https://tc39.es/ecma262/#prod-HoistableDeclaration).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [DeclarationPart](https://tc39.es/ecma262/#sec-static-semantics-declarationpart).
    pub(super) fn declaration(&mut self, node: Node<'_>) -> Built<Declaration> {
        match node.production() {
            Some("FunctionDeclaration") => Ok(self.function_declaration(node)?.into()),
            Some("GeneratorDeclaration") => Ok(self.generator_declaration(node)?.into()),
            Some("AsyncFunctionDeclaration") => Ok(self.async_function_declaration(node)?.into()),
            Some("AsyncGeneratorDeclaration") => Ok(self.async_generator_declaration(node)?.into()),
            Some("ClassDeclaration") => Ok(Declaration::ClassDeclaration(Box::new(self.class_declaration(node)?))),
            Some("LexicalDeclaration") => Ok(self.lexical_declaration(node.required("declarationList")?)?.into()),
            _ => Err(node.refuse("not a declaration")),
        }
    }

    /// A statement.
    ///
    /// Builds [Statement](https://tc39.es/ecma262/#prod-Statement),
    /// [BlockStatement](https://tc39.es/ecma262/#prod-BlockStatement),
    /// [BreakableStatement](https://tc39.es/ecma262/#prod-BreakableStatement),
    /// [IterationStatement](https://tc39.es/ecma262/#prod-IterationStatement),
    /// [EmptyStatement](https://tc39.es/ecma262/#prod-EmptyStatement),
    /// [ExpressionStatement](https://tc39.es/ecma262/#prod-ExpressionStatement),
    /// [DoWhileStatement](https://tc39.es/ecma262/#prod-DoWhileStatement),
    /// [WhileStatement](https://tc39.es/ecma262/#prod-WhileStatement),
    /// [ContinueStatement](https://tc39.es/ecma262/#prod-ContinueStatement),
    /// [BreakStatement](https://tc39.es/ecma262/#prod-BreakStatement),
    /// [ReturnStatement](https://tc39.es/ecma262/#prod-ReturnStatement),
    /// [WithStatement](https://tc39.es/ecma262/#prod-WithStatement),
    /// [ThrowStatement](https://tc39.es/ecma262/#prod-ThrowStatement) and
    /// [DebuggerStatement](https://tc39.es/ecma262/#prod-DebuggerStatement).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§14.1.1)](https://tc39.es/ecma262/#sec-statement-semantics-runtime-semantics-evaluation),
    /// [LoopEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-loopevaluation),
    /// [DoWhileLoopEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-dowhileloopevaluation),
    /// [WhileLoopEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-whileloopevaluation),
    /// [Evaluation (§14.8.2)](https://tc39.es/ecma262/#sec-continue-statement-runtime-semantics-evaluation),
    /// [Evaluation (§14.9.2)](https://tc39.es/ecma262/#sec-break-statement-runtime-semantics-evaluation),
    /// [Evaluation (§14.10.1)](https://tc39.es/ecma262/#sec-return-statement-runtime-semantics-evaluation),
    /// [Evaluation (§14.11.2)](https://tc39.es/ecma262/#sec-with-statement-runtime-semantics-evaluation),
    /// [Evaluation (§14.14.1)](https://tc39.es/ecma262/#sec-throw-statement-runtime-semantics-evaluation),
    /// [Evaluation (§14.4.1)](https://tc39.es/ecma262/#sec-empty-statement-runtime-semantics-evaluation),
    /// [Evaluation (§14.5.1)](https://tc39.es/ecma262/#sec-expression-statement-runtime-semantics-evaluation) and
    /// [Evaluation (§14.16.1)](https://tc39.es/ecma262/#sec-debugger-statement-runtime-semantics-evaluation).
    pub(super) fn statement(&mut self, node: Node<'_>) -> Built<Statement> {
        Ok(match node.production() {
            Some("Block") => self.block(node)?.into(),
            Some("VariableStatement") => self.var_declaration(node.required("declarationList")?)?.into(),
            Some("EmptyStatement") => Statement::Empty,
            Some("ExpressionStatement") => self.expression(node.required("expression")?)?.into(),
            Some("IfStatement") => self.if_statement(node)?.into(),
            Some("DoWhileStatement") => DoWhileLoop::new(
                self.statement(node.required("statement")?)?,
                self.expression(node.required("expression")?)?,
            )
            .into(),
            Some("WhileStatement") => WhileLoop::new(
                self.expression(node.required("expression")?)?,
                self.statement(node.required("statement")?)?,
            )
            .into(),
            Some("ForStatement") => self.for_statement(node)?.into(),
            Some("ForInOfStatement") => self.for_in_of_statement(node)?,
            Some("ContinueStatement") => Continue::new(self.label(node)?).into(),
            Some("BreakStatement") => Break::new(self.label(node)?).into(),
            Some("ReturnStatement") => {
                Return::new(node.child("expression").map(|e| self.expression(e)).transpose()?).into()
            }
            Some("WithStatement") => {
                With::new(self.expression(node.required("expression")?)?, self.statement(node.required("statement")?)?)
                    .into()
            }
            Some("SwitchStatement") => self.switch_statement(node)?.into(),
            Some("LabelledStatement") => self.labelled_statement(node)?.into(),
            Some("ThrowStatement") => Throw::new(self.expression(node.required("expression")?)?).into(),
            Some("TryStatement") => self.try_statement(node)?.into(),
            Some("DebuggerStatement") => Statement::Debugger,
            _ => return Err(node.refuse("not a statement")),
        })
    }

    /// A block's statement list.
    ///
    /// Builds [Block](https://tc39.es/ecma262/#prod-Block).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§14.2.2)](https://tc39.es/ecma262/#sec-block-runtime-semantics-evaluation).
    pub(super) fn block(&mut self, node: Node<'_>) -> Built<Block> {
        Ok(Block::from(self.statement_list(node.children("statements"), false)?))
    }

    /// The label of a `break` or `continue`.
    fn label(&mut self, node: Node<'_>) -> Built<Option<boa_engine::interner::Sym>> {
        node.child("label").map(|l| Ok(self.identifier(l)?.sym())).transpose()
    }

    /// `var` declarations.
    ///
    /// Builds [VariableStatement](https://tc39.es/ecma262/#prod-VariableStatement),
    /// [VariableDeclarationList](https://tc39.es/ecma262/#prod-VariableDeclarationList) and
    /// [VariableDeclaration](https://tc39.es/ecma262/#prod-VariableDeclaration).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§14.3.2.1)](https://tc39.es/ecma262/#sec-variable-statement-runtime-semantics-evaluation).
    pub(super) fn var_declaration(&mut self, list: Node<'_>) -> Built<VarDeclaration> {
        Ok(VarDeclaration(self.variable_list(list)?))
    }

    /// `let` or `const` declarations.
    ///
    /// Builds [LexicalDeclaration](https://tc39.es/ecma262/#prod-LexicalDeclaration),
    /// [LetOrConst](https://tc39.es/ecma262/#prod-LetOrConst),
    /// [BindingList](https://tc39.es/ecma262/#prod-BindingList) and
    /// [LexicalBinding](https://tc39.es/ecma262/#prod-LexicalBinding).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§14.3.1.2)](https://tc39.es/ecma262/#sec-let-and-const-declarations-runtime-semantics-evaluation) and
    /// [IsConstantDeclaration](https://tc39.es/ecma262/#sec-static-semantics-isconstantdeclaration).
    pub(super) fn lexical_declaration(&mut self, list: Node<'_>) -> Built<LexicalDeclaration> {
        let variables = self.variable_list(list)?;
        if list.has_flag("Const") {
            Ok(LexicalDeclaration::Const(variables))
        } else if list.has_flag("Let") {
            Ok(LexicalDeclaration::Let(variables))
        } else {
            Err(list.refuse("a lexical declaration that is neither let nor const"))
        }
    }

    /// The declarations of a declaration list, each with its initializer named as NamedEvaluation names it.
    fn variable_list(&mut self, list: Node<'_>) -> Built<VariableList> {
        let variables = list.children("declarations").map(|d| self.variable(d)).collect::<Built<Vec<Variable>>>()?;
        VariableList::new(variables.into()).ok_or_else(|| list.refuse("an empty declaration list"))
    }

    /// One declaration: a binding (identifier or pattern) and its initializer.
    ///
    /// Builds [Initializer](https://tc39.es/ecma262/#prod-Initializer).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [NamedEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-namedevaluation),
    /// [IsFunctionDefinition](https://tc39.es/ecma262/#sec-static-semantics-isfunctiondefinition) and
    /// [HasName](https://tc39.es/ecma262/#sec-static-semantics-hasname).
    pub(super) fn variable(&mut self, declaration: Node<'_>) -> Built<Variable> {
        let binding = self.binding(declaration.required("name")?)?;
        let mut init = declaration.child("initializer").map(|i| self.expression(i)).transpose()?;
        Ok(match binding {
            Binding::Identifier(ident) => {
                if let Some(init) = &mut init {
                    init.set_anonymous_function_definition_name(&ident);
                }
                Variable::from_identifier(ident, init)
            }
            Binding::Pattern(pattern) => Variable::from_pattern(pattern, init),
        })
    }

    /// `if`.
    ///
    /// Builds [IfStatement](https://tc39.es/ecma262/#prod-IfStatement).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§14.6.2)](https://tc39.es/ecma262/#sec-if-statement-runtime-semantics-evaluation).
    fn if_statement(&mut self, node: Node<'_>) -> Built<If> {
        let condition = self.expression(node.required("expression")?)?;
        let body = self.statement(node.required("thenStatement")?)?;
        let otherwise = node.child("elseStatement").map(|e| self.statement(e)).transpose()?;
        Ok(If::new(condition, body, otherwise))
    }

    /// `for (init; condition; update)`.
    ///
    /// Builds [ForStatement](https://tc39.es/ecma262/#prod-ForStatement).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [ForLoopEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-forloopevaluation).
    fn for_statement(&mut self, node: Node<'_>) -> Built<ForLoop> {
        let init = match node.child("initializer") {
            None => None,
            Some(list) if list.kind() == "VariableDeclarationList" => Some(match list.production() {
                Some("LexicalDeclaration") => ForLoopInitializer::from(self.lexical_declaration(list)?),
                _ => ForLoopInitializer::from(self.var_declaration(list)?),
            }),
            Some(expression) => Some(ForLoopInitializer::from(self.expression(expression)?)),
        };
        let condition = node.child("condition").map(|c| self.expression(c)).transpose()?;
        let update = node.child("incrementor").map(|u| self.expression(u)).transpose()?;
        let body = self.statement(node.required("statement")?)?;
        Ok(ForLoop::new(init, condition, update, body))
    }

    /// `for (x in o)`, `for (x of it)`, `for await (x of it)`: the head is a declaration of one binding (`var`, `let`
    /// or `const`, a ForDeclaration and its ForBinding) or an assignment target.
    ///
    /// Builds [ForInOfStatement](https://tc39.es/ecma262/#prod-ForInOfStatement),
    /// [ForDeclaration](https://tc39.es/ecma262/#prod-ForDeclaration) and
    /// [ForBinding](https://tc39.es/ecma262/#prod-ForBinding).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [IsDestructuring](https://tc39.es/ecma262/#sec-static-semantics-isdestructuring),
    /// [ForDeclarationBindingInitialization](https://tc39.es/ecma262/#sec-runtime-semantics-fordeclarationbindinginitialization),
    /// [ForDeclarationBindingInstantiation](https://tc39.es/ecma262/#sec-runtime-semantics-fordeclarationbindinginstantiation),
    /// [ForInOfLoopEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-forinofloopevaluation) and
    /// [Evaluation (§14.7.5.8)](https://tc39.es/ecma262/#sec-for-in-and-for-of-statements-runtime-semantics-evaluation).
    fn for_in_of_statement(&mut self, node: Node<'_>) -> Built<Statement> {
        let head = node.required("initializer")?;
        let init = if head.kind() == "VariableDeclarationList" {
            let [declaration] = head.children("declarations").collect::<Vec<_>>()[..] else {
                return Err(head.refuse("a for-in or for-of head declares one binding"));
            };
            if head.has_flag("Const") || head.has_flag("Let") {
                let binding = self.binding(declaration.required("name")?)?;
                if head.has_flag("Const") {
                    IterableLoopInitializer::Const(binding)
                } else {
                    IterableLoopInitializer::Let(binding)
                }
            } else {
                IterableLoopInitializer::Var(self.variable(declaration)?)
            }
        } else {
            let mut target = self.expression(head)?;
            while let Expression::Parenthesized(p) = target {
                target = p.expression().clone();
            }
            match target {
                Expression::Identifier(ident) => IterableLoopInitializer::Identifier(ident),
                Expression::PropertyAccess(access) => IterableLoopInitializer::Access(access),
                Expression::ArrayLiteral(array) => IterableLoopInitializer::Pattern(
                    array.to_pattern(self.strict).ok_or_else(|| head.refuse("not an array assignment pattern"))?.into(),
                ),
                Expression::ObjectLiteral(object) => IterableLoopInitializer::Pattern(
                    object
                        .to_pattern(self.strict)
                        .ok_or_else(|| head.refuse("not an object assignment pattern"))?
                        .into(),
                ),
                _ => return Err(head.refuse("not a for-in or for-of target")),
            }
        };
        let iterable = self.expression(node.required("expression")?)?;
        let body = self.statement(node.required("statement")?)?;
        Ok(match node.kind() {
            "ForInStatement" => ForInLoop::new(init, iterable, body).into(),
            _ => ForOfLoop::new(init, iterable, body, node.has("awaitModifier")).into(),
        })
    }

    /// `switch`.
    ///
    /// Builds [SwitchStatement](https://tc39.es/ecma262/#prod-SwitchStatement),
    /// [CaseBlock](https://tc39.es/ecma262/#prod-CaseBlock),
    /// [CaseClauses](https://tc39.es/ecma262/#prod-CaseClauses),
    /// [CaseClause](https://tc39.es/ecma262/#prod-CaseClause) and
    /// [DefaultClause](https://tc39.es/ecma262/#prod-DefaultClause).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [CaseBlockEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-caseblockevaluation) and
    /// [Evaluation (§14.12.4)](https://tc39.es/ecma262/#sec-switch-statement-runtime-semantics-evaluation).
    fn switch_statement(&mut self, node: Node<'_>) -> Built<Switch> {
        let value = self.expression(node.required("expression")?)?;
        let cases = node
            .required("caseBlock")?
            .children("clauses")
            .map(|clause| {
                let body = self.statement_list(clause.children("statements"), false)?;
                match clause.production() {
                    Some("CaseClause") => Ok(Case::new(self.expression(clause.required("expression")?)?, body)),
                    Some("DefaultClause") => Ok(Case::default(body)),
                    _ => Err(clause.refuse("not a case clause")),
                }
            })
            .collect::<Built<Vec<Case>>>()?;
        Ok(Switch::new(value, cases.into()))
    }

    /// A labelled statement, or (Annex B, non-strict code) a labelled function declaration.
    ///
    /// Builds [LabelledStatement](https://tc39.es/ecma262/#prod-LabelledStatement) and
    /// [LabelledItem](https://tc39.es/ecma262/#prod-LabelledItem).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§14.13.3)](https://tc39.es/ecma262/#sec-labelled-statements-runtime-semantics-evaluation) and
    /// [LabelledEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-labelledevaluation).
    fn labelled_statement(&mut self, node: Node<'_>) -> Built<Labelled> {
        let label = self.identifier(node.required("label")?)?.sym();
        let body = node.required("statement")?;
        let item = match body.production() {
            Some("FunctionDeclaration") => LabelledItem::from(self.function_declaration(body)?),
            _ => LabelledItem::from(self.statement(body)?),
        };
        Ok(Labelled::new(item, label))
    }

    /// `try`, its `catch` (with or without a parameter) and its `finally`.
    ///
    /// Builds [TryStatement](https://tc39.es/ecma262/#prod-TryStatement),
    /// [Catch](https://tc39.es/ecma262/#prod-Catch),
    /// [Finally](https://tc39.es/ecma262/#prod-Finally) and
    /// [CatchParameter](https://tc39.es/ecma262/#prod-CatchParameter).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [CatchClauseEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-catchclauseevaluation).
    fn try_statement(&mut self, node: Node<'_>) -> Built<Try> {
        let block = self.block(node.required("tryBlock")?)?;
        let catch = node
            .child("catchClause")
            .map(|clause| {
                let parameter =
                    clause.child("variableDeclaration").map(|d| self.binding(d.required("name")?)).transpose()?;
                Ok(Catch::new(parameter, self.block(clause.required("block")?)?))
            })
            .transpose()?;
        let finally = node.child("finallyBlock").map(|f| Ok(Finally::from(self.block(f)?))).transpose()?;
        let handler = match (catch, finally) {
            (Some(catch), Some(finally)) => ErrorHandler::Full(catch, finally),
            (Some(catch), None) => ErrorHandler::Catch(catch),
            (None, Some(finally)) => ErrorHandler::Finally(finally),
            (None, None) => return Err(node.refuse("a try with neither catch nor finally")),
        };
        Ok(Try::new(block, handler))
    }

    /// A function's body: its statements, strict when its directive prologue says so.
    ///
    /// Builds [FunctionBody](https://tc39.es/ecma262/#prod-FunctionBody),
    /// [FunctionStatementList](https://tc39.es/ecma262/#prod-FunctionStatementList) and the bodies of generators,
    /// async functions and async generators
    /// ([GeneratorBody](https://tc39.es/ecma262/#prod-GeneratorBody),
    /// [AsyncFunctionBody](https://tc39.es/ecma262/#prod-AsyncFunctionBody),
    /// [AsyncGeneratorBody](https://tc39.es/ecma262/#prod-AsyncGeneratorBody)).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [FunctionBodyContainsUseStrict](https://tc39.es/ecma262/#sec-static-semantics-functionbodycontainsusestrict),
    /// [EvaluateFunctionBody](https://tc39.es/ecma262/#sec-runtime-semantics-evaluatefunctionbody),
    /// [EvaluateGeneratorBody](https://tc39.es/ecma262/#sec-runtime-semantics-evaluategeneratorbody),
    /// [EvaluateAsyncGeneratorBody](https://tc39.es/ecma262/#sec-runtime-semantics-evaluateasyncgeneratorbody) and
    /// [EvaluateAsyncFunctionBody](https://tc39.es/ecma262/#sec-runtime-semantics-evaluateasyncfunctionbody).
    pub(super) fn function_statements(&mut self, body: Node<'_>) -> Built<(StatementList, bool)> {
        let strict = Self::has_use_strict(body.children("statements"));
        let list = self.with_strict(strict, |b| b.statement_list(body.children("statements"), strict))?;
        Ok((list, strict))
    }

    /// An arrow function's concise body: an expression, as the parser builds it, a `return` of it.
    ///
    /// Builds [ConciseBody](https://tc39.es/ecma262/#prod-ConciseBody),
    /// [AsyncConciseBody](https://tc39.es/ecma262/#prod-AsyncConciseBody) and
    /// [ExpressionBody](https://tc39.es/ecma262/#prod-ExpressionBody).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [ConciseBodyContainsUseStrict](https://tc39.es/ecma262/#sec-static-semantics-concisebodycontainsusestrict),
    /// [AsyncConciseBodyContainsUseStrict](https://tc39.es/ecma262/#sec-static-semantics-asyncconcisebodycontainsusestrict),
    /// [EvaluateConciseBody](https://tc39.es/ecma262/#sec-runtime-semantics-evaluateconcisebody) and
    /// [EvaluateAsyncConciseBody](https://tc39.es/ecma262/#sec-runtime-semantics-evaluateasyncconcisebody).
    pub(super) fn concise_body(&mut self, body: Node<'_>) -> Built<StatementList> {
        if body.production() == Some("Block") {
            return Ok(self.function_statements(body)?.0);
        }
        let ret = Statement::Return(Return::new(Some(self.expression(body)?)));
        Ok(StatementList::new([StatementListItem::from(ret)], linear_end(), false))
    }
}
