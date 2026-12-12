//! Binding patterns (ECMA-262 §14.3.3). Assignment patterns are built as the array and object literals they cover
//! and refined by Boa's own `to_pattern`, as Boa's parser does.

use boa_engine::ast::declaration::Binding;
use boa_engine::ast::pattern::{ArrayPattern, ArrayPatternElement, ObjectPattern, ObjectPatternElement, Pattern};
use boa_engine::ast::property::PropertyName;

use super::{Builder, span};
use crate::intake::{Built, Node};

impl Builder<'_> {
    /// A binding: an identifier or a binding pattern.
    ///
    /// Builds [BindingIdentifier](https://tc39.es/ecma262/#prod-BindingIdentifier) and
    /// [BindingPattern](https://tc39.es/ecma262/#prod-BindingPattern).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [BindingInitialization](https://tc39.es/ecma262/#sec-runtime-semantics-bindinginitialization).
    pub(super) fn binding(&mut self, node: Node<'_>) -> Built<Binding> {
        match node.production() {
            Some("ObjectBindingPattern" | "ArrayBindingPattern") => Ok(Binding::Pattern(self.binding_pattern(node)?)),
            _ => Ok(Binding::Identifier(self.identifier(node)?)),
        }
    }

    /// An object or array binding pattern.
    ///
    /// Builds [ObjectBindingPattern](https://tc39.es/ecma262/#prod-ObjectBindingPattern),
    /// [BindingPropertyList](https://tc39.es/ecma262/#prod-BindingPropertyList),
    /// [BindingProperty](https://tc39.es/ecma262/#prod-BindingProperty),
    /// [BindingRestProperty](https://tc39.es/ecma262/#prod-BindingRestProperty),
    /// [ArrayBindingPattern](https://tc39.es/ecma262/#prod-ArrayBindingPattern),
    /// [BindingElementList](https://tc39.es/ecma262/#prod-BindingElementList),
    /// [BindingElisionElement](https://tc39.es/ecma262/#prod-BindingElisionElement),
    /// [BindingElement](https://tc39.es/ecma262/#prod-BindingElement),
    /// [SingleNameBinding](https://tc39.es/ecma262/#prod-SingleNameBinding) and
    /// [BindingRestElement](https://tc39.es/ecma262/#prod-BindingRestElement).
    ///
    /// On what it builds, Boa (`boa_ast`'s scope analysis and the `ByteCompiler`) implements
    /// [IteratorBindingInitialization](https://tc39.es/ecma262/#sec-runtime-semantics-iteratorbindinginitialization),
    /// [PropertyBindingInitialization](https://tc39.es/ecma262/#sec-destructuring-binding-patterns-runtime-semantics-propertybindinginitialization),
    /// [RestBindingInitialization](https://tc39.es/ecma262/#sec-destructuring-binding-patterns-runtime-semantics-restbindinginitialization) and
    /// [KeyedBindingInitialization](https://tc39.es/ecma262/#sec-runtime-semantics-keyedbindinginitialization).
    pub(super) fn binding_pattern(&mut self, node: Node<'_>) -> Built<Pattern> {
        match node.production() {
            Some("ObjectBindingPattern") => {
                let elements =
                    node.children("elements").map(|e| self.object_binding_element(e)).collect::<Built<Vec<_>>>()?;
                Ok(ObjectPattern::new(elements.into(), span()).into())
            }
            Some("ArrayBindingPattern") => {
                let elements =
                    node.children("elements").map(|e| self.array_binding_element(e)).collect::<Built<Vec<_>>>()?;
                Ok(ArrayPattern::new(elements.into(), span()).into())
            }
            _ => Err(node.refuse("not a binding pattern")),
        }
    }

    /// One property of an object binding pattern: `name`, `key: binding` (with a default), or `...rest`.
    fn object_binding_element(&mut self, element: Node<'_>) -> Built<ObjectPatternElement> {
        let target = element.required("name")?;
        if element.production() == Some("BindingRestProperty") {
            return Ok(ObjectPatternElement::RestProperty { ident: self.identifier(target)? });
        }
        let name = match element.child("propertyName") {
            Some(key) => self.property_name(key)?,
            None => PropertyName::Literal(self.identifier(target)?),
        };
        let mut default_init = element.child("initializer").map(|i| self.expression(i)).transpose()?;
        match self.binding(target)? {
            Binding::Identifier(ident) => {
                if let Some(init) = &mut default_init {
                    init.set_anonymous_function_definition_name(&ident);
                }
                Ok(ObjectPatternElement::SingleName { name, ident, default_init })
            }
            Binding::Pattern(pattern) => Ok(ObjectPatternElement::Pattern { name, pattern, default_init }),
        }
    }

    /// One element of an array binding pattern: an elision, a binding with a default, or `...rest`.
    fn array_binding_element(&mut self, element: Node<'_>) -> Built<ArrayPatternElement> {
        if element.production() == Some("Elision") {
            return Ok(ArrayPatternElement::Elision);
        }
        let target = self.binding(element.required("name")?)?;
        if element.production() == Some("BindingRestElement") {
            return Ok(match target {
                Binding::Identifier(ident) => ArrayPatternElement::SingleNameRest { ident },
                Binding::Pattern(pattern) => ArrayPatternElement::PatternRest { pattern },
            });
        }
        let mut default_init = element.child("initializer").map(|i| self.expression(i)).transpose()?;
        Ok(match target {
            Binding::Identifier(ident) => {
                if let Some(init) = &mut default_init {
                    init.set_anonymous_function_definition_name(&ident);
                }
                ArrayPatternElement::SingleName { ident, default_init }
            }
            Binding::Pattern(pattern) => ArrayPatternElement::Pattern { pattern, default_init },
        })
    }
}
