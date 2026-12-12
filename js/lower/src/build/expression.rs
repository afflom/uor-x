//! Expressions (ECMA-262 §13) and literals (§12.9, §13.2).

use boa_engine::ast::expression::access::{
    PrivatePropertyAccess, PropertyAccess, PropertyAccessField, SimplePropertyAccess, SuperPropertyAccess,
};
use boa_engine::ast::expression::literal::{
    ArrayLiteral, Literal, LiteralKind, ObjectLiteral, ObjectMethodDefinition, PropertyDefinition, TemplateElement,
    TemplateLiteral,
};
use boa_engine::ast::expression::operator::assign::{AssignOp, AssignTarget};
use boa_engine::ast::expression::operator::binary::{ArithmeticOp, BinaryOp, BitwiseOp, LogicalOp, RelationalOp};
use boa_engine::ast::expression::operator::unary::UnaryOp;
use boa_engine::ast::expression::operator::update::{UpdateOp, UpdateTarget};
use boa_engine::ast::expression::operator::{Assign, Binary, BinaryInPrivate, Conditional, Unary, Update};
use boa_engine::ast::expression::{
    Await, Call, ImportCall, ImportMeta, New, NewTarget, Optional, OptionalOperation, OptionalOperationKind,
    Parenthesized, RegExpLiteral, Spread, SuperCall, TaggedTemplate, This, Yield,
};
use boa_engine::ast::function::{FormalParameterList, PrivateName};
use boa_engine::ast::property::{MethodDefinitionKind, PropertyName};
use boa_engine::ast::{Expression, LinearPosition};
use boa_engine::bigint::JsBigInt;
use boa_engine::interner::Sym;

use super::{Builder, span};
use crate::intake::{Built, Node};

/// The radix of the numerals TypeScript gives: a numeric literal's text is the decimal String of its value.
const DECIMAL: u32 = 10;

impl Builder<'_> {
    /// An expression.
    ///
    /// Builds [Expression](https://tc39.es/ecma262/#prod-Expression),
    /// [AssignmentExpression](https://tc39.es/ecma262/#prod-AssignmentExpression),
    /// [ConditionalExpression](https://tc39.es/ecma262/#prod-ConditionalExpression),
    /// [ShortCircuitExpression](https://tc39.es/ecma262/#prod-ShortCircuitExpression),
    /// [LeftHandSideExpression](https://tc39.es/ecma262/#prod-LeftHandSideExpression),
    /// [PrimaryExpression](https://tc39.es/ecma262/#prod-PrimaryExpression),
    /// [ParenthesizedExpression](https://tc39.es/ecma262/#prod-ParenthesizedExpression),
    /// [CoverParenthesizedExpressionAndArrowParameterList](https://tc39.es/ecma262/#prod-CoverParenthesizedExpressionAndArrowParameterList),
    /// [Literal](https://tc39.es/ecma262/#prod-Literal),
    /// [NullLiteral](https://tc39.es/ecma262/#prod-NullLiteral),
    /// [BooleanLiteral](https://tc39.es/ecma262/#prod-BooleanLiteral),
    /// [SuperCall](https://tc39.es/ecma262/#prod-SuperCall),
    /// [MetaProperty](https://tc39.es/ecma262/#prod-MetaProperty),
    /// [NewTarget](https://tc39.es/ecma262/#prod-NewTarget),
    /// [ImportMeta](https://tc39.es/ecma262/#prod-ImportMeta),
    /// [YieldExpression](https://tc39.es/ecma262/#prod-YieldExpression) and
    /// [AwaitExpression](https://tc39.es/ecma262/#prod-AwaitExpression).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.2.1.1)](https://tc39.es/ecma262/#sec-this-keyword-runtime-semantics-evaluation),
    /// [Evaluation (§13.2.3.1)](https://tc39.es/ecma262/#sec-literals-runtime-semantics-evaluation),
    /// [Evaluation (§13.2.9.2)](https://tc39.es/ecma262/#sec-grouping-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.3.12.1)](https://tc39.es/ecma262/#sec-meta-properties-runtime-semantics-evaluation) and
    /// [Evaluation (§13.14.1)](https://tc39.es/ecma262/#sec-conditional-operator-runtime-semantics-evaluation).
    pub(super) fn expression(&mut self, node: Node<'_>) -> Built<Expression> {
        if node.production().is_none() && node.has_flag("OptionalChain") {
            return self.optional_chain(node);
        }
        Ok(match (node.production(), node.kind()) {
            (None, "Identifier") => self.identifier(node)?.into(),
            (Some("PrimaryExpression"), "ThisKeyword") => This::new(span()).into(),
            (Some("NullLiteral"), _) => Literal::new(LiteralKind::Null, span()).into(),
            (Some("BooleanLiteral"), kind) => Literal::new(kind == "TrueKeyword", span()).into(),
            (Some("NumericLiteral"), _) => self.numeric_literal(node)?.into(),
            (Some("StringLiteral"), _) => Literal::new(self.intern_text(node)?, span()).into(),
            (Some("RegularExpressionLiteral"), _) => self.regular_expression(node)?.into(),
            (Some("NoSubstitutionTemplate" | "SubstitutionTemplate"), _) => self.template_literal(node)?.into(),
            (Some("ArrayLiteral"), _) => self.array_literal(node)?.into(),
            (Some("ObjectLiteral"), _) => self.object_literal(node)?.into(),
            (Some("ParenthesizedExpression"), _) => {
                Parenthesized::new(self.expression(node.required("expression")?)?, span()).into()
            }
            (Some("MemberExpression" | "SuperProperty"), "PropertyAccessExpression" | "ElementAccessExpression") => {
                self.property_access(node)?.into()
            }
            (Some("MemberExpression" | "NewExpression"), "NewExpression") => self.new_expression(node)?.into(),
            (Some("MemberExpression" | "CallExpression"), "TaggedTemplateExpression") => {
                self.tagged_template(node)?.into()
            }
            (Some("CallExpression"), _) => self.call(node)?.into(),
            (Some("SuperCall"), _) => SuperCall::new(self.arguments(node)?, span()).into(),
            (Some("ImportCall"), _) => self.import_call(node)?.into(),
            (Some("NewTarget"), _) => NewTarget::new(span()).into(),
            (Some("ImportMeta"), _) => ImportMeta::new(span()).into(),
            (Some("UnaryExpression"), _) => self.unary(node)?.into(),
            (Some("UpdateExpression"), _) => self.update(node)?.into(),
            (Some("AwaitExpression"), _) => {
                Await::new(Box::new(self.expression(node.required("expression")?)?), span()).into()
            }
            (Some("YieldExpression"), _) => {
                let target = node.child("expression").map(|e| self.expression(e)).transpose()?;
                Yield::new(target, node.has("asteriskToken"), span()).into()
            }
            (Some("AssignmentExpression"), _) => self.assignment(node)?,
            (Some(_), "BinaryExpression") => self.binary(node)?,
            (Some("ConditionalExpression"), _) => Conditional::new(
                self.expression(node.required("condition")?)?,
                self.expression(node.required("whenTrue")?)?,
                self.expression(node.required("whenFalse")?)?,
            )
            .into(),
            (Some("FunctionExpression"), _) => self.function_expression(node)?.into(),
            (Some("GeneratorExpression"), _) => self.generator_expression(node)?.into(),
            (Some("AsyncFunctionExpression"), _) => self.async_function_expression(node)?.into(),
            (Some("AsyncGeneratorExpression"), _) => self.async_generator_expression(node)?.into(),
            (Some("ArrowFunction"), _) => self.arrow_function(node)?.into(),
            (Some("AsyncArrowFunction"), _) => self.async_arrow_function(node)?.into(),
            (Some("ClassExpression"), _) => Expression::ClassExpression(Box::new(self.class_expression(node)?)),
            _ => return Err(node.refuse("not an expression")),
        })
    }

    /// A numeric literal: a Number from its decimal text (an Int where the value is an integer in i32, as Boa's
    /// lexer stores it), or a BigInt from its digits.
    ///
    /// Builds [NumericLiteral](https://tc39.es/ecma262/#prod-NumericLiteral)'s value
    /// ([NumericValue](https://tc39.es/ecma262/#sec-numericvalue)), as TypeScript's scanner reads the numeral.
    fn numeric_literal(&mut self, node: Node<'_>) -> Built<Literal> {
        let text = node.unicode_text()?;
        if node.kind() == "BigIntLiteral" {
            // TypeScript writes a BigInt literal's value as its decimal digits followed by the suffix `n`
            let digits =
                text.strip_suffix(BIGINT_SUFFIX).ok_or_else(|| node.refuse("a BigInt literal without its suffix"))?;
            let value = JsBigInt::from_string_radix(digits, DECIMAL)
                .ok_or_else(|| node.refuse("BigInt digits that are not decimal"))?;
            return Ok(Literal::new(value.as_inner().clone(), span()));
        }
        let value: f64 =
            text.parse().map_err(|_| node.refuse("a numeric literal whose text is not a decimal numeral"))?;
        #[expect(
            clippy::cast_possible_truncation,
            reason = "the truncation is compared with the value, as Boa's lexer does"
        )]
        let int = value as i32;
        Ok(if f64::from(int) == value { Literal::new(int, span()) } else { Literal::new(value, span()) })
    }

    /// A regular expression literal: its body and flags as interned text. TypeScript gives the literal's whole text,
    /// `/body/flags`; the flags are the code points after the last `/` (a RegularExpressionBody's `/` is escaped or
    /// in a class, and RegularExpressionFlags are IdentifierPartChars), and the body those between the first and it.
    ///
    /// Builds [RegularExpressionLiteral](https://tc39.es/ecma262/#prod-RegularExpressionLiteral).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [BodyText](https://tc39.es/ecma262/#sec-static-semantics-bodytext),
    /// [FlagText](https://tc39.es/ecma262/#sec-static-semantics-flagtext) and
    /// [Evaluation (§13.2.7.3)](https://tc39.es/ecma262/#sec-regular-expression-literals-runtime-semantics-evaluation).
    fn regular_expression(&mut self, node: Node<'_>) -> Built<RegExpLiteral> {
        let text = node.unicode_text()?;
        let (body, flags) = text
            .strip_prefix(REGEXP_DELIMITER)
            .and_then(|rest| rest.rsplit_once(REGEXP_DELIMITER))
            .ok_or_else(|| node.refuse("a regular expression literal without its delimiters"))?;
        let body = self.interner.get_or_intern(body);
        let flags = self.interner.get_or_intern(flags);
        Ok(RegExpLiteral::new(body, flags, span()))
    }

    /// A template literal (untagged): its cooked strings and substitutions in order.
    ///
    /// Builds [TemplateLiteral](https://tc39.es/ecma262/#prod-TemplateLiteral),
    /// [NoSubstitutionTemplate](https://tc39.es/ecma262/#prod-NoSubstitutionTemplate),
    /// [SubstitutionTemplate](https://tc39.es/ecma262/#prod-SubstitutionTemplate),
    /// [TemplateSpans](https://tc39.es/ecma262/#prod-TemplateSpans),
    /// [TemplateMiddleList](https://tc39.es/ecma262/#prod-TemplateMiddleList),
    /// [TemplateHead](https://tc39.es/ecma262/#prod-TemplateHead),
    /// [TemplateMiddle](https://tc39.es/ecma262/#prod-TemplateMiddle) and
    /// [TemplateTail](https://tc39.es/ecma262/#prod-TemplateTail).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [SubstitutionEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-substitutionevaluation) and
    /// [Evaluation (§13.2.8.6)](https://tc39.es/ecma262/#sec-template-literals-runtime-semantics-evaluation).
    fn template_literal(&mut self, node: Node<'_>) -> Built<TemplateLiteral> {
        let mut elements = Vec::new();
        for (text, substitution) in self.template_parts(node)? {
            let cooked = text.cooked.ok_or_else(|| node.refuse("an invalid escape in an untagged template"))?;
            elements.push(TemplateElement::String(cooked));
            if let Some(expression) = substitution {
                elements.push(TemplateElement::Expr(expression));
            }
        }
        Ok(TemplateLiteral::new(elements.into(), span()))
    }

    /// A template's parts: each string (cooked and raw) with the substitution after it.
    fn template_parts(&mut self, node: Node<'_>) -> Built<Vec<(TemplateString, Option<Expression>)>> {
        if node.kind() == "NoSubstitutionTemplateLiteral" {
            return Ok(vec![(self.template_string(node)?, None)]);
        }
        let mut parts = vec![];
        let mut text = self.template_string(node.required("head")?)?;
        for span_node in node.children("templateSpans") {
            let expression = self.expression(span_node.required("expression")?)?;
            parts.push((text, Some(expression)));
            text = self.template_string(span_node.required("literal")?)?;
        }
        parts.push((text, None));
        Ok(parts)
    }

    /// One string of a template: its cooked value (none where an escape is not valid, in a tagged template) and its
    /// raw text.
    ///
    /// Builds [TemplateCharacters](https://tc39.es/ecma262/#prod-TemplateCharacters)'
    /// [TV](https://tc39.es/ecma262/#sec-static-semantics-tv) and
    /// [TRV](https://tc39.es/ecma262/#sec-static-semantics-trv) as TypeScript's scanner gives them.
    fn template_string(&mut self, node: Node<'_>) -> Built<TemplateString> {
        let cooked = node.text_scalar("text")?.map(|t| self.intern(&t));
        let raw = node.text_scalar("rawText")?.ok_or_else(|| node.refuse("a template part without its raw text"))?;
        Ok(TemplateString { cooked, raw: self.intern(&raw) })
    }

    /// A tagged template: its tag, strings and substitutions, and the site's identifier (the parser identifier of
    /// this tree with the site's number, counted as Boa's parser counts them: when the template ends).
    ///
    /// Builds [CallExpression](https://tc39.es/ecma262/#prod-CallExpression) `: CallExpression TemplateLiteral` and
    /// [MemberExpression](https://tc39.es/ecma262/#prod-MemberExpression) `: MemberExpression TemplateLiteral`.
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [TemplateStrings](https://tc39.es/ecma262/#sec-static-semantics-templatestrings) and
    /// [Evaluation (§13.3.11.1)](https://tc39.es/ecma262/#sec-tagged-templates-runtime-semantics-evaluation).
    fn tagged_template(&mut self, node: Node<'_>) -> Built<TaggedTemplate> {
        let tag = self.expression(node.required("tag")?)?;
        let parts = self.template_parts(node.required("template")?)?;
        let mut raws = vec![];
        let mut cookeds = vec![];
        let mut exprs = vec![];
        for (text, substitution) in parts {
            raws.push(text.raw);
            cookeds.push(text.cooked);
            exprs.extend(substitution);
        }
        self.templates += 1;
        let site = (u64::from(self.templates) << u32::BITS) | u64::from(self.parser_identifier);
        Ok(TaggedTemplate::new(tag, raws.into(), cookeds.into(), exprs.into(), site, span()))
    }

    /// An array literal: elements, elisions and spreads.
    ///
    /// Builds [ArrayLiteral](https://tc39.es/ecma262/#prod-ArrayLiteral),
    /// [ElementList](https://tc39.es/ecma262/#prod-ElementList),
    /// [Elision](https://tc39.es/ecma262/#prod-Elision) and
    /// [SpreadElement](https://tc39.es/ecma262/#prod-SpreadElement).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [ArrayAccumulation](https://tc39.es/ecma262/#sec-runtime-semantics-arrayaccumulation) and
    /// [Evaluation (§13.2.4.2)](https://tc39.es/ecma262/#sec-array-initializer-runtime-semantics-evaluation).
    fn array_literal(&mut self, node: Node<'_>) -> Built<ArrayLiteral> {
        let elements = node
            .children("elements")
            .map(|e| match e.production() {
                Some("Elision") => Ok(None),
                _ => self.argument(e).map(Some),
            })
            .collect::<Built<Vec<_>>>()?;
        Ok(ArrayLiteral::new(elements, false, span()))
    }

    /// An argument or array element: an expression or a spread of one.
    ///
    /// Builds [Arguments](https://tc39.es/ecma262/#prod-Arguments) and
    /// [ArgumentList](https://tc39.es/ecma262/#prod-ArgumentList).
    fn argument(&mut self, node: Node<'_>) -> Built<Expression> {
        match node.kind() {
            "SpreadElement" => Ok(Spread::new(self.expression(node.required("expression")?)?, span()).into()),
            _ => self.expression(node),
        }
    }

    /// A call's or `new`'s arguments.
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [ArgumentListEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-argumentlistevaluation).
    fn arguments(&mut self, node: Node<'_>) -> Built<Box<[Expression]>> {
        Ok(node.children("arguments").map(|a| self.argument(a)).collect::<Built<Vec<_>>>()?.into())
    }

    /// An object literal's property definitions.
    ///
    /// Builds [ObjectLiteral](https://tc39.es/ecma262/#prod-ObjectLiteral),
    /// [PropertyDefinitionList](https://tc39.es/ecma262/#prod-PropertyDefinitionList),
    /// [PropertyDefinition](https://tc39.es/ecma262/#prod-PropertyDefinition) and
    /// [CoverInitializedName](https://tc39.es/ecma262/#prod-CoverInitializedName).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.2.5.4)](https://tc39.es/ecma262/#sec-object-initializer-runtime-semantics-evaluation) and
    /// [PropertyDefinitionEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-propertydefinitionevaluation).
    fn object_literal(&mut self, node: Node<'_>) -> Built<ObjectLiteral> {
        let properties = node.children("properties").map(|p| self.property_definition(p)).collect::<Built<Vec<_>>>()?;
        Ok(ObjectLiteral::new(properties, span()))
    }

    /// One property definition of an object literal.
    fn property_definition(&mut self, node: Node<'_>) -> Built<PropertyDefinition> {
        match node.kind() {
            "PropertyAssignment" => {
                let name = self.property_name(node.required("name")?)?;
                let mut value = self.expression(node.required("initializer")?)?;
                if let Some(name) = name.literal().filter(|n| n.sym() != Sym::__PROTO__) {
                    value.set_anonymous_function_definition_name(&name);
                }
                Ok(PropertyDefinition::Property(name, value))
            }
            "ShorthandPropertyAssignment" => {
                let name = self.identifier(node.required("name")?)?;
                match node.child("objectAssignmentInitializer") {
                    None => Ok(PropertyDefinition::IdentifierReference(name)),
                    Some(init) => {
                        let mut value = self.expression(init)?;
                        value.set_anonymous_function_definition_name(&name);
                        Ok(PropertyDefinition::CoverInitializedName(name, value))
                    }
                }
            }
            "SpreadAssignment" => Ok(PropertyDefinition::SpreadObject(self.expression(node.required("expression")?)?)),
            "MethodDeclaration" | "GetAccessor" | "SetAccessor" => {
                let name = self.property_name(node.required("name")?)?;
                let kind = self.method_kind(node);
                let (parameters, body) = self.method_parts(node)?;
                Ok(PropertyDefinition::MethodDefinition(ObjectMethodDefinition::new(
                    name,
                    parameters,
                    body,
                    kind,
                    LinearPosition::default(),
                )))
            }
            _ => Err(node.refuse("not a property definition")),
        }
    }

    /// A property name: an identifier name, a string or numeric literal (a numeric key is a computed Number, as
    /// Boa's parser keeps it), or a computed name.
    ///
    /// Builds [PropertyName](https://tc39.es/ecma262/#prod-PropertyName),
    /// [LiteralPropertyName](https://tc39.es/ecma262/#prod-LiteralPropertyName) and
    /// [ComputedPropertyName](https://tc39.es/ecma262/#prod-ComputedPropertyName).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [PropName](https://tc39.es/ecma262/#sec-static-semantics-propname) and
    /// [IsComputedPropertyKey](https://tc39.es/ecma262/#sec-static-semantics-iscomputedpropertykey).
    pub(super) fn property_name(&mut self, node: Node<'_>) -> Built<PropertyName> {
        match (node.production(), node.kind()) {
            (None, "Identifier") => Ok(self.identifier(node)?.into()),
            (Some("StringLiteral"), _) => {
                Ok(boa_engine::ast::expression::Identifier::new(self.intern_text(node)?, span()).into())
            }
            (Some("NumericLiteral"), _) => Ok(Expression::from(self.numeric_literal(node)?).into()),
            (Some("ComputedPropertyName"), _) => Ok(self.expression(node.required("expression")?)?.into()),
            _ => Err(node.refuse("not a property name")),
        }
    }

    /// A private name `#x`.
    ///
    /// Builds [PrivateIdentifier](https://tc39.es/ecma262/#prod-PrivateIdentifier).
    pub(super) fn private_name(&mut self, node: Node<'_>) -> Built<PrivateName> {
        if node.kind() != "PrivateIdentifier" {
            return Err(node.refuse("not a private name"));
        }
        // TypeScript gives a private identifier's text with its `#`; Boa interns the name without it
        let text = node.unicode_text()?;
        let name =
            text.strip_prefix(PRIVATE_NAME_PREFIX).ok_or_else(|| node.refuse("a private name without its `#`"))?;
        Ok(PrivateName::new(self.interner.get_or_intern(name), span()))
    }

    /// The kind of a method: ordinary, generator, async, async generator, getter or setter.
    pub(super) fn method_kind(&self, node: Node<'_>) -> MethodDefinitionKind {
        match (node.kind(), node.production()) {
            ("GetAccessor", _) => MethodDefinitionKind::Get,
            ("SetAccessor", _) => MethodDefinitionKind::Set,
            (_, Some("GeneratorMethod")) => MethodDefinitionKind::Generator,
            (_, Some("AsyncMethod")) => MethodDefinitionKind::Async,
            (_, Some("AsyncGeneratorMethod")) => MethodDefinitionKind::AsyncGenerator,
            _ => MethodDefinitionKind::Ordinary,
        }
    }

    /// `a.b`, `a[b]`, `a.#b`, `super.b`, `super[b]`.
    ///
    /// Builds [MemberExpression](https://tc39.es/ecma262/#prod-MemberExpression) and
    /// [SuperProperty](https://tc39.es/ecma262/#prod-SuperProperty).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.3.2.1)](https://tc39.es/ecma262/#sec-property-accessors-runtime-semantics-evaluation).
    fn property_access(&mut self, node: Node<'_>) -> Built<PropertyAccess> {
        let field = self.access_field(node)?;
        let target = node.required("expression")?;
        if target.kind() == "SuperKeyword" {
            return match field {
                Field::Public(field) => Ok(SuperPropertyAccess::new(field, span()).into()),
                Field::Private(_) => Err(node.refuse("a private name of super")),
            };
        }
        let target = self.expression(target)?;
        Ok(match field {
            Field::Public(field) => SimplePropertyAccess::new(target, field).into(),
            Field::Private(name) => PrivatePropertyAccess::new(target, name, span()).into(),
        })
    }

    /// The field a property access names.
    fn access_field(&mut self, node: Node<'_>) -> Built<Field> {
        match node.kind() {
            "PropertyAccessExpression" => {
                let name = node.required("name")?;
                match name.kind() {
                    "PrivateIdentifier" => Ok(Field::Private(self.private_name(name)?)),
                    _ => Ok(Field::Public(self.identifier(name)?.into())),
                }
            }
            "ElementAccessExpression" => {
                Ok(Field::Public(self.expression(node.required("argumentExpression")?)?.into()))
            }
            _ => Err(node.refuse("not a property access")),
        }
    }

    /// `f(args)`.
    ///
    /// Builds [CallExpression](https://tc39.es/ecma262/#prod-CallExpression),
    /// [CallMemberExpression](https://tc39.es/ecma262/#prod-CallMemberExpression) and
    /// [CoverCallExpressionAndAsyncArrowHead](https://tc39.es/ecma262/#prod-CoverCallExpressionAndAsyncArrowHead).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.3.6.1)](https://tc39.es/ecma262/#sec-function-calls-runtime-semantics-evaluation).
    fn call(&mut self, node: Node<'_>) -> Built<Call> {
        let function = self.expression(node.required("expression")?)?;
        Ok(Call::new(function, self.arguments(node)?, span()))
    }

    /// `import(specifier)` and `import(specifier, options)`.
    ///
    /// Builds [ImportCall](https://tc39.es/ecma262/#prod-ImportCall).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.3.10.1)](https://tc39.es/ecma262/#sec-import-call-runtime-semantics-evaluation).
    fn import_call(&mut self, node: Node<'_>) -> Built<ImportCall> {
        let mut arguments = node.children("arguments");
        let specifier =
            self.expression(arguments.next().ok_or_else(|| node.refuse("an import() without a specifier"))?)?;
        let options = arguments.next().map(|o| self.expression(o)).transpose()?;
        Ok(ImportCall::new(specifier, options, boa_engine::ast::expression::ImportPhase::Evaluation, span()))
    }

    /// `new C(args)` and `new C`.
    ///
    /// Builds [NewExpression](https://tc39.es/ecma262/#prod-NewExpression) and
    /// [MemberExpression](https://tc39.es/ecma262/#prod-MemberExpression) `: new MemberExpression Arguments`.
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.3.5.1)](https://tc39.es/ecma262/#sec-new-operator-runtime-semantics-evaluation).
    fn new_expression(&mut self, node: Node<'_>) -> Built<New> {
        let constructor = self.expression(node.required("expression")?)?;
        Ok(New::from(Call::new(constructor, self.arguments(node)?, span())))
    }

    /// An optional chain `a?.b.c(d)?.[e]`: TypeScript nests it as member and call nodes flagged `OptionalChain`, the
    /// first of each `?.` carrying a `questionDotToken`; the chain's target is the innermost expression not in it.
    ///
    /// Builds [OptionalExpression](https://tc39.es/ecma262/#prod-OptionalExpression) and
    /// [OptionalChain](https://tc39.es/ecma262/#prod-OptionalChain).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.3.9.1)](https://tc39.es/ecma262/#sec-optional-chaining-evaluation) and
    /// [ChainEvaluation](https://tc39.es/ecma262/#sec-optional-chaining-chain-evaluation).
    fn optional_chain(&mut self, node: Node<'_>) -> Built<Expression> {
        let mut links = vec![];
        let mut current = node;
        let target = loop {
            links.push(current);
            let inner = current.required("expression")?;
            if inner.production().is_some() || !inner.has_flag("OptionalChain") {
                break inner;
            }
            current = inner;
        };
        let target = self.expression(target)?;
        let mut chain = vec![];
        for link in links.into_iter().rev() {
            let kind = match link.kind() {
                "CallExpression" => OptionalOperationKind::Call { args: self.arguments(link)? },
                _ => match self.access_field(link)? {
                    Field::Public(field) => OptionalOperationKind::SimplePropertyAccess { field },
                    Field::Private(field) => OptionalOperationKind::PrivatePropertyAccess { field },
                },
            };
            chain.push(OptionalOperation::new(kind, link.has("questionDotToken"), span()));
        }
        Ok(Optional::new(target, chain.into(), span()).into())
    }

    /// `delete`, `void`, `typeof`, `+`, `-`, `~`, `!`.
    ///
    /// Builds [UnaryExpression](https://tc39.es/ecma262/#prod-UnaryExpression).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.5.1.2)](https://tc39.es/ecma262/#sec-delete-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.5.2.1)](https://tc39.es/ecma262/#sec-void-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.5.3.1)](https://tc39.es/ecma262/#sec-typeof-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.5.4.1)](https://tc39.es/ecma262/#sec-unary-plus-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.5.5.1)](https://tc39.es/ecma262/#sec-unary-minus-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.5.6.1)](https://tc39.es/ecma262/#sec-bitwise-not-operator-runtime-semantics-evaluation) and
    /// [Evaluation (§13.5.7.1)](https://tc39.es/ecma262/#sec-logical-not-operator-runtime-semantics-evaluation).
    fn unary(&mut self, node: Node<'_>) -> Built<Unary> {
        let (op, operand) = match node.kind() {
            "DeleteExpression" => (UnaryOp::Delete, node.required("expression")?),
            "VoidExpression" => (UnaryOp::Void, node.required("expression")?),
            "TypeOfExpression" => (UnaryOp::TypeOf, node.required("expression")?),
            "PrefixUnaryExpression" => {
                let op = match node.kind_scalar("operator") {
                    Some("PlusToken") => UnaryOp::Plus,
                    Some("MinusToken") => UnaryOp::Minus,
                    Some("TildeToken") => UnaryOp::Tilde,
                    Some("ExclamationToken") => UnaryOp::Not,
                    _ => return Err(node.refuse("not a unary operator")),
                };
                (op, node.required("operand")?)
            }
            _ => return Err(node.refuse("not a unary expression")),
        };
        Ok(Unary::new(op, self.expression(operand)?, span()))
    }

    /// `++x`, `x++`, `--x`, `x--`: the target is an identifier or a property access, through parentheses.
    ///
    /// Builds [UpdateExpression](https://tc39.es/ecma262/#prod-UpdateExpression).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.4.2.1)](https://tc39.es/ecma262/#sec-postfix-increment-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.4.3.1)](https://tc39.es/ecma262/#sec-postfix-decrement-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.4.4.1)](https://tc39.es/ecma262/#sec-prefix-increment-operator-runtime-semantics-evaluation) and
    /// [Evaluation (§13.4.5.1)](https://tc39.es/ecma262/#sec-prefix-decrement-operator-runtime-semantics-evaluation).
    fn update(&mut self, node: Node<'_>) -> Built<Update> {
        let prefix = node.kind() == "PrefixUnaryExpression";
        let op = match (node.kind_scalar("operator"), prefix) {
            (Some("PlusPlusToken"), true) => UpdateOp::IncrementPre,
            (Some("PlusPlusToken"), false) => UpdateOp::IncrementPost,
            (Some("MinusMinusToken"), true) => UpdateOp::DecrementPre,
            (Some("MinusMinusToken"), false) => UpdateOp::DecrementPost,
            _ => return Err(node.refuse("not an update operator")),
        };
        let operand = node.required("operand")?;
        let target = match self.expression(operand)?.flatten() {
            Expression::Identifier(ident) => UpdateTarget::Identifier(*ident),
            Expression::PropertyAccess(access) => UpdateTarget::PropertyAccess(access.clone()),
            _ => return Err(operand.refuse("not a simple assignment target")),
        };
        Ok(Update::new(op, target, span()))
    }

    /// `a = b` and the compound assignments: the target of `=` may be an object or array literal, which Boa's
    /// `to_pattern` refines to an assignment pattern; an anonymous function assigned to an identifier is named as
    /// NamedEvaluation names it (for `=`, `&&=`, `||=` and `??=`).
    ///
    /// Builds [AssignmentExpression](https://tc39.es/ecma262/#prod-AssignmentExpression),
    /// [AssignmentOperator](https://tc39.es/ecma262/#prod-AssignmentOperator),
    /// [AssignmentPattern](https://tc39.es/ecma262/#prod-AssignmentPattern),
    /// [ObjectAssignmentPattern](https://tc39.es/ecma262/#prod-ObjectAssignmentPattern),
    /// [ArrayAssignmentPattern](https://tc39.es/ecma262/#prod-ArrayAssignmentPattern),
    /// [AssignmentRestProperty](https://tc39.es/ecma262/#prod-AssignmentRestProperty),
    /// [AssignmentPropertyList](https://tc39.es/ecma262/#prod-AssignmentPropertyList),
    /// [AssignmentElementList](https://tc39.es/ecma262/#prod-AssignmentElementList),
    /// [AssignmentElisionElement](https://tc39.es/ecma262/#prod-AssignmentElisionElement),
    /// [AssignmentProperty](https://tc39.es/ecma262/#prod-AssignmentProperty),
    /// [AssignmentElement](https://tc39.es/ecma262/#prod-AssignmentElement),
    /// [AssignmentRestElement](https://tc39.es/ecma262/#prod-AssignmentRestElement) and
    /// [DestructuringAssignmentTarget](https://tc39.es/ecma262/#prod-DestructuringAssignmentTarget).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.15.2)](https://tc39.es/ecma262/#sec-assignment-operators-runtime-semantics-evaluation),
    /// [IsIdentifierRef](https://tc39.es/ecma262/#sec-static-semantics-isidentifierref),
    /// [DestructuringAssignmentEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-destructuringassignmentevaluation),
    /// [PropertyDestructuringAssignmentEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-propertydestructuringassignmentevaluation),
    /// [RestDestructuringAssignmentEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-restdestructuringassignmentevaluation),
    /// [IteratorDestructuringAssignmentEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-iteratordestructuringassignmentevaluation) and
    /// [KeyedDestructuringAssignmentEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-keyeddestructuringassignmentevaluation).
    fn assignment(&mut self, node: Node<'_>) -> Built<Expression> {
        let operator = node.required("operatorToken")?;
        let op = match operator.kind() {
            "EqualsToken" => AssignOp::Assign,
            "PlusEqualsToken" => AssignOp::Add,
            "MinusEqualsToken" => AssignOp::Sub,
            "AsteriskEqualsToken" => AssignOp::Mul,
            "SlashEqualsToken" => AssignOp::Div,
            "PercentEqualsToken" => AssignOp::Mod,
            "AsteriskAsteriskEqualsToken" => AssignOp::Exp,
            "AmpersandEqualsToken" => AssignOp::And,
            "BarEqualsToken" => AssignOp::Or,
            "CaretEqualsToken" => AssignOp::Xor,
            "LessThanLessThanEqualsToken" => AssignOp::Shl,
            "GreaterThanGreaterThanEqualsToken" => AssignOp::Shr,
            "GreaterThanGreaterThanGreaterThanEqualsToken" => AssignOp::Ushr,
            "AmpersandAmpersandEqualsToken" => AssignOp::BoolAnd,
            "BarBarEqualsToken" => AssignOp::BoolOr,
            "QuestionQuestionEqualsToken" => AssignOp::Coalesce,
            _ => return Err(operator.refuse("not an assignment operator")),
        };
        let left = node.required("left")?;
        let lhs = self.expression(left)?;
        let target = match op {
            AssignOp::Assign => AssignTarget::from_expression(&lhs, self.strict),
            _ => AssignTarget::from_expression_simple(&lhs, self.strict),
        }
        .ok_or_else(|| left.refuse("not an assignment target"))?;
        let mut rhs = self.expression(node.required("right")?)?;
        let named = matches!(op, AssignOp::Assign | AssignOp::BoolAnd | AssignOp::BoolOr | AssignOp::Coalesce);
        match (&lhs, &target) {
            (Expression::Identifier(ident), _) if op == AssignOp::Assign => {
                rhs.set_anonymous_function_definition_name(ident)
            }
            (_, AssignTarget::Identifier(ident)) if named && op != AssignOp::Assign => {
                rhs.set_anonymous_function_definition_name(ident)
            }
            _ => {}
        }
        Ok(Assign::new(op, target, rhs).into())
    }

    /// The binary operators: arithmetic, shifts, relations (`#x in o` included), equality, bitwise, logical,
    /// coalescing and the comma.
    ///
    /// Builds [ExponentiationExpression](https://tc39.es/ecma262/#prod-ExponentiationExpression),
    /// [MultiplicativeExpression](https://tc39.es/ecma262/#prod-MultiplicativeExpression),
    /// [MultiplicativeOperator](https://tc39.es/ecma262/#prod-MultiplicativeOperator),
    /// [AdditiveExpression](https://tc39.es/ecma262/#prod-AdditiveExpression),
    /// [ShiftExpression](https://tc39.es/ecma262/#prod-ShiftExpression),
    /// [RelationalExpression](https://tc39.es/ecma262/#prod-RelationalExpression),
    /// [EqualityExpression](https://tc39.es/ecma262/#prod-EqualityExpression),
    /// [BitwiseANDExpression](https://tc39.es/ecma262/#prod-BitwiseANDExpression),
    /// [BitwiseXORExpression](https://tc39.es/ecma262/#prod-BitwiseXORExpression),
    /// [BitwiseORExpression](https://tc39.es/ecma262/#prod-BitwiseORExpression),
    /// [LogicalANDExpression](https://tc39.es/ecma262/#prod-LogicalANDExpression),
    /// [LogicalORExpression](https://tc39.es/ecma262/#prod-LogicalORExpression),
    /// [CoalesceExpression](https://tc39.es/ecma262/#prod-CoalesceExpression) and
    /// [CoalesceExpressionHead](https://tc39.es/ecma262/#prod-CoalesceExpressionHead).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [Evaluation (§13.6.1)](https://tc39.es/ecma262/#sec-exp-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.7.1)](https://tc39.es/ecma262/#sec-multiplicative-operators-runtime-semantics-evaluation),
    /// [Evaluation (§13.8.1.1)](https://tc39.es/ecma262/#sec-addition-operator-plus-runtime-semantics-evaluation),
    /// [Evaluation (§13.8.2.1)](https://tc39.es/ecma262/#sec-subtraction-operator-minus-runtime-semantics-evaluation),
    /// [Evaluation (§13.9.1.1)](https://tc39.es/ecma262/#sec-left-shift-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.9.2.1)](https://tc39.es/ecma262/#sec-signed-right-shift-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.9.3.1)](https://tc39.es/ecma262/#sec-unsigned-right-shift-operator-runtime-semantics-evaluation),
    /// [Evaluation (§13.11.1)](https://tc39.es/ecma262/#sec-equality-operators-runtime-semantics-evaluation),
    /// [Evaluation (§13.12.1)](https://tc39.es/ecma262/#sec-binary-bitwise-operators-runtime-semantics-evaluation),
    /// [Evaluation (§13.13.1)](https://tc39.es/ecma262/#sec-binary-logical-operators-runtime-semantics-evaluation) and
    /// [Evaluation (§13.16.1)](https://tc39.es/ecma262/#sec-comma-operator-runtime-semantics-evaluation).
    fn binary(&mut self, node: Node<'_>) -> Built<Expression> {
        let operator = node.required("operatorToken")?;
        let op: BinaryOp = match operator.kind() {
            "CommaToken" => BinaryOp::Comma,
            "PlusToken" => ArithmeticOp::Add.into(),
            "MinusToken" => ArithmeticOp::Sub.into(),
            "AsteriskToken" => ArithmeticOp::Mul.into(),
            "SlashToken" => ArithmeticOp::Div.into(),
            "PercentToken" => ArithmeticOp::Mod.into(),
            "AsteriskAsteriskToken" => ArithmeticOp::Exp.into(),
            "AmpersandToken" => BitwiseOp::And.into(),
            "BarToken" => BitwiseOp::Or.into(),
            "CaretToken" => BitwiseOp::Xor.into(),
            "LessThanLessThanToken" => BitwiseOp::Shl.into(),
            "GreaterThanGreaterThanToken" => BitwiseOp::Shr.into(),
            "GreaterThanGreaterThanGreaterThanToken" => BitwiseOp::UShr.into(),
            "EqualsEqualsToken" => RelationalOp::Equal.into(),
            "ExclamationEqualsToken" => RelationalOp::NotEqual.into(),
            "EqualsEqualsEqualsToken" => RelationalOp::StrictEqual.into(),
            "ExclamationEqualsEqualsToken" => RelationalOp::StrictNotEqual.into(),
            "GreaterThanToken" => RelationalOp::GreaterThan.into(),
            "GreaterThanEqualsToken" => RelationalOp::GreaterThanOrEqual.into(),
            "LessThanToken" => RelationalOp::LessThan.into(),
            "LessThanEqualsToken" => RelationalOp::LessThanOrEqual.into(),
            "InKeyword" => RelationalOp::In.into(),
            "InstanceOfKeyword" => RelationalOp::InstanceOf.into(),
            "AmpersandAmpersandToken" => LogicalOp::And.into(),
            "BarBarToken" => LogicalOp::Or.into(),
            "QuestionQuestionToken" => LogicalOp::Coalesce.into(),
            _ => return Err(operator.refuse("not a binary operator")),
        };
        let left = node.required("left")?;
        let rhs = self.expression(node.required("right")?)?;
        if left.kind() == "PrivateIdentifier" {
            return Ok(BinaryInPrivate::new(self.private_name(left)?, rhs).into());
        }
        Ok(Binary::new(op, self.expression(left)?, rhs).into())
    }

    /// A method's parameters and body (an object literal's or a class's method, getter or setter).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [SpecialMethod](https://tc39.es/ecma262/#sec-static-semantics-specialmethod),
    /// [DefineMethod](https://tc39.es/ecma262/#sec-runtime-semantics-definemethod) and
    /// [MethodDefinitionEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-methoddefinitionevaluation).
    pub(super) fn method_parts(
        &mut self,
        node: Node<'_>,
    ) -> Built<(FormalParameterList, boa_engine::ast::function::FunctionBody)> {
        let parameters = self.formal_parameters(node)?;
        let body = self.function_body(node.required("body")?)?;
        Ok((parameters, body))
    }
}

/// A template string: its cooked value, if valid, and its raw text.
struct TemplateString {
    cooked: Option<Sym>,
    raw: Sym,
}

/// The field a property access names.
enum Field {
    Public(PropertyAccessField),
    Private(PrivateName),
}

/// The suffix of a BigInt literal (§12.9.3, BigIntLiteralSuffix).
const BIGINT_SUFFIX: char = 'n';
/// The delimiter of a regular expression literal (§12.9.5).
const REGEXP_DELIMITER: char = '/';
/// The first code point of a private name (§12.7, PrivateIdentifier).
const PRIVATE_NAME_PREFIX: char = '#';
