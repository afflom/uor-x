//! The lane rule language's data (`UorXLanes.Rule`, lanes/src/Rule.lex.tex, lanes/INTERFACE.md) as Rust values,
//! and their canonical JSON (app/host/lanes/value.mjs): a natural number as its decimal digits in a JSON string,
//! a `String` as `{"text": ...}`, a `Bool` as `true`/`false`, a constructor as `{"c": "<Module>::<Type>.<ctor>",
//! "a": [...]}` named as the lanes snapshot names it, a structure as `{"fields": {...}}`, a list as a JSON array.
//! Only the parts the lowering writes are here: kernels and the rules that run them.

use std::collections::HashMap;
use std::io::{self, Write};

use serde_json::{Value as Json, json};

/// An element type (`Rule::Ty`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Ty {
    Integer { bits: u64, signed: bool },
    Float { exponent: u64, fraction: u64 },
    Boolean,
    Address { bytes: u64 },
}

/// A value (`Rule::Value`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Value {
    Word(u128),
    Pointer { allocation: u64, offset: u64 },
    Loose(u128),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op1 {
    Not,
    Neg,
    Abs,
    Popcount,
    LeadingZeros,
    TrailingZeros,
    SwapBytes,
    ReverseBits,
    Sqrt,
    Ceil,
    Floor,
    Trunc,
    Nearest,
    Convert(Ty),
    Bitcast(Ty),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op2 {
    Add,
    Sub,
    Mul,
    Div,
    Rem,
    Min,
    Max,
    And,
    Or,
    Xor,
    Shl,
    Shr,
    Rotl,
    Rotr,
    CopySign,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Cmp,
    AddOverflows,
    SubOverflows,
    MulOverflows,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op3 {
    Fma,
    Select,
}

/// A register number in the lane's current frame.
pub type Reg = u64;
/// A block's index in its function (block 0 is the function's entry).
pub type BlockId = u64;
/// A function's index in the kernel.
pub type FunctionId = u64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operand {
    Register(Reg),
    Constant(Value),
    Lane,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Stmt {
    Unary(Reg, Op1, Ty, Operand),
    Binary(Reg, Op2, Ty, Operand, Operand),
    Ternary(Reg, Op3, Ty, Operand, Operand, Operand),
    Allocate(Reg, Operand, Operand),
    Free(Operand),
    Advance(Reg, Operand, Ty, Operand),
    Address(Reg, Operand),
    WithAddress(Reg, Operand, Operand),
    FromAddress(Reg, Operand),
    Load(Reg, Ty, Operand),
    Store(Ty, Operand, Operand),
    Copy(Operand, Operand, Operand),
    Fill(Operand, Operand, Operand),
    Compare(Reg, Ty, Operand, Operand, Operand),
    Caught(Reg),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unwind {
    Continue,
    Cleanup(BlockId),
    Terminate,
    Unreachable,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Term {
    Goto(BlockId),
    Branch(Operand, BlockId, BlockId),
    Switch(Operand, Vec<(u128, BlockId)>, BlockId),
    Call { callee: FunctionId, args: Vec<Operand>, result: Reg, next: BlockId, unwind: Unwind },
    Dispatch { selector: Operand, candidates: Vec<FunctionId>, args: Vec<Operand>, result: Reg, next: BlockId, unwind: Unwind },
    Effect { operation: String, args: Vec<Operand>, result: Reg, next: BlockId },
    Return(Operand),
    Raise(Operand),
    ResumeUnwind,
    Unreachable,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block {
    pub statements: Vec<Stmt>,
    pub terminator: Term,
}

/// A byte of memory (`Rule::Byte`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Byte {
    Plain(u8),
    Piece { allocation: u64, offset: u64, part: u64 },
    Uninit,
}

/// A read-only allocation every lane points into (`Rule::Static`).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Static {
    pub align: u64,
    pub bytes: Vec<Byte>,
}

/// A function (`Rule::Function`): its blocks, block 0 its entry, every block target an index into them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Function {
    pub blocks: Vec<Block>,
}

/// A kernel (`Rule::Kernel`): its functions, the one a lane starts in, and its statics.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Kernel {
    pub functions: Vec<Function>,
    pub entry: FunctionId,
    pub statics: Vec<Static>,
}

impl Term {
    /// Every block of its function the terminator can continue at.
    fn successors(&self) -> Vec<BlockId> {
        let cleanup = |u: &Unwind| match u {
            Unwind::Cleanup(b) => Some(*b),
            _ => None,
        };
        match self {
            Term::Goto(b) => vec![*b],
            Term::Branch(_, y, n) => vec![*y, *n],
            Term::Switch(_, arms, otherwise) => arms.iter().map(|(_, b)| *b).chain([*otherwise]).collect(),
            Term::Call { next, unwind, .. } | Term::Dispatch { next, unwind, .. } => {
                [*next].into_iter().chain(cleanup(unwind)).collect()
            }
            Term::Effect { next, .. } => vec![*next],
            Term::Return(_) | Term::Raise(_) | Term::ResumeUnwind | Term::Unreachable => vec![],
        }
    }

}

impl Stmt {
    /// The statement's operands.
    fn operands(&self) -> Vec<Operand> {
        match self {
            Stmt::Unary(_, _, _, a) | Stmt::Free(a) | Stmt::Address(_, a) | Stmt::FromAddress(_, a) | Stmt::Load(_, _, a) => {
                vec![*a]
            }
            Stmt::Binary(_, _, _, a, b)
            | Stmt::Allocate(_, a, b)
            | Stmt::Advance(_, a, _, b)
            | Stmt::WithAddress(_, a, b)
            | Stmt::Store(_, a, b) => vec![*a, *b],
            Stmt::Ternary(_, _, _, a, b, c) | Stmt::Copy(a, b, c) | Stmt::Fill(a, b, c) | Stmt::Compare(_, _, a, b, c) => {
                vec![*a, *b, *c]
            }
            Stmt::Caught(_) => vec![],
        }
    }
}

impl Term {
    /// The terminator's operands.
    fn operands(&self) -> Vec<Operand> {
        match self {
            Term::Branch(c, ..) | Term::Switch(c, ..) | Term::Return(c) | Term::Raise(c) => vec![*c],
            Term::Call { args, .. } | Term::Effect { args, .. } => args.clone(),
            Term::Dispatch { selector, args, .. } => [*selector].into_iter().chain(args.iter().copied()).collect(),
            Term::Goto(_) | Term::ResumeUnwind | Term::Unreachable => vec![],
        }
    }
}

impl Kernel {
    /// The functions entry point `index` can reach, in increasing order: a lane started with `index` calls no other.
    /// A host checking one entry point at width 1 runs the kernel with every other function emptied (no blocks), the
    /// same steps for that lane in a far smaller kernel, since each run of the reference carries the kernel; function
    /// indices are unchanged, so nothing in the kept functions is rewritten.
    ///
    /// The entry function's switch on the lane's entry index (register 0) is taken only to `index`'s arm. A function
    /// reaches the callees of the blocks its block 0 reaches, and a `dispatch` its candidates, though a candidate only
    /// if the lane can hold the candidate's pointer, a pointer to its static (`functions` gives each address-taken
    /// function's static, as `lower::Lowered::functions` does); a lane gets a pointer to a static only from a constant
    /// in a function it reaches or from a pointer stored in a static it can reach.
    pub fn reached(&self, index: u128, functions: &HashMap<FunctionId, u64>) -> Vec<FunctionId> {
        let mut reached = vec![false; self.functions.len()];
        reached[self.entry as usize] = true;
        let mut order = vec![self.entry];
        let mut live = vec![false; self.statics.len()];
        let mut scanned = 0;
        let mut pending_statics = Vec::new();
        // Dispatches' candidates, waiting on their function's static becoming live: (static, function).
        let mut waiting: Vec<(usize, FunctionId)> = Vec::new();
        let static_of = |f: FunctionId| functions[&f] as usize;
        let reach = |f: FunctionId, order: &mut Vec<FunctionId>, reached: &mut Vec<bool>| {
            let new = !std::mem::replace(&mut reached[f as usize], true);
            if new {
                order.push(f);
            }
            new
        };
        loop {
            while scanned < order.len() {
                let at = order[scanned];
                let f = &self.functions[at as usize];
                scanned += 1;
                // The blocks the function's block 0 reaches; in the entry function, through `index`'s arm alone.
                let mut seen = vec![false; f.blocks.len()];
                let mut stack = vec![0];
                while let Some(b) = stack.pop() {
                    if std::mem::replace(&mut seen[b as usize], true) {
                        continue;
                    }
                    match &f.blocks[b as usize].terminator {
                        Term::Switch(Operand::Register(0), arms, otherwise) if at == self.entry => {
                            stack.extend(arms.iter().filter(|(k, _)| *k == index).map(|(_, t)| *t));
                            stack.push(*otherwise);
                        }
                        other => stack.extend(other.successors()),
                    }
                }
                for b in f.blocks.iter().zip(&seen).filter(|(_, s)| **s).map(|(b, _)| b) {
                    let operands = b.statements.iter().flat_map(Stmt::operands).chain(b.terminator.operands());
                    for op in operands {
                        if let Operand::Constant(Value::Pointer { allocation, .. }) = op {
                            pending_statics.push(allocation as usize);
                        }
                    }
                    match &b.terminator {
                        Term::Call { callee, .. } => {
                            reach(*callee, &mut order, &mut reached);
                        }
                        Term::Dispatch { candidates, .. } => waiting.extend(candidates.iter().map(|&c| (static_of(c), c))),
                        _ => {}
                    }
                }
            }
            while let Some(st) = pending_statics.pop() {
                // An allocation past the statics is a lane's own (a mutable global, allocated by the entry function
                // from an image that is a static), not a static.
                if st >= live.len() || live[st] {
                    continue;
                }
                live[st] = true;
                for byte in &self.statics[st].bytes {
                    if let Byte::Piece { allocation, .. } = byte {
                        pending_statics.push(*allocation as usize);
                    }
                }
            }
            let mut grew = false;
            for &(st, candidate) in &waiting {
                if live[st] {
                    grew |= reach(candidate, &mut order, &mut reached);
                }
            }
            if !grew {
                break;
            }
        }
        order.sort_unstable();
        order
    }
}

/// The rule term (`Rule::Rule`), as far as the lowering builds it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Rule {
    Columns(Vec<u64>),
    Start(Kernel, Vec<u64>),
    FoldN(u64, Kernel, u64),
    Settle(u64),
    Resume(u64, u64),
    Compose(Box<Rule>, Box<Rule>),
}

// ---- canonical JSON ----

fn nat(n: impl Into<u128>) -> Json {
    Json::String(n.into().to_string())
}

fn ctor(name: &str, a: Vec<Json>) -> Json {
    json!({ "c": name, "a": a })
}

fn list<T>(items: &[T], f: impl Fn(&T) -> Json) -> Json {
    Json::Array(items.iter().map(f).collect())
}

/// The canonical JSON of a value of the rule language.
pub trait ToJson {
    fn to_json(&self) -> Json;
}

impl ToJson for Ty {
    fn to_json(&self) -> Json {
        match *self {
            Ty::Integer { bits, signed } => ctor("Rule::Ty.integer", vec![nat(bits), Json::Bool(signed)]),
            Ty::Float { exponent, fraction } => ctor("Rule::Ty.float", vec![nat(exponent), nat(fraction)]),
            Ty::Boolean => ctor("Rule::Ty.boolean", vec![]),
            Ty::Address { bytes } => ctor("Rule::Ty.address", vec![nat(bytes)]),
        }
    }
}

impl ToJson for Value {
    fn to_json(&self) -> Json {
        match *self {
            Value::Word(n) => ctor("Rule::Value.word", vec![nat(n)]),
            Value::Pointer { allocation, offset } => ctor("Rule::Value.pointer", vec![nat(allocation), nat(offset)]),
            Value::Loose(n) => ctor("Rule::Value.loose", vec![nat(n)]),
        }
    }
}

impl ToJson for Op1 {
    fn to_json(&self) -> Json {
        let plain = |n: &str| ctor(&format!("Rule::Op1.{n}"), vec![]);
        match self {
            Op1::Not => plain("not"),
            Op1::Neg => plain("neg"),
            Op1::Abs => plain("abs"),
            Op1::Popcount => plain("popcount"),
            Op1::LeadingZeros => plain("leadingZeros"),
            Op1::TrailingZeros => plain("trailingZeros"),
            Op1::SwapBytes => plain("swapBytes"),
            Op1::ReverseBits => plain("reverseBits"),
            Op1::Sqrt => plain("sqrt"),
            Op1::Ceil => plain("ceil"),
            Op1::Floor => plain("floor"),
            Op1::Trunc => plain("trunc"),
            Op1::Nearest => plain("nearest"),
            Op1::Convert(t) => ctor("Rule::Op1.convert", vec![t.to_json()]),
            Op1::Bitcast(t) => ctor("Rule::Op1.bitcast", vec![t.to_json()]),
        }
    }
}

impl ToJson for Op2 {
    fn to_json(&self) -> Json {
        let name = match self {
            Op2::Add => "add",
            Op2::Sub => "sub",
            Op2::Mul => "mul",
            Op2::Div => "div",
            Op2::Rem => "rem",
            Op2::Min => "min",
            Op2::Max => "max",
            Op2::And => "and",
            Op2::Or => "or",
            Op2::Xor => "xor",
            Op2::Shl => "shl",
            Op2::Shr => "shr",
            Op2::Rotl => "rotl",
            Op2::Rotr => "rotr",
            Op2::CopySign => "copySign",
            Op2::Eq => "eq",
            Op2::Ne => "ne",
            Op2::Lt => "lt",
            Op2::Le => "le",
            Op2::Gt => "gt",
            Op2::Ge => "ge",
            Op2::Cmp => "cmp",
            Op2::AddOverflows => "addOverflows",
            Op2::SubOverflows => "subOverflows",
            Op2::MulOverflows => "mulOverflows",
        };
        ctor(&format!("Rule::Op2.{name}"), vec![])
    }
}

impl ToJson for Op3 {
    fn to_json(&self) -> Json {
        match self {
            Op3::Fma => ctor("Rule::Op3.fma", vec![]),
            Op3::Select => ctor("Rule::Op3.select", vec![]),
        }
    }
}

impl ToJson for Operand {
    fn to_json(&self) -> Json {
        match self {
            Operand::Register(r) => ctor("Rule::Operand.register", vec![nat(*r)]),
            Operand::Constant(v) => ctor("Rule::Operand.constant", vec![v.to_json()]),
            Operand::Lane => ctor("Rule::Operand.lane", vec![]),
        }
    }
}

impl ToJson for Stmt {
    fn to_json(&self) -> Json {
        let s = |n: &str, a: Vec<Json>| ctor(&format!("Rule::Stmt.{n}"), a);
        match self {
            Stmt::Unary(d, op, t, a) => s("unary", vec![nat(*d), op.to_json(), t.to_json(), a.to_json()]),
            Stmt::Binary(d, op, t, a, b) => {
                s("binary", vec![nat(*d), op.to_json(), t.to_json(), a.to_json(), b.to_json()])
            }
            Stmt::Ternary(d, op, t, a, b, c) => {
                s("ternary", vec![nat(*d), op.to_json(), t.to_json(), a.to_json(), b.to_json(), c.to_json()])
            }
            Stmt::Allocate(d, size, align) => s("allocate", vec![nat(*d), size.to_json(), align.to_json()]),
            Stmt::Free(p) => s("free", vec![p.to_json()]),
            Stmt::Advance(d, p, t, delta) => s("advance", vec![nat(*d), p.to_json(), t.to_json(), delta.to_json()]),
            Stmt::Address(d, p) => s("address", vec![nat(*d), p.to_json()]),
            Stmt::WithAddress(d, p, a) => s("withAddress", vec![nat(*d), p.to_json(), a.to_json()]),
            Stmt::FromAddress(d, a) => s("fromAddress", vec![nat(*d), a.to_json()]),
            Stmt::Load(d, t, p) => s("load", vec![nat(*d), t.to_json(), p.to_json()]),
            Stmt::Store(t, p, v) => s("store", vec![t.to_json(), p.to_json(), v.to_json()]),
            Stmt::Copy(to, from, n) => s("copy", vec![to.to_json(), from.to_json(), n.to_json()]),
            Stmt::Fill(to, byte, n) => s("fill", vec![to.to_json(), byte.to_json(), n.to_json()]),
            Stmt::Compare(d, t, a, b, n) => s("compare", vec![nat(*d), t.to_json(), a.to_json(), b.to_json(), n.to_json()]),
            Stmt::Caught(d) => s("caught", vec![nat(*d)]),
        }
    }
}

impl ToJson for Unwind {
    fn to_json(&self) -> Json {
        match self {
            Unwind::Continue => ctor("Rule::Unwind.continue", vec![]),
            Unwind::Cleanup(b) => ctor("Rule::Unwind.cleanup", vec![nat(*b)]),
            Unwind::Terminate => ctor("Rule::Unwind.terminate", vec![]),
            Unwind::Unreachable => ctor("Rule::Unwind.unreachable", vec![]),
        }
    }
}

impl ToJson for Term {
    fn to_json(&self) -> Json {
        let t = |n: &str, a: Vec<Json>| ctor(&format!("Rule::Term.{n}"), a);
        let ops = |a: &[Operand]| list(a, ToJson::to_json);
        match self {
            Term::Goto(b) => t("goto", vec![nat(*b)]),
            Term::Branch(c, y, n) => t("branch", vec![c.to_json(), nat(*y), nat(*n)]),
            Term::Switch(v, arms, otherwise) => t(
                "switch",
                vec![
                    v.to_json(),
                    list(arms, |(value, target)| json!({ "fields": { "value": nat(*value), "target": nat(*target) } })),
                    nat(*otherwise),
                ],
            ),
            Term::Call { callee, args, result, next, unwind } => {
                t("call", vec![nat(*callee), ops(args), nat(*result), nat(*next), unwind.to_json()])
            }
            Term::Dispatch { selector, candidates, args, result, next, unwind } => t(
                "dispatch",
                vec![
                    selector.to_json(),
                    list(candidates, |c| nat(*c)),
                    ops(args),
                    nat(*result),
                    nat(*next),
                    unwind.to_json(),
                ],
            ),
            Term::Effect { operation, args, result, next } => {
                t("effect", vec![json!({ "text": operation }), ops(args), nat(*result), nat(*next)])
            }
            Term::Return(v) => t("return", vec![v.to_json()]),
            Term::Raise(v) => t("raise", vec![v.to_json()]),
            Term::ResumeUnwind => t("resumeUnwind", vec![]),
            Term::Unreachable => t("unreachable", vec![]),
        }
    }
}

impl ToJson for Byte {
    fn to_json(&self) -> Json {
        match *self {
            Byte::Plain(b) => ctor("Rule::Byte.plain", vec![nat(b)]),
            Byte::Piece { allocation, offset, part } => {
                ctor("Rule::Byte.piece", vec![nat(allocation), nat(offset), nat(part)])
            }
            Byte::Uninit => ctor("Rule::Byte.uninit", vec![]),
        }
    }
}

impl ToJson for Kernel {
    fn to_json(&self) -> Json {
        json!({ "fields": {
            "entry": nat(self.entry),
            "functions": list(&self.functions, |f| json!({ "fields": {
                "blocks": list(&f.blocks, |b| json!({ "fields": {
                    "statements": list(&b.statements, ToJson::to_json),
                    "terminator": b.terminator.to_json(),
                }})),
            }})),
            "statics": list(&self.statics, |s| json!({ "fields": {
                "align": nat(s.align),
                "bytes": list(&s.bytes, ToJson::to_json),
            }})),
        }})
    }
}

/// The tag of a function's line in [`Kernel::write_lines`] (a line's tag is the key of its one field).
pub const LINE_FUNCTION: &str = "function";
/// The tag of a static's line in [`Kernel::write_lines`].
pub const LINE_STATIC: &str = "static";
/// The tag of the root line, the last, in [`Kernel::write_lines`].
pub const LINE_ROOT: &str = "root";

impl Function {
    /// The function's canonical JSON (`Rule::Function`), written block by block.
    pub fn write_json(&self, w: &mut impl Write) -> io::Result<()> {
        w.write_all(br#"{"fields":{"blocks":["#)?;
        for (i, b) in self.blocks.iter().enumerate() {
            if i > 0 {
                w.write_all(b",")?;
            }
            w.write_all(br#"{"fields":{"statements":["#)?;
            for (j, s) in b.statements.iter().enumerate() {
                if j > 0 {
                    w.write_all(b",")?;
                }
                serde_json::to_writer(&mut *w, &s.to_json())?;
            }
            w.write_all(br#"],"terminator":"#)?;
            serde_json::to_writer(&mut *w, &b.terminator.to_json())?;
            w.write_all(b"}}")?;
        }
        w.write_all(b"]}}")
    }
}

impl Static {
    /// The static's canonical JSON (`Rule::Static`).
    pub fn write_json(&self, w: &mut impl Write) -> io::Result<()> {
        w.write_all(br#"{"fields":{"align":"#)?;
        serde_json::to_writer(&mut *w, &nat(self.align))?;
        w.write_all(br#","bytes":"#)?;
        serde_json::to_writer(&mut *w, &list(&self.bytes, ToJson::to_json))?;
        w.write_all(b"}}")
    }
}

/// One line of [`Kernel::write_lines`]: `{"<tag>":<value>}` and a newline. Compact JSON holds no newline (one in a
/// string is escaped), so a line is exactly one value.
fn write_line<W: Write>(w: &mut W, tag: &str, value: impl FnOnce(&mut W) -> io::Result<()>) -> io::Result<()> {
    w.write_all(b"{")?;
    serde_json::to_writer(&mut *w, tag)?;
    w.write_all(b":")?;
    value(&mut *w)?;
    w.write_all(b"}\n")
}

impl Kernel {
    /// The kernel's canonical JSON (the bytes `serde_json::to_writer(w, &self.to_json())` writes), written block by
    /// block and static by static, so a package's kernel is never held as one JSON tree.
    pub fn write_json(&self, w: &mut impl Write) -> io::Result<()> {
        w.write_all(br#"{"fields":{"entry":"#)?;
        serde_json::to_writer(&mut *w, &nat(self.entry))?;
        w.write_all(br#","functions":["#)?;
        for (k, f) in self.functions.iter().enumerate() {
            if k > 0 {
                w.write_all(b",")?;
            }
            f.write_json(w)?;
        }
        w.write_all(br#"],"statics":["#)?;
        for (i, s) in self.statics.iter().enumerate() {
            if i > 0 {
                w.write_all(b",")?;
            }
            s.write_json(w)?;
        }
        w.write_all(b"]}}")
    }

    /// The kernel as lines (newline-delimited JSON), the form a host stores as a graph of κ objects
    /// (app/host/lanes/kernel-store.mjs) without ever holding the kernel as one value: each function in table order as
    /// `{"function": <Rule::Function>}`, then each static in table order as `{"static": <Rule::Static>}`, each value
    /// in canonical JSON, then `{"root": <root with "entry" added>}`, the kernel's entry function as a natural
    /// number's canonical JSON beside what the caller gives in `root` (an object).
    pub fn write_lines(&self, w: &mut impl Write, root: &serde_json::Map<String, Json>) -> io::Result<()> {
        for f in &self.functions {
            write_line(w, LINE_FUNCTION, |w| f.write_json(w))?;
        }
        for s in &self.statics {
            write_line(w, LINE_STATIC, |w| s.write_json(w))?;
        }
        let mut root = root.clone();
        root.insert("entry".into(), nat(self.entry));
        write_line(w, LINE_ROOT, |w| serde_json::to_writer(&mut *w, &root).map_err(io::Error::from))
    }
}

impl Rule {
    /// The rule's canonical JSON (the bytes `serde_json::to_writer(w, &self.to_json())` writes), its kernels written
    /// by [`Kernel::write_json`].
    pub fn write_json(&self, w: &mut impl Write) -> io::Result<()> {
        let (name, before, kernel, after): (&str, Vec<Json>, Option<&Kernel>, Vec<Json>) = match self {
            Rule::Start(k, args) => ("start", vec![], Some(k), vec![list(args, |x| nat(*x))]),
            Rule::FoldN(count, k, source) => ("foldN", vec![nat(*count)], Some(k), vec![nat(*source)]),
            Rule::Compose(inner, outer) => {
                w.write_all(br#"{"a":["#)?;
                inner.write_json(w)?;
                w.write_all(b",")?;
                outer.write_json(w)?;
                w.write_all(br#"],"c":"Rule::Rule.compose"}"#)?;
                return Ok(());
            }
            other => return serde_json::to_writer(&mut *w, &other.to_json()).map_err(io::Error::from),
        };
        w.write_all(br#"{"a":["#)?;
        for a in &before {
            serde_json::to_writer(&mut *w, a)?;
            w.write_all(b",")?;
        }
        if let Some(k) = kernel {
            k.write_json(w)?;
        }
        for a in &after {
            w.write_all(b",")?;
            serde_json::to_writer(&mut *w, a)?;
        }
        w.write_all(br#"],"c":"#)?;
        serde_json::to_writer(&mut *w, &format!("Rule::Rule.{name}"))?;
        w.write_all(b"}")
    }
}

impl ToJson for Rule {
    fn to_json(&self) -> Json {
        let r = |n: &str, a: Vec<Json>| ctor(&format!("Rule::Rule.{n}"), a);
        let nats = |xs: &[u64]| list(xs, |x| nat(*x));
        match self {
            Rule::Columns(at) => r("columns", vec![nats(at)]),
            Rule::Start(k, args) => r("start", vec![k.to_json(), nats(args)]),
            Rule::FoldN(count, k, source) => r("foldN", vec![nat(*count), k.to_json(), nat(*source)]),
            Rule::Settle(source) => r("settle", vec![nat(*source)]),
            Rule::Resume(source, replies) => r("resume", vec![nat(*source), nat(*replies)]),
            Rule::Compose(inner, outer) => r("compose", vec![inner.to_json(), outer.to_json()]),
        }
    }
}
