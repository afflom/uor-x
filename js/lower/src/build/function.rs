//! Functions and classes (ECMA-262 §15).

use boa_engine::ast::declaration::{Binding, Variable};
use boa_engine::ast::expression::Identifier;
use boa_engine::ast::function::{
    ArrowFunction, AsyncArrowFunction, AsyncFunctionDeclaration, AsyncFunctionExpression, AsyncGeneratorDeclaration,
    AsyncGeneratorExpression, ClassDeclaration, ClassElement, ClassElementName, ClassExpression, ClassFieldDefinition,
    ClassMethodDefinition, FormalParameter, FormalParameterList, FunctionBody, FunctionDeclaration, FunctionExpression,
    GeneratorDeclaration, GeneratorExpression, PrivateFieldDefinition, StaticBlockBody,
};
use boa_engine::ast::{Expression, LinearPosition, LinearSpan};

use super::{Builder, span};
use crate::intake::{Built, Node};

/// What a function's parts are: its name, parameters and body.
type Parts = (Option<Identifier>, FormalParameterList, FunctionBody);

/// A class's parts: its name, heritage, constructor and elements.
type ClassParts = (Option<Identifier>, Option<Expression>, Option<FunctionExpression>, Box<[ClassElement]>);

impl Builder<'_> {
    /// A function's formal parameters: each a binding with its initializer, the last perhaps a rest parameter.
    /// Boa's parser gives a parameter's initializer no function name; neither does this.
    ///
    /// Builds [FormalParameters](https://tc39.es/ecma262/#prod-FormalParameters),
    /// [UniqueFormalParameters](https://tc39.es/ecma262/#prod-UniqueFormalParameters),
    /// [FormalParameterList](https://tc39.es/ecma262/#prod-FormalParameterList),
    /// [FunctionRestParameter](https://tc39.es/ecma262/#prod-FunctionRestParameter),
    /// [FormalParameter](https://tc39.es/ecma262/#prod-FormalParameter),
    /// [ArrowParameters](https://tc39.es/ecma262/#prod-ArrowParameters),
    /// [ArrowFormalParameters](https://tc39.es/ecma262/#prod-ArrowFormalParameters),
    /// [PropertySetParameterList](https://tc39.es/ecma262/#prod-PropertySetParameterList),
    /// [AsyncArrowHead](https://tc39.es/ecma262/#prod-AsyncArrowHead) and
    /// [AsyncArrowBindingIdentifier](https://tc39.es/ecma262/#prod-AsyncArrowBindingIdentifier).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [ContainsExpression](https://tc39.es/ecma262/#sec-static-semantics-containsexpression),
    /// [IsSimpleParameterList](https://tc39.es/ecma262/#sec-static-semantics-issimpleparameterlist),
    /// [HasInitializer](https://tc39.es/ecma262/#sec-static-semantics-hasinitializer) and
    /// [ExpectedArgumentCount](https://tc39.es/ecma262/#sec-static-semantics-expectedargumentcount).
    pub(super) fn formal_parameters(&mut self, node: Node<'_>) -> Built<FormalParameterList> {
        let parameters = node
            .children("parameters")
            .map(|p| {
                let rest = p.production() == Some("FunctionRestParameter");
                let binding = self.binding(p.required("name")?)?;
                let init = p.child("initializer").map(|i| self.expression(i)).transpose()?;
                let variable = match binding {
                    Binding::Identifier(ident) => Variable::from_identifier(ident, init),
                    Binding::Pattern(pattern) => Variable::from_pattern(pattern, init),
                };
                Ok(FormalParameter::new(variable, rest))
            })
            .collect::<Built<Vec<_>>>()?;
        Ok(FormalParameterList::from_parameters(parameters))
    }

    /// A function's body from its `Block` node.
    pub(super) fn function_body(&mut self, body: Node<'_>) -> Built<FunctionBody> {
        Ok(FunctionBody::new(self.function_statements(body)?.0, span()))
    }

    /// A function's name, parameters and body, the code strict when the body's directive prologue says so (the
    /// parameters too: a function whose body is strict is strict code throughout, §11.2.2).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [EvaluateBody](https://tc39.es/ecma262/#sec-runtime-semantics-evaluatebody).
    fn function_parts(&mut self, node: Node<'_>) -> Built<Parts> {
        let name = node.child("name").map(|n| self.identifier(n)).transpose()?;
        let body = node.required("body")?;
        let strict = Self::has_use_strict(body.children("statements"));
        self.with_strict(strict, |b| {
            let parameters = b.formal_parameters(node)?;
            Ok((name, parameters, b.function_body(body)?))
        })
    }

    /// A declaration's name: its binding identifier, or `default` for an `export default` declaration without
    /// one (§16.2.3.7, `export default function () {}` binds `*default*` and is named "default").
    fn declared_name(&mut self, node: Node<'_>, name: Option<Identifier>) -> Built<Identifier> {
        match name {
            Some(name) => Ok(name),
            None if node.has_modifier("DefaultKeyword") => {
                Ok(Identifier::new(boa_engine::interner::Sym::DEFAULT, span()))
            }
            None => Err(node.refuse("a declaration without a name")),
        }
    }

    /// `function f() {}`.
    ///
    /// Builds [FunctionDeclaration](https://tc39.es/ecma262/#prod-FunctionDeclaration).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [InstantiateFunctionObject](https://tc39.es/ecma262/#sec-runtime-semantics-instantiatefunctionobject) and
    /// [InstantiateOrdinaryFunctionObject](https://tc39.es/ecma262/#sec-runtime-semantics-instantiateordinaryfunctionobject).
    pub(super) fn function_declaration(&mut self, node: Node<'_>) -> Built<FunctionDeclaration> {
        let (name, parameters, body) = self.function_parts(node)?;
        Ok(FunctionDeclaration::new(self.declared_name(node, name)?, parameters, body, LinearSpan::default()))
    }

    /// `function* g() {}`.
    ///
    /// Builds [GeneratorDeclaration](https://tc39.es/ecma262/#prod-GeneratorDeclaration).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [InstantiateGeneratorFunctionObject](https://tc39.es/ecma262/#sec-runtime-semantics-instantiategeneratorfunctionobject).
    pub(super) fn generator_declaration(&mut self, node: Node<'_>) -> Built<GeneratorDeclaration> {
        let (name, parameters, body) = self.function_parts(node)?;
        Ok(GeneratorDeclaration::new(self.declared_name(node, name)?, parameters, body, LinearSpan::default()))
    }

    /// `async function f() {}`.
    ///
    /// Builds [AsyncFunctionDeclaration](https://tc39.es/ecma262/#prod-AsyncFunctionDeclaration).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [InstantiateAsyncFunctionObject](https://tc39.es/ecma262/#sec-runtime-semantics-instantiateasyncfunctionobject).
    pub(super) fn async_function_declaration(&mut self, node: Node<'_>) -> Built<AsyncFunctionDeclaration> {
        let (name, parameters, body) = self.function_parts(node)?;
        Ok(AsyncFunctionDeclaration::new(self.declared_name(node, name)?, parameters, body, LinearSpan::default()))
    }

    /// `async function* g() {}`.
    ///
    /// Builds [AsyncGeneratorDeclaration](https://tc39.es/ecma262/#prod-AsyncGeneratorDeclaration).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [InstantiateAsyncGeneratorFunctionObject](https://tc39.es/ecma262/#sec-runtime-semantics-instantiateasyncgeneratorfunctionobject).
    pub(super) fn async_generator_declaration(&mut self, node: Node<'_>) -> Built<AsyncGeneratorDeclaration> {
        let (name, parameters, body) = self.function_parts(node)?;
        Ok(AsyncGeneratorDeclaration::new(self.declared_name(node, name)?, parameters, body, LinearSpan::default()))
    }

    /// `function () {}` and `function f() {}` as expressions.
    ///
    /// Builds [FunctionExpression](https://tc39.es/ecma262/#prod-FunctionExpression).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [InstantiateOrdinaryFunctionExpression](https://tc39.es/ecma262/#sec-runtime-semantics-instantiateordinaryfunctionexpression) and
    /// [Evaluation (§15.2.6)](https://tc39.es/ecma262/#sec-function-definitions-runtime-semantics-evaluation).
    pub(super) fn function_expression(&mut self, node: Node<'_>) -> Built<FunctionExpression> {
        let (name, parameters, body) = self.function_parts(node)?;
        Ok(FunctionExpression::new(name, parameters, body, Some(LinearSpan::default()), name.is_some(), span()))
    }

    /// `function* () {}` as an expression.
    ///
    /// Builds [GeneratorExpression](https://tc39.es/ecma262/#prod-GeneratorExpression).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [InstantiateGeneratorFunctionExpression](https://tc39.es/ecma262/#sec-runtime-semantics-instantiategeneratorfunctionexpression) and
    /// [Evaluation (§15.5.5)](https://tc39.es/ecma262/#sec-generator-function-definitions-runtime-semantics-evaluation).
    pub(super) fn generator_expression(&mut self, node: Node<'_>) -> Built<GeneratorExpression> {
        let (name, parameters, body) = self.function_parts(node)?;
        Ok(GeneratorExpression::new(name, parameters, body, LinearSpan::default(), name.is_some(), span()))
    }

    /// `async function () {}` as an expression.
    ///
    /// Builds [AsyncFunctionExpression](https://tc39.es/ecma262/#prod-AsyncFunctionExpression).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [InstantiateAsyncFunctionExpression](https://tc39.es/ecma262/#sec-runtime-semantics-instantiateasyncfunctionexpression) and
    /// [Evaluation (§15.8.5)](https://tc39.es/ecma262/#sec-async-function-definitions-runtime-semantics-evaluation).
    pub(super) fn async_function_expression(&mut self, node: Node<'_>) -> Built<AsyncFunctionExpression> {
        let (name, parameters, body) = self.function_parts(node)?;
        Ok(AsyncFunctionExpression::new(name, parameters, body, LinearSpan::default(), name.is_some(), span()))
    }

    /// `async function* () {}` as an expression.
    ///
    /// Builds [AsyncGeneratorExpression](https://tc39.es/ecma262/#prod-AsyncGeneratorExpression).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [InstantiateAsyncGeneratorFunctionExpression](https://tc39.es/ecma262/#sec-runtime-semantics-instantiateasyncgeneratorfunctionexpression) and
    /// [Evaluation (§15.6.5)](https://tc39.es/ecma262/#sec-asyncgenerator-definitions-evaluation).
    pub(super) fn async_generator_expression(&mut self, node: Node<'_>) -> Built<AsyncGeneratorExpression> {
        let (name, parameters, body) = self.function_parts(node)?;
        Ok(AsyncGeneratorExpression::new(name, parameters, body, LinearSpan::default(), name.is_some(), span()))
    }

    /// An arrow function's parameters and concise body, strict when a block body's directive prologue says so.
    fn arrow_parts(&mut self, node: Node<'_>) -> Built<(FormalParameterList, FunctionBody)> {
        let body = node.required("body")?;
        let strict = body.production() == Some("Block") && Self::has_use_strict(body.children("statements"));
        self.with_strict(strict, |b| {
            let parameters = b.formal_parameters(node)?;
            Ok((parameters, FunctionBody::new(b.concise_body(body)?, span())))
        })
    }

    /// `(a) => body`.
    ///
    /// Builds [ArrowFunction](https://tc39.es/ecma262/#prod-ArrowFunction).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [InstantiateArrowFunctionExpression](https://tc39.es/ecma262/#sec-runtime-semantics-instantiatearrowfunctionexpression) and
    /// [Evaluation (§15.3.5)](https://tc39.es/ecma262/#sec-arrow-function-definitions-runtime-semantics-evaluation).
    pub(super) fn arrow_function(&mut self, node: Node<'_>) -> Built<ArrowFunction> {
        let (parameters, body) = self.arrow_parts(node)?;
        Ok(ArrowFunction::new(None, parameters, body, LinearSpan::default(), span()))
    }

    /// `async (a) => body`.
    ///
    /// Builds [AsyncArrowFunction](https://tc39.es/ecma262/#prod-AsyncArrowFunction).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [InstantiateAsyncArrowFunctionExpression](https://tc39.es/ecma262/#sec-runtime-semantics-instantiateasyncarrowfunctionexpression) and
    /// [Evaluation (§15.9.5)](https://tc39.es/ecma262/#sec-async-arrow-function-definitions-runtime-semantics-evaluation).
    pub(super) fn async_arrow_function(&mut self, node: Node<'_>) -> Built<AsyncArrowFunction> {
        let (parameters, body) = self.arrow_parts(node)?;
        Ok(AsyncArrowFunction::new(None, parameters, body, LinearSpan::default(), span()))
    }

    /// `class C extends B { ... }`.
    ///
    /// Builds [ClassDeclaration](https://tc39.es/ecma262/#prod-ClassDeclaration).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [BindingClassDeclarationEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-bindingclassdeclarationevaluation).
    pub(super) fn class_declaration(&mut self, node: Node<'_>) -> Built<ClassDeclaration> {
        let (name, heritage, constructor, elements) = self.class_parts(node)?;
        Ok(ClassDeclaration::new(self.declared_name(node, name)?, heritage, constructor, elements))
    }

    /// `class [C] extends B { ... }` as an expression.
    ///
    /// Builds [ClassExpression](https://tc39.es/ecma262/#prod-ClassExpression).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§15.7.16)](https://tc39.es/ecma262/#sec-class-definitions-runtime-semantics-evaluation).
    pub(super) fn class_expression(&mut self, node: Node<'_>) -> Built<ClassExpression> {
        let (name, heritage, constructor, elements) = self.class_parts(node)?;
        Ok(ClassExpression::new(name, heritage, constructor, elements, name.is_some(), span()))
    }

    /// A class's name, heritage, constructor and elements. All of a class is strict code (§11.2.2).
    ///
    /// Builds [ClassTail](https://tc39.es/ecma262/#prod-ClassTail),
    /// [ClassHeritage](https://tc39.es/ecma262/#prod-ClassHeritage),
    /// [ClassBody](https://tc39.es/ecma262/#prod-ClassBody) and
    /// [ClassElementList](https://tc39.es/ecma262/#prod-ClassElementList).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [ClassDefinitionEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-classdefinitionevaluation),
    /// [ConstructorMethod](https://tc39.es/ecma262/#sec-static-semantics-constructormethod) and
    /// [NonConstructorElements](https://tc39.es/ecma262/#sec-static-semantics-nonconstructorelements).
    fn class_parts(&mut self, node: Node<'_>) -> Built<ClassParts> {
        let name = node.child("name").map(|n| self.identifier(n)).transpose()?;
        self.with_strict(true, |b| {
            let heritage = match node.children("heritageClauses").next() {
                None => None,
                Some(clause) => {
                    let base = clause
                        .children("types")
                        .next()
                        .ok_or_else(|| clause.refuse("a heritage clause without a class"))?;
                    Some(b.expression(base.required("expression")?)?)
                }
            };
            let mut constructor = None;
            let mut elements = vec![];
            for member in node.children("members") {
                if member.kind() == "Constructor" {
                    let (parameters, body) = b.method_parts(member)?;
                    constructor = Some(FunctionExpression::new(
                        name,
                        parameters,
                        body,
                        Some(LinearSpan::default()),
                        false,
                        span(),
                    ));
                } else if let Some(element) = b.class_element(member)? {
                    elements.push(element);
                }
            }
            Ok((name, heritage, constructor, elements.into()))
        })
    }

    /// One class element: a method, getter or setter, a field, a static block, or nothing (a `;`).
    ///
    /// Builds [ClassElement](https://tc39.es/ecma262/#prod-ClassElement),
    /// [ClassElementName](https://tc39.es/ecma262/#prod-ClassElementName),
    /// [FieldDefinition](https://tc39.es/ecma262/#prod-FieldDefinition),
    /// [ClassStaticBlock](https://tc39.es/ecma262/#prod-ClassStaticBlock),
    /// [ClassStaticBlockBody](https://tc39.es/ecma262/#prod-ClassStaticBlockBody),
    /// [ClassStaticBlockStatementList](https://tc39.es/ecma262/#prod-ClassStaticBlockStatementList),
    /// [MethodDefinition](https://tc39.es/ecma262/#prod-MethodDefinition),
    /// [GeneratorMethod](https://tc39.es/ecma262/#prod-GeneratorMethod),
    /// [AsyncMethod](https://tc39.es/ecma262/#prod-AsyncMethod) and
    /// [AsyncGeneratorMethod](https://tc39.es/ecma262/#prod-AsyncGeneratorMethod).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [ClassElementKind](https://tc39.es/ecma262/#sec-static-semantics-classelementkind),
    /// [IsStatic](https://tc39.es/ecma262/#sec-static-semantics-isstatic),
    /// [ClassElementEvaluation](https://tc39.es/ecma262/#sec-static-semantics-classelementevaluation),
    /// [ClassFieldDefinitionEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-classfielddefinitionevaluation),
    /// [ClassStaticBlockDefinitionEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-classstaticblockdefinitionevaluation) and
    /// [EvaluateClassStaticBlockBody](https://tc39.es/ecma262/#sec-runtime-semantics-evaluateclassstaticblockbody).
    fn class_element(&mut self, member: Node<'_>) -> Built<Option<ClassElement>> {
        let is_static = member.has_modifier("StaticKeyword");
        Ok(Some(match member.kind() {
            "SemicolonClassElement" => return Ok(None),
            "ClassStaticBlockDeclaration" => {
                let statements = self.statement_list(member.required("body")?.children("statements"), true)?;
                ClassElement::StaticBlock(StaticBlockBody::new(FunctionBody::new(statements, span())))
            }
            "MethodDeclaration" | "GetAccessor" | "SetAccessor" => {
                let name_node = member.required("name")?;
                let name = match name_node.kind() {
                    "PrivateIdentifier" => ClassElementName::PrivateName(self.private_name(name_node)?),
                    _ => ClassElementName::PropertyName(self.property_name(name_node)?),
                };
                let kind = self.method_kind(member);
                let (parameters, body) = self.method_parts(member)?;
                ClassElement::MethodDefinition(ClassMethodDefinition::new(
                    name,
                    parameters,
                    body,
                    kind,
                    is_static,
                    LinearPosition::default(),
                ))
            }
            "PropertyDeclaration" => {
                let name_node = member.required("name")?;
                let mut init = member.child("initializer").map(|i| self.expression(i)).transpose()?;
                if name_node.kind() == "PrivateIdentifier" {
                    let name = self.private_name(name_node)?;
                    if let Some(init) = &mut init {
                        // a private field's function is named "#" and its name (§15.7.10 ClassFieldDefinitionEvaluation)
                        let described: Vec<u16> = PRIVATE_NAME_PREFIX
                            .encode_utf16()
                            .chain(self.interner.resolve_expect(name.description()).utf16().iter().copied())
                            .collect();
                        let function_name = self.interner.get_or_intern(described.as_slice());
                        init.set_anonymous_function_definition_name(&Identifier::new(function_name, span()));
                    }
                    let field = PrivateFieldDefinition::new(name, init);
                    if is_static {
                        ClassElement::PrivateStaticFieldDefinition(field)
                    } else {
                        ClassElement::PrivateFieldDefinition(field)
                    }
                } else {
                    let name = self.property_name(name_node)?;
                    if let (Some(init), Some(literal)) = (&mut init, name.literal()) {
                        init.set_anonymous_function_definition_name(&literal);
                    }
                    let field = ClassFieldDefinition::new(name, init);
                    if is_static {
                        ClassElement::StaticFieldDefinition(field)
                    } else {
                        ClassElement::FieldDefinition(field)
                    }
                }
            }
            _ => return Err(member.refuse("not a class element")),
        }))
    }
}

/// A private name's first code point (§12.7, PrivateIdentifier).
const PRIVATE_NAME_PREFIX: &str = "#";
