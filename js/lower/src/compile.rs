//! The compile-time half of docs/js-lowering.md step 3: a program's built AST compiled by Boa's own `ByteCompiler`
//! (`Script::codeblock`, natively), and each code block read as the plan threaded code is emitted from: its
//! instructions (address, the address after, opcode, operands), its exception handlers and the code blocks of the
//! functions it creates.
//!
//! The compiler is deterministic, so the kernel's own compile of the same tree (lowered Boa) gives the same code
//! blocks; the agreement guard compares the two. [`plan`] of one intake in two fresh realms giving equal plans is the
//! native half of that check (tests/compiled.rs).

use boa_engine::vm::{CodeBlock, HandlerPlan, InstructionPlan};

use crate::intake::Intake;
use crate::{Failure, host, script, shown};

/// One code block's plan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockPlan {
    /// The function's name (empty for the script and anonymous functions).
    pub name: String,
    /// The bytecode: the key threaded code finds the block's compiled function by.
    pub bytecode: Vec<u8>,
    pub instructions: Vec<InstructionPlan>,
    pub handlers: Vec<HandlerPlan>,
    /// The plans (indices into the program's list) of the functions this block creates, in constant order.
    pub functions: Vec<usize>,
}

/// The code blocks of the script of `intake`, compiled in a fresh realm for `request`: the script's first, then
/// each function's, depth first in constant order.
///
/// # Errors
///
/// The intake's refusal, or Boa's error compiling it.
pub fn plan(intake: &Intake, request: host::Request) -> Result<Vec<BlockPlan>, Failure> {
    let mut context = host::context(request).map_err(|e| Failure::Threw(e.to_string()))?;
    let script = script(intake, &mut context)?;
    let block = script.codeblock(&mut context).map_err(|e| Failure::Threw(shown(e, &mut context)))?;
    let mut plans = Vec::new();
    add(&block, &mut plans);
    Ok(plans)
}

/// Adds the plan of `block` and its functions' to `plans`, giving its index.
fn add(block: &CodeBlock, plans: &mut Vec<BlockPlan>) -> usize {
    let at = plans.len();
    plans.push(BlockPlan {
        name: block.name().to_std_string_escaped(),
        bytecode: block.bytecode_bytes().to_vec(),
        instructions: block.instruction_plan(),
        handlers: block.handler_plan(),
        functions: Vec::new(),
    });
    let functions = block.functions().iter().map(|f| add(f, plans)).collect();
    plans[at].functions = functions;
    at
}
