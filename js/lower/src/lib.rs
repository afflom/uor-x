//! The JS lowering's runtime (docs/js-lowering.md, docs/completeness.md C7): a program's C6 intake
//! (js/frontend/intake.mjs, TypeScript's ES2025 output as a JSON AST) built into Boa's AST by one builder per
//! ECMA-262 production ([`build`]), analysed by Boa's own scope analysis, and evaluated by Boa. Boa's parser never
//! runs; ECMA-262's semantics are Boa's.
//!
//! [`observe`] runs a corpus program as js/harness/node-run.mjs runs it in node (the program, then the observer, in
//! one strict script whose jobs run when it ends) and gives the observer's string, `__result`.

pub mod build;
pub mod compile;
pub mod host;
pub mod intake;
pub mod modules;

use boa_engine::{Context, JsError, JsValue, Script, js_string};

use crate::build::Builder;
use crate::intake::{Intake, Refusal};

/// Why a program gives no outcome: the intake refused it, or Boa threw while running it outside the observer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// C6 refused a construct, or a builder could not build a node.
    Refused(String),
    /// Boa threw (a scope analysis error, or a throw the observer did not catch), with the thrown value's string.
    Threw(String),
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(why) => write!(f, "refused: {why}"),
            Self::Threw(what) => write!(f, "threw: {what}"),
        }
    }
}

impl From<Refusal> for Failure {
    fn from(refusal: Refusal) -> Self {
        Self::Refused(refusal.to_string())
    }
}

/// The global the observer writes a program's outcome to (js/prelude/observe.js).
const RESULT: &str = "__result";

/// The script of an intake whose one module is a script: C6's refusals, or the script built and given to Boa.
///
/// # Errors
///
/// A refusal of C6 or of a builder, or Boa's scope analysis error.
pub fn script(intake: &Intake, context: &mut Context) -> Result<Script, Failure> {
    if let Some((module, kind, reason)) = intake.refusals().next() {
        return Err(Failure::Refused(format!("{module}: {kind}: {reason}")));
    }
    let mut modules = intake.modules();
    let (Some(module), None) = (modules.next(), modules.next()) else {
        return Err(Failure::Refused("a script is an intake of one module".into()));
    };
    let identifier = context.next_parser_identifier();
    let ast = Builder::new(context.interner_mut(), identifier).script(module.ast())?;
    Script::from_ast(ast, None, context).map_err(|e| Failure::Threw(shown(e, context)))
}

/// Run the script of `intake` (a corpus program followed by the observer) in a fresh realm for `request`, drain the
/// job queue, and give the observer's string (the global `__result`, converted by ToString) as its UTF-16 code units.
///
/// # Errors
///
/// The intake's refusal, or what the script threw outside the observer.
pub fn observe(intake_json: &str, request: host::Request) -> Result<Vec<u16>, Failure> {
    observe_threaded(intake_json, request, None)
}

/// [`observe`] with `threaded`'s code blocks run in place of the interpreter's dispatch where it has them
/// (docs/js-lowering.md step 3); `None` is [`observe`].
///
/// # Errors
///
/// The intake's refusal, or what the script threw outside the observer.
pub fn observe_threaded(
    intake_json: &str,
    request: host::Request,
    threaded: Option<std::rc::Rc<boa_engine::vm::threaded::Threaded>>,
) -> Result<Vec<u16>, Failure> {
    let intake = Intake::parse(intake_json)?;
    let mut context = host::context(request).map_err(|e| Failure::Threw(e.to_string()))?;
    context.set_threaded(threaded);
    let script = script(&intake, &mut context)?;
    observed(&script, &mut context)
}

/// Run `script` in `context`, drain the job queue, and give the observer's string as its UTF-16 code units.
///
/// # Errors
///
/// What the script threw outside the observer.
pub fn observed(script: &Script, context: &mut Context) -> Result<Vec<u16>, Failure> {
    script.evaluate(context).map_err(|e| Failure::Threw(shown(e, context)))?;
    context.run_jobs().map_err(|e| Failure::Threw(shown(e, context)))?;
    let result =
        context.global_object().get(js_string!(RESULT), context).map_err(|e| Failure::Threw(shown(e, context)))?;
    result.to_string(context).map(|s| s.to_vec()).map_err(|e| Failure::Threw(shown(e, context)))
}

/// ToString of `value`, or the string of what it threw.
fn string(value: &JsValue, context: &mut Context) -> Result<String, String> {
    value.to_string(context).map(|s| s.to_std_string_escaped()).map_err(|e| e.to_string())
}

/// The string of a thrown value.
pub(crate) fn shown(error: JsError, context: &mut Context) -> String {
    match error.into_opaque(context) {
        Ok(thrown) => string(&thrown, context).unwrap_or_else(|e| e),
        Err(e) => e.to_string(),
    }
}
