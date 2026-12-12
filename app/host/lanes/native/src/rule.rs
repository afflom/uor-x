// A rule as decoded from rule.mjs's ruleBytes, with every expression's type worked out once (the same typing as
// rule.mjs's typeOf). The op vocabulary is the rule language's own (lanes/src/Rule.lex.tex), and the meaning of every
// (op, type) pair is lanes/src/Ops.lex.tex. Shapes:
//   type       {integer: {bits, signed}} | {float: {exponent, fraction}} | {boolean: {}}
//   expression {constant: {type, value}} | {lane: {type}} | {read: {column}} | {readAt: {column, map}}
//            | {unary: {op, type, arg, target?}} | {binary: {op, type, left, right}}
//            | {ternary: {op: fma | select, type, a, b, c}} | {table: {selector, candidates}}
//   statement  {assign|reduce|scan: {column, op?, type, length: {of}, expression}}
//   rule       {inputs: [{column, type}], outputs: [column], body: [statement]}
// A word has no type: an operand may be narrower than the type an op reads it as (its bits zero-extended).

use crate::json::{Integer, Json};
use crate::lanes::Ty;
use crate::nat::Nat;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    // Op1
    Not, Neg, Abs, Popcount, LeadingZeros, TrailingZeros, SwapBytes, ReverseBits, Succ, Pred, Sqrt, Ceil, Floor, Trunc,
    Nearest,
    Convert, Bitcast,
    // Op2
    Add, Sub, Mul, Div, Rem, Min, Max, And, Or, Xor, Shl, Shr, Rotl, Rotr, CopySign, Pow,
    Eq, Ne, Lt, Le, Gt, Ge, Cmp, AddOverflows, SubOverflows, MulOverflows,
    // Op3
    Fma, Select,
}

// Each op by its constructor name in the rule language.
const OP1: &[(&str, Op)] = &[
    ("not", Op::Not), ("neg", Op::Neg), ("abs", Op::Abs), ("popcount", Op::Popcount),
    ("leadingZeros", Op::LeadingZeros), ("trailingZeros", Op::TrailingZeros), ("swapBytes", Op::SwapBytes),
    ("reverseBits", Op::ReverseBits), ("succ", Op::Succ), ("pred", Op::Pred), ("sqrt", Op::Sqrt), ("ceil", Op::Ceil), ("floor", Op::Floor), ("trunc", Op::Trunc),
    ("nearest", Op::Nearest), ("convert", Op::Convert), ("bitcast", Op::Bitcast),
];
const OP2: &[(&str, Op)] = &[
    ("add", Op::Add), ("sub", Op::Sub), ("mul", Op::Mul), ("div", Op::Div), ("rem", Op::Rem), ("min", Op::Min),
    ("max", Op::Max), ("and", Op::And), ("or", Op::Or), ("xor", Op::Xor), ("shl", Op::Shl), ("shr", Op::Shr),
    ("rotl", Op::Rotl), ("rotr", Op::Rotr), ("copySign", Op::CopySign), ("pow", Op::Pow), ("eq", Op::Eq), ("ne", Op::Ne), ("lt", Op::Lt),
    ("le", Op::Le), ("gt", Op::Gt), ("ge", Op::Ge), ("cmp", Op::Cmp), ("addOverflows", Op::AddOverflows),
    ("subOverflows", Op::SubOverflows), ("mulOverflows", Op::MulOverflows),
];
const OP3: &[(&str, Op)] = &[("fma", Op::Fma), ("select", Op::Select)];

fn named(table: &[(&str, Op)], name: &str, what: &str) -> Result<Op, String> {
    table.iter().find(|(n, _)| *n == name).map(|(_, op)| *op).ok_or_else(|| format!("no {what} {name:?}"))
}

impl Op {
    // Op2s whose result is a truth (0 or 1), so a boolean.
    pub fn truth(&self) -> bool {
        matches!(self, Op::Eq | Op::Ne | Op::Lt | Op::Le | Op::Gt | Op::Ge | Op::AddOverflows | Op::SubOverflows | Op::MulOverflows)
    }
    // Ops that read a float's bits as an unsigned integer of its width (Ops.lex.tex floatUnary / floatBinary).
    pub fn on_float_bits(&self) -> bool {
        matches!(
            self,
            Op::Not | Op::Popcount | Op::LeadingZeros | Op::TrailingZeros | Op::SwapBytes | Op::ReverseBits | Op::Succ | Op::Pred | Op::Pow | Op::And | Op::Or | Op::Xor | Op::Shl | Op::Shr | Op::Rotl | Op::Rotr
        )
    }
}

// An index map for readAt: the element at (scale * i + offset), (i + by), or the index another column holds, each
// modulo the column's length.
#[derive(Clone, Debug)]
pub enum IndexMap {
    Affine { scale: Integer, offset: Integer },
    Rotate { by: Integer },
    // The index is the word the `indices` column holds at the element index (read as `read` reads it).
    Gather { indices: String },
}

// An expression as a list of nodes in evaluation order: every operand comes before the node that reads it, and a
// node names its operands by their index in the list. The last node is the expression's value. Kept flat (as
// rule.mjs's expressionNodes), so an expression may nest to any depth without anything here recursing on it.
#[derive(Clone, Debug)]
pub struct Expr {
    pub nodes: Vec<Node>,
}

#[derive(Clone, Debug)]
pub struct Node {
    // The type of the words this node gives.
    pub ty: Ty,
    pub kind: Kind,
}

// A node; an operand is the index of an earlier node.
#[derive(Clone, Debug)]
pub enum Kind {
    Constant(Nat),
    Lane,
    Read(String),
    ReadAt(String, IndexMap),
    // op, the type the operand is read as, the operand; a conversion's target is the node's own type.
    Unary(Op, Ty, usize),
    Binary(Op, Ty, usize, usize),
    Ternary(Op, Ty, usize, usize, usize),
    Table(usize, Vec<usize>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StatementKind {
    Assign,
    Reduce(Op),
    Scan(Op),
}

#[derive(Clone, Debug)]
pub struct Statement {
    pub kind: StatementKind,
    pub column: String,
    pub ty: Ty,
    pub length_of: String,
    pub expression: Expr,
}

#[derive(Clone, Debug)]
pub struct Rule {
    pub inputs: Vec<(String, Ty)>,
    pub outputs: Vec<String>,
    pub body: Vec<Statement>,
    // Every column's type: the inputs', then each statement's.
    pub columns: HashMap<String, Ty>,
    // For each statement, the columns nothing after it reads and no output names: a run lets them go once that
    // statement has run, so it holds only the columns still to be read.
    pub done_after: Vec<Vec<String>>,
}

impl Statement {
    // The columns this statement reads: its length's, and every column its expression reads or gathers by.
    fn reads(&self) -> impl Iterator<Item = &str> {
        let expression = self.expression.nodes.iter().flat_map(|node| match &node.kind {
            Kind::Read(column) | Kind::ReadAt(column, IndexMap::Affine { .. } | IndexMap::Rotate { .. }) => vec![column.as_str()],
            Kind::ReadAt(column, IndexMap::Gather { indices }) => vec![column.as_str(), indices.as_str()],
            _ => Vec::new(),
        });
        std::iter::once(self.length_of.as_str()).chain(expression)
    }
}

// Each statement's done columns (Rule::done_after): a column is done after the last statement that reads it, or
// after the statement that makes it when none does. An input nothing reads is done after the first statement.
fn done_after(inputs: &[(String, Ty)], body: &[Statement], outputs: &[String]) -> Vec<Vec<String>> {
    let mut last: HashMap<&str, usize> = HashMap::new();
    let first = 0;
    for (column, _) in inputs {
        last.insert(column, first);
    }
    for (index, statement) in body.iter().enumerate() {
        last.insert(&statement.column, index);
        for column in statement.reads() {
            last.insert(column, index);
        }
    }
    let kept: HashSet<&str> = outputs.iter().map(String::as_str).collect();
    let mut done = vec![Vec::new(); body.len()];
    for (column, index) in last {
        if !kept.contains(column)
            && let Some(list) = done.get_mut(index)
        {
            list.push(column.to_string());
        }
    }
    done
}

pub fn decode_type(json: &Json) -> Result<Ty, String> {
    let (kind, body) = json.tagged()?;
    let ty = match kind {
        "integer" => {
            let bits = body.field("bits")?.integer()?.to_u32("an integer's bits")?;
            if bits == 0 {
                return Err("an integer type has at least one bit".into());
            }
            Ty::Int { bits, signed: body.field("signed")?.as_bool()? }
        }
        "float" => {
            let exponent = body.field("exponent")?.integer()?.to_u32("a float's exponent bits")?;
            let fraction = body.field("fraction")?.integer()?.to_u32("a float's fraction bits")?;
            Ty::Float { exponent, fraction }
        }
        "boolean" => Ty::Boolean,
        _ => return Err(format!("unknown type {kind:?}")),
    };
    Ok(ty)
}

// An operand of type `t` may be read as `reading` when it has no more bits.
fn fits(t: Ty, reading: Ty, what: &str) -> Result<(), String> {
    if t.bits() > reading.bits() {
        return Err(format!("{what} is {}, wider than {}", t.key(), reading.key()));
    }
    Ok(())
}

impl Rule {
    pub fn decode(json: &Json) -> Result<Rule, String> {
        let mut columns = HashMap::new();
        let mut inputs = Vec::new();
        for input in json.field("inputs")?.as_array()? {
            let column = input.field("column")?.as_str()?.to_string();
            let ty = decode_type(input.field("type")?)?;
            if columns.insert(column.clone(), ty).is_some() {
                return Err(format!("input {column} is named twice"));
            }
            inputs.push((column, ty));
        }
        let mut body = Vec::new();
        for statement in json.field("body")?.as_array()? {
            let (kind, s) = statement.tagged()?;
            let kind = match kind {
                "assign" => StatementKind::Assign,
                "reduce" => StatementKind::Reduce(named(OP2, s.field("op")?.as_str()?, "Op2")?),
                "scan" => StatementKind::Scan(named(OP2, s.field("op")?.as_str()?, "Op2")?),
                _ => return Err(format!("the native backend does not run {kind} statements")),
            };
            let column = s.field("column")?.as_str()?.to_string();
            let ty = decode_type(s.field("type")?)?;
            let length_of = s.field("length")?.field("of")?.as_str()?.to_string();
            if !columns.contains_key(&length_of) {
                return Err(format!("length of unknown column {length_of}"));
            }
            let expression = decode_expr(s.field("expression")?, &columns)?;
            fits(expression.ty(), ty, &format!("the expression of {column}"))?;
            if columns.insert(column.clone(), ty).is_some() {
                return Err(format!("column {column} is defined twice"));
            }
            body.push(Statement { kind, column, ty, length_of, expression });
        }
        let outputs = json.field("outputs")?.as_array()?.iter().map(|o| o.as_str().map(str::to_string)).collect::<Result<Vec<_>, _>>()?;
        for out in &outputs {
            if !columns.contains_key(out) {
                return Err(format!("output {out} is never defined"));
            }
        }
        let done_after = done_after(&inputs, &body, &outputs);
        Ok(Rule { inputs, outputs, body, columns, done_after })
    }
}

// The operands of an expression, in the order its node names them.
fn operands<'a>(kind: &str, e: &'a Json) -> Result<Vec<&'a Json>, String> {
    Ok(match kind {
        "unary" => vec![e.field("arg")?],
        "binary" => vec![e.field("left")?, e.field("right")?],
        "ternary" => vec![e.field("a")?, e.field("b")?, e.field("c")?],
        "table" => std::iter::once(e.field("selector")).chain(e.field("candidates")?.as_array()?.iter().map(Ok)).collect::<Result<_, String>>()?,
        _ => Vec::new(),
    })
}

// The walk's work: an expression still to visit, or one whose `count` operands are in the list, to be made a node.
enum Step<'a> {
    Visit(&'a Json),
    Make(&'a str, &'a Json, usize),
}

// An expression's nodes, operands first, walked with a stack of its own.
fn decode_expr(json: &Json, columns: &HashMap<String, Ty>) -> Result<Expr, String> {
    let mut nodes: Vec<Node> = Vec::new();
    // The node index of each operand made so far and not yet read.
    let mut made: Vec<usize> = Vec::new();
    let mut steps = vec![Step::Visit(json)];
    while let Some(step) = steps.pop() {
        let node = match step {
            Step::Visit(json) => {
                let (kind, e) = json.tagged()?;
                let parts = operands(kind, e)?;
                if parts.is_empty() {
                    leaf(kind, e, columns)?
                } else {
                    steps.push(Step::Make(kind, e, parts.len()));
                    steps.extend(parts.into_iter().rev().map(Step::Visit));
                    continue;
                }
            }
            Step::Make(kind, e, count) => {
                let parts = made.split_off(made.len() - count);
                inner(kind, e, &parts, &nodes)?
            }
        };
        made.push(nodes.len());
        nodes.push(node);
    }
    Ok(Expr { nodes })
}

// A node with no operands.
fn leaf(kind: &str, e: &Json, columns: &HashMap<String, Ty>) -> Result<Node, String> {
    let column_type = |name: &str| columns.get(name).copied().ok_or_else(|| format!("unknown column {name}"));
    Ok(match kind {
        "constant" => {
            let ty = decode_type(e.field("type")?)?;
            let value = e.field("value")?.integer()?;
            // The element's bits; a negative value is read as two's complement.
            let bits = u64::from(ty.bits());
            let magnitude = value.magnitude.low_bits(bits);
            let v = if value.negative && !magnitude.is_zero() { Nat::power_of_two(bits).sub(&magnitude) } else { magnitude };
            Node { ty, kind: Kind::Constant(v) }
        }
        "lane" => Node { ty: decode_type(e.field("type")?)?, kind: Kind::Lane },
        "read" => {
            let column = e.field("column")?.as_str()?.to_string();
            Node { ty: column_type(&column)?, kind: Kind::Read(column) }
        }
        "readAt" => {
            let column = e.field("column")?.as_str()?.to_string();
            let (map_kind, m) = e.field("map")?.tagged()?;
            let map = match map_kind {
                "affine" => IndexMap::Affine { scale: m.field("scale")?.integer()?, offset: m.field("offset")?.integer()? },
                "rotate" => IndexMap::Rotate { by: m.field("by")?.integer()? },
                "gather" => {
                    let indices = m.field("column")?.as_str()?.to_string();
                    column_type(&indices)?;
                    IndexMap::Gather { indices }
                }
                _ => return Err(format!("unknown index map {map_kind:?}")),
            };
            Node { ty: column_type(&column)?, kind: Kind::ReadAt(column, map) }
        }
        _ => return Err(format!("unknown expression {kind:?}")),
    })
}

// A node over operands already made: `parts` are their indices in `nodes`, in the order `operands` gives them.
fn inner(kind: &str, e: &Json, parts: &[usize], nodes: &[Node]) -> Result<Node, String> {
    let ty_of = |i: usize| nodes[parts[i]].ty;
    Ok(match kind {
        "unary" => {
            let op = named(OP1, e.field("op")?.as_str()?, "Op1")?;
            let reading = decode_type(e.field("type")?)?;
            fits(ty_of(0), reading, "the operand")?;
            let ty = match op {
                Op::Convert | Op::Bitcast => {
                    let target = decode_type(e.field("target")?)?;
                    if op == Op::Bitcast && target.bits() != reading.bits() {
                        return Err(format!("bitcast from {} to {} changes the width", reading.key(), target.key()));
                    }
                    target
                }
                _ => reading,
            };
            Node { ty, kind: Kind::Unary(op, reading, parts[0]) }
        }
        "binary" => {
            let op = named(OP2, e.field("op")?.as_str()?, "Op2")?;
            let reading = decode_type(e.field("type")?)?;
            fits(ty_of(0), reading, "the left operand")?;
            fits(ty_of(1), reading, "the right operand")?;
            let ty = if op.truth() { Ty::Boolean } else { reading };
            Node { ty, kind: Kind::Binary(op, reading, parts[0], parts[1]) }
        }
        "ternary" => {
            let op = named(OP3, e.field("op")?.as_str()?, "Op3")?;
            let reading = decode_type(e.field("type")?)?;
            // select's first operand is a condition of any type (not zero); fma reads all three.
            if op == Op::Fma {
                fits(ty_of(0), reading, "the first operand")?;
            }
            fits(ty_of(1), reading, "the second operand")?;
            fits(ty_of(2), reading, "the third operand")?;
            Node { ty: reading, kind: Kind::Ternary(op, reading, parts[0], parts[1], parts[2]) }
        }
        _ => {
            let (selector, candidates) = parts.split_first().expect("a table's selector");
            // As wide as the widest candidate's word (the first of equal widths).
            let ty = candidates
                .iter()
                .map(|&c| nodes[c].ty)
                .reduce(|wide, t| if t.bits() > wide.bits() { t } else { wide })
                .ok_or("a table has at least one candidate")?;
            Node { ty, kind: Kind::Table(*selector, candidates.to_vec()) }
        }
    })
}

impl Expr {
    // The type of the expression's value, its last node's.
    pub fn ty(&self) -> Ty {
        self.nodes.last().expect("an expression has a node").ty
    }
}
