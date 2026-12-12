//! A program of modules (docs/completeness.md C9), run as its reference runs it (js/harness/node-modules.mjs):
//! the entry module required by the observer's `main`, every module loaded by node's rules for CommonJS (a cache by
//! module, cycles seeing a module's exports as they stand, a module whose body throws not kept), and ES modules by
//! ECMA-262's own module semantics in Boa (`Module::from_ast`, linked and evaluated by Boa).
//!
//! The intake (js/frontend/intake.mjs) has resolved every specifier a program names to a module of the intake, so
//! loading is a lookup: [`Graph`] holds each module built (an ES module as Boa's module record, a CommonJS module
//! as the script of its wrapper function), and answers Boa's `HostLoadImportedModule` (its [`ModuleLoader`]) and
//! each module's `require` from the module's own resolved specifiers.
//!
//! Between the two formats, as TypeScript's CommonJS emit (the reference) has them meet: a CommonJS module imported
//! by an ES module is a synthetic module whose exports are its `module.exports` (as `default`) and that object's own
//! properties, read when it is first imported (so its body runs when the importer is loaded, before the importer's
//! own body, as the emitted `require` at the importer's top runs it); an ES module required is its namespace
//! object, after Boa has linked and evaluated it.

use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;

use boa_engine::builtins::promise::PromiseState;
use boa_engine::module::{ModuleLoader, ModuleRequest, Referrer, SyntheticModuleInitializer};
use boa_engine::object::ObjectInitializer;
use boa_engine::property::{Attribute, PropertyKey};
use boa_engine::{
    Context, JsError, JsNativeError, JsObject, JsResult, JsString, JsValue, Module, NativeFunction, Script, js_string,
};

use crate::build::{Builder, REQUIRE};
use crate::intake::Intake;
use crate::{Failure, host, observed, shown};

/// The specifier of the host module whose default export is the importing module's `require`
/// ([`Builder::module_requiring`]). The intake resolves every specifier of the program, so this one names no module
/// of it.
pub const REQUIRE_SPECIFIER: &str = "uorx:require";
/// The format of a module with ES module syntax (js/frontend/intake.mjs).
const ES_MODULE: &str = "module";
/// The format of a module without it, reached by a specifier.
const COMMONJS: &str = "commonjs";
/// The specifier kind of a `require` call.
const REQUIRE_KIND: &str = "require";
/// The property of a CommonJS module object that holds its exports.
const EXPORTS: &str = "exports";
/// The export of a synthetic module that is a CommonJS module's `module.exports`.
const DEFAULT: &str = "default";
/// The separator of a module name's path segments.
const SEPARATOR: char = '/';

/// A specifier of a module: its kind, the specifier (none when not a literal) and the module it resolves to.
type Specifier = (String, Option<String>, Option<String>);

/// A module built: an ES module record, or a CommonJS module's wrapper script.
enum Unit {
    Es(Module),
    CommonJs(Script),
}

/// The modules of a program, built, and the state of loading them.
pub struct Graph {
    /// Each module's specifiers: (kind, specifier, resolved module name).
    specifiers: HashMap<String, Vec<Specifier>>,
    units: HashMap<String, Unit>,
    /// Each CommonJS module's wrapper function, once its script has run.
    wrappers: RefCell<HashMap<String, JsObject>>,
    /// node's require cache: each CommonJS module object being or done loading.
    cache: RefCell<HashMap<String, JsObject>>,
}

/// Boa's module loader for a context running a [`Graph`]: the graph, built once the context exists.
#[derive(Default)]
pub struct Loader {
    graph: OnceCell<Graph>,
}

impl Graph {
    /// Every module of `intake` built in `context`: C6's refusals, a non-literal specifier (it names no module the
    /// compiler resolves) or a builder's refusal refuse the program.
    fn build(intake: &Intake, context: &mut Context) -> Result<Self, Failure> {
        if let Some((module, kind, reason)) = intake.refusals().next() {
            return Err(Failure::Refused(format!("{module}: {kind}: {reason}")));
        }
        let mut specifiers = HashMap::new();
        let mut units = HashMap::new();
        for module in intake.modules() {
            let names: Vec<_> = module
                .specifiers()
                .map(|(kind, specifier, resolved)| {
                    (kind.to_owned(), specifier.map(str::to_owned), resolved.map(str::to_owned))
                })
                .collect();
            if let Some((kind, ..)) = names.iter().find(|(_, specifier, _)| specifier.is_none()) {
                return Err(Failure::Refused(format!(
                    "{}: a {kind} of a non-literal names no module the compiler resolves",
                    module.name()
                )));
            }
            let identifier = context.next_parser_identifier();
            let mut builder = Builder::new(context.interner_mut(), identifier);
            let unit = match module.format() {
                ES_MODULE => {
                    let requires = names.iter().any(|(kind, ..)| kind == REQUIRE_KIND);
                    let ast = if requires {
                        builder.module_requiring(module.ast(), REQUIRE_SPECIFIER)?
                    } else {
                        builder.module(module.ast())?
                    };
                    let path = Some(PathBuf::from(module.name()));
                    Unit::Es(Module::from_ast(ast, path, None, context).map_err(|e| Failure::Threw(shown(e, context)))?)
                }
                COMMONJS => {
                    let ast = builder.commonjs(module.ast())?;
                    Unit::CommonJs(Script::from_ast(ast, None, context).map_err(|e| Failure::Threw(shown(e, context)))?)
                }
                format => return Err(Failure::Refused(format!("{}: a module of format {format}", module.name()))),
            };
            specifiers.insert(module.name().to_owned(), names);
            units.insert(module.name().to_owned(), unit);
        }
        Ok(Self { specifiers, units, wrappers: RefCell::default(), cache: RefCell::default() })
    }

    /// The module `referrer` names by `specifier` with a specifier of one of `kinds`.
    fn resolve(&self, referrer: &str, specifier: &str, kinds: &[&str]) -> JsResult<&str> {
        self.specifiers
            .get(referrer)
            .into_iter()
            .flatten()
            .find(|(kind, named, _)| kinds.contains(&kind.as_str()) && named.as_deref() == Some(specifier))
            .and_then(|(_, _, resolved)| resolved.as_deref())
            .ok_or_else(|| {
                JsNativeError::typ().with_message(format!("Cannot find module '{specifier}' from '{referrer}'")).into()
            })
    }

    fn unit(&self, name: &str) -> JsResult<&Unit> {
        self.units
            .get(name)
            .ok_or_else(|| JsNativeError::typ().with_message(format!("no module {name} in the program")).into())
    }

    /// What `require` of module `name` gives: a CommonJS module's `module.exports` (running its body the first
    /// time, and again after a body that threw), an ES module's namespace.
    fn require(&self, name: &str, context: &mut Context) -> JsResult<JsValue> {
        match self.unit(name)? {
            Unit::Es(module) => {
                let promise = module.load_link_evaluate(context);
                context.run_jobs()?;
                match promise.state() {
                    PromiseState::Fulfilled(_) => Ok(module.namespace(context).into()),
                    PromiseState::Rejected(reason) => Err(JsError::from_opaque(reason)),
                    PromiseState::Pending => Err(JsNativeError::typ()
                        .with_message(format!("{name} is still evaluating (a top-level await)"))
                        .into()),
                }
            }
            Unit::CommonJs(script) => {
                let cached = self.cache.borrow().get(name).cloned();
                if let Some(module) = cached {
                    return module.get(js_string!(EXPORTS), context);
                }
                let wrapper = self.wrapper(name, script, context)?;
                let exports = JsObject::with_object_proto(context.intrinsics());
                let module = ObjectInitializer::new(context)
                    .property(js_string!(EXPORTS), exports.clone(), Attribute::all())
                    .build();
                self.cache.borrow_mut().insert(name.to_owned(), module.clone());
                let directory = name.rsplit_once(SEPARATOR).map_or("", |(directory, _)| directory);
                let arguments = [
                    exports.clone().into(),
                    require_function(name, context).into(),
                    module.clone().into(),
                    JsString::from(name).into(),
                    JsString::from(directory).into(),
                ];
                if let Err(error) = wrapper.call(&exports.into(), &arguments, context) {
                    self.cache.borrow_mut().remove(name);
                    return Err(error);
                }
                module.get(js_string!(EXPORTS), context)
            }
        }
    }

    /// The wrapper function of CommonJS module `name`, its script run the first time.
    fn wrapper(&self, name: &str, script: &Script, context: &mut Context) -> JsResult<JsObject> {
        if let Some(wrapper) = self.wrappers.borrow().get(name) {
            return Ok(wrapper.clone());
        }
        let wrapper = script
            .evaluate(context)?
            .as_object()
            .ok_or_else(|| JsNativeError::typ().with_message(format!("{name}'s wrapper is not a function")))?
            .clone();
        self.wrappers.borrow_mut().insert(name.to_owned(), wrapper.clone());
        Ok(wrapper)
    }

    /// The module an ES module `referrer` imports by `specifier`.
    fn import(&self, referrer: &str, specifier: &str, context: &mut Context) -> JsResult<Module> {
        if specifier == REQUIRE_SPECIFIER {
            let require = require_function(referrer, context);
            return Ok(Module::from_value_as_default(require.into(), context));
        }
        let name = self.resolve(referrer, specifier, &["import", "export", "import()"])?;
        match self.unit(name)? {
            Unit::Es(module) => Ok(module.clone()),
            Unit::CommonJs(_) => {
                let exports = self.require(name, context)?;
                let mut names = vec![js_string!(DEFAULT)];
                if let Some(object) = exports.as_object() {
                    for key in object.own_property_keys(context)? {
                        if let PropertyKey::String(key) = key
                            && key != js_string!(DEFAULT)
                        {
                            names.push(key);
                        }
                    }
                }
                let initializer = SyntheticModuleInitializer::from_copy_closure_with_captures(
                    |module, (exports, names): &(JsValue, Vec<JsString>), context| {
                        for name in names {
                            let value = match (name == &js_string!(DEFAULT), exports.as_object()) {
                                (true, _) | (false, None) => exports.clone(),
                                (false, Some(object)) => object.get(name.clone(), context)?,
                            };
                            module.set_export(name, value)?;
                        }
                        Ok(())
                    },
                    (exports, names.clone()),
                );
                Ok(Module::synthetic(&names, initializer, Some(PathBuf::from(name)), None, context))
            }
        }
    }
}

/// The `require` of module `referrer` (node's `module.require`): it loads the module its argument names, as the
/// referrer's own resolved `require` specifiers name it.
fn require_function(referrer: &str, context: &mut Context) -> JsObject {
    let function = NativeFunction::from_copy_closure_with_captures(
        |_, arguments, referrer: &JsString, context| {
            let specifier = arguments.first().cloned().unwrap_or_default().to_string(context)?;
            let loader = loader_of(context)?;
            let graph = loader.graph()?;
            let referrer = referrer.to_std_string_escaped();
            let name = graph.resolve(&referrer, &specifier.to_std_string_escaped(), &[REQUIRE_KIND])?.to_owned();
            graph.require(&name, context)
        },
        JsString::from(referrer),
    );
    boa_engine::object::FunctionObjectBuilder::new(context.realm(), function)
        .name(js_string!(REQUIRE))
        .length(1)
        .build()
        .into()
}

/// The context's [`Loader`].
fn loader_of(context: &Context) -> JsResult<Rc<Loader>> {
    context
        .downcast_module_loader::<Loader>()
        .ok_or_else(|| JsNativeError::typ().with_message("the context runs no program of modules").into())
}

impl Loader {
    fn graph(&self) -> JsResult<&Graph> {
        self.graph.get().ok_or_else(|| JsNativeError::typ().with_message("the program is not built").into())
    }
}

impl ModuleLoader for Loader {
    async fn load_imported_module(
        self: Rc<Self>,
        referrer: Referrer,
        request: ModuleRequest,
        context: &RefCell<&mut Context>,
    ) -> JsResult<Module> {
        let Referrer::Module(module) = referrer else {
            return Err(JsNativeError::typ().with_message("only a module of the program imports").into());
        };
        let referrer = module.path().map(|path| path.to_string_lossy().into_owned()).unwrap_or_default();
        let specifier = request.specifier().to_std_string_escaped();
        self.graph()?.import(&referrer, &specifier, &mut context.borrow_mut())
    }
}

/// Run a program of modules as js/harness/node-modules.mjs runs it in node: `program` is the intake of its entry
/// and every module it reaches, `entry` the intake of the observer's script, whose `main` requires the entry module
/// by its name through the global `require`. Gives the observer's string as its UTF-16 code units.
///
/// # Errors
///
/// A refusal of the program, or what the observer's script threw outside the observer.
pub fn observe(program: &str, entry: &str, request: host::Request) -> Result<Vec<u16>, Failure> {
    let program = Intake::parse(program)?;
    let entry = Intake::parse(entry)?;
    let loader = Rc::new(Loader::default());
    let mut context = host::context_with_loader(request, loader.clone()).map_err(|e| Failure::Threw(e.to_string()))?;
    let graph = Graph::build(&program, &mut context)?;
    if loader.graph.set(graph).is_err() {
        return Err(Failure::Threw("the program was built twice".into()));
    }
    let global = NativeFunction::from_fn_ptr(|_, arguments, context| {
        let name = arguments.first().cloned().unwrap_or_default().to_string(context)?.to_std_string_escaped();
        loader_of(context)?.graph()?.require(&name, context)
    });
    context
        .register_global_callable(js_string!(REQUIRE), 1, global)
        .map_err(|e| Failure::Threw(shown(e, &mut context)))?;
    let script = crate::script(&entry, &mut context)?;
    observed(&script, &mut context)
}
