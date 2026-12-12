// The column interpreter. A rule runs statement by statement; each statement runs by strip-mining:
//
//   while elements remain: count = take(remaining); evaluate the expression over `count` elements; advance
//
// Every expression node is evaluated over the whole strip at once (one buffer per node, one vector loop per op), so
// the strip is the predicate: exactly `count` lanes are live. A reduction or scan folds the strips into the
// left-balanced tree (rule.mjs's leftSplit): a strip is cut into runs of power-of-two length aligned to their global
// index, each run is reduced level by level (pairwise, which within an aligned power of two is exactly the tree's
// subtree), and the runs go onto a stack that merges equal sizes, like a binary counter. The stack then holds the
// subtrees given by the binary digits of the count so far, which fold from the right into the whole tree. So the
// combines happen in the same tree whatever the strips were, and floats agree at every width.

use crate::lanes::{Lanes, Ty};
use crate::nat::Nat;
use crate::ops;
use crate::rule::{Expr, IndexMap, Kind, Node, Op, Rule, Statement, StatementKind};
use crate::width::Width;
use std::collections::HashMap;

// How a run picks its strip sizes.
#[derive(Clone, Debug)]
pub enum Take {
    // The host's own: as many elements as fill a vector register, grouped by as many registers as the statement's
    // buffers keep in the level-1 data cache.
    Host,
    // Strip sizes taken in turn, cycling, each cut to what remains; every statement starts the cycle again.
    Cycle(Vec<usize>),
    // Each statement's strip sizes in full, in body order (a caller's own take function, run ahead of time).
    Listed(Vec<Vec<usize>>),
}

pub struct Run<'a> {
    rule: &'a Rule,
    width: &'a Width,
    columns: HashMap<String, Lanes>,
}

impl<'a> Run<'a> {
    pub fn new(rule: &'a Rule, width: &'a Width, inputs: HashMap<String, Lanes>) -> Run<'a> {
        Run { rule, width, columns: inputs }
    }

    // Run the statements in order. A column goes as soon as nothing after it reads it, so a run holds only the
    // columns still to be read and the outputs.
    pub fn run(mut self, take: &Take) -> Result<HashMap<String, Lanes>, String> {
        for (index, statement) in self.rule.body.iter().enumerate() {
            let column = self.statement(index, statement, take)?;
            self.columns.insert(statement.column.clone(), column);
            for done in &self.rule.done_after[index] {
                self.columns.remove(done);
            }
        }
        let mut out = HashMap::new();
        for name in &self.rule.outputs {
            if !out.contains_key(name) {
                out.insert(name.clone(), self.columns.remove(name).ok_or_else(|| format!("output {name} is never defined"))?);
            }
        }
        Ok(out)
    }

    // The strips of a statement of `n` elements: (start, count) in index order.
    fn strips(&self, index: usize, statement: &Statement, n: usize, take: &Take) -> Result<Vec<(usize, usize)>, String> {
        if let Take::Listed(lists) = take {
            let list = lists.get(index).ok_or_else(|| format!("the take lists no strips for statement {index}"))?;
            if list.contains(&0) || list.iter().sum::<usize>() != n {
                return Err(format!("statement {index}'s strips must be positive and cover its {n} elements"));
            }
            return Ok(list.iter().scan(0, |start, &count| {
                let strip = (*start, count);
                *start += count;
                Some(strip)
            }).collect());
        }
        let mut sizes: Box<dyn FnMut(usize) -> usize> = match take {
            Take::Host => {
                let w = self.width;
                let lanes = (w.vector_bytes / statement.ty.storage().bytes()).max(1);
                let buffers = statement.expression.nodes.len() + 1;
                let registers = w.l1d_bytes.map_or(1, |cache| (cache / (w.vector_bytes * buffers)).max(1));
                Box::new(move |_| lanes * registers)
            }
            Take::Listed(_) => unreachable!("handled above"),
            Take::Cycle(list) => {
                if list.is_empty() || list.contains(&0) {
                    return Err("a take policy lists strip sizes of at least one element".into());
                }
                let list = list.clone();
                let mut at = 0;
                Box::new(move |_| {
                    let size = list[at % list.len()];
                    at += 1;
                    size
                })
            }
        };
        let mut strips = Vec::new();
        let mut start = 0;
        while start < n {
            let count = sizes(n - start).min(n - start);
            strips.push((start, count));
            start += count;
        }
        Ok(strips)
    }

    fn statement(&self, index: usize, s: &Statement, take: &Take) -> Result<Lanes, String> {
        let n = self.columns.get(&s.length_of).ok_or_else(|| format!("length of unknown column {}", s.length_of))?.len();
        let strips = self.strips(index, s, n, take)?;
        match s.kind {
            StatementKind::Assign => {
                let mut out = Lanes::empty(s.ty.storage());
                for (start, count) in strips {
                    out.append(&self.eval_as(&s.expression, s.ty, start, count)?);
                }
                Ok(out)
            }
            StatementKind::Reduce(op) => {
                // A reduction over no elements is the model's pad: one zero word.
                if n == 0 {
                    return Ok(Lanes::filled(s.ty.storage(), 1, &Nat::zero()));
                }
                let mut stack = Stack::new(op, s.ty);
                for (start, count) in strips {
                    let values = self.eval_as(&s.expression, s.ty, start, count)?;
                    // Aligned power-of-two runs: each as large as both what is left of the strip and the alignment
                    // of its global start allow.
                    let mut at = 0;
                    while at < count {
                        let pos = start + at;
                        let mut size = largest_power_of_two_at_most(count - at);
                        if pos != 0 {
                            size = size.min(lowest_bit(pos));
                        }
                        stack.push(size, reduce_run(op, s.ty, values.slice(at, size)));
                        at += size;
                    }
                }
                Ok(stack.fold())
            }
            StatementKind::Scan(op) => {
                let mut out = Lanes::empty(s.ty.storage());
                let mut stack = Stack::new(op, s.ty);
                for (start, count) in strips {
                    let values = self.eval_as(&s.expression, s.ty, start, count)?;
                    for j in 0..count {
                        stack.push(1, values.slice(j, 1));
                        out.append(&stack.fold());
                    }
                }
                Ok(out)
            }
        }
    }

    // `read`: the column at the element index modulo its length (a one-element column broadcasts); an empty column
    // reads zero.
    fn read(&self, name: &str, ty: Ty, start: usize, count: usize) -> Result<Lanes, String> {
        let column = self.column(name)?;
        let len = column.len();
        Ok(if len == 0 {
            Lanes::filled(ty.storage(), count, &Nat::zero())
        } else if start + count <= len {
            column.slice(start, count)
        } else {
            column.gather(&(start..start + count).map(|i| i % len).collect::<Vec<_>>())
        })
    }

    fn column(&self, name: &str) -> Result<&Lanes, String> {
        self.columns.get(name).ok_or_else(|| format!("column {name} is read before it is defined"))
    }

    // An expression's words read as type `ty`: zero-extended when the expression's own type is narrower.
    fn eval_as(&self, e: &Expr, ty: Ty, start: usize, count: usize) -> Result<Lanes, String> {
        Ok(self.eval(e, start, count)?.extend(ty.storage()))
    }

    // The nodes in order, each over the whole strip. An operand's words are taken when the one node that reads it
    // runs, so a buffer lives only until it is read.
    fn eval(&self, e: &Expr, start: usize, count: usize) -> Result<Lanes, String> {
        let mut values: Vec<Option<Lanes>> = Vec::with_capacity(e.nodes.len());
        for node in &e.nodes {
            let value = self.node(e, node, &mut values, start, count)?;
            values.push(Some(value));
        }
        Ok(values.pop().flatten().expect("an expression has a node"))
    }

    // One node of `e`, its operands taken from `values`.
    fn node(&self, e: &Expr, node: &Node, values: &mut [Option<Lanes>], start: usize, count: usize) -> Result<Lanes, String> {
        // An operand's words.
        let mut take = |i: usize| values[i].take().expect("an operand is evaluated before its one reader");
        Ok(match &node.kind {
            Kind::Constant(v) => Lanes::filled(node.ty.storage(), count, v),
            // The element index: an unsigned 64-bit integer converted (Ops.convertWord) to the lane's type.
            Kind::Lane => {
                let index = Ty::Int { bits: u64::BITS, signed: false };
                let indices = Lanes::W64((start..start + count).map(|i| i as u64).collect());
                if node.ty == index { indices } else { ops::convert(index, node.ty, &indices) }
            }
            Kind::Read(name) => self.read(name, node.ty, start, count)?,
            Kind::ReadAt(name, map) => {
                let column = self.column(name)?;
                let len = column.len();
                // A column with no elements reads zero, as `read` does.
                if len == 0 {
                    return Ok(Lanes::filled(node.ty.storage(), count, &Nat::zero()));
                }
                let m = len as u64;
                let indices: Vec<usize> = match map {
                    IndexMap::Affine { scale, offset } => {
                        let (s, o) = (u128::from(scale.modulo(m)), u128::from(offset.modulo(m)));
                        (start..start + count).map(|i| ((s * (i as u128 % u128::from(m)) + o) % u128::from(m)) as usize).collect()
                    }
                    IndexMap::Rotate { by } => {
                        let b = by.modulo(m);
                        (start..start + count).map(|i| ((i as u64 % m + b) % m) as usize).collect()
                    }
                    IndexMap::Gather { indices } => {
                        let ty = self.rule.columns[indices];
                        ops::indices_modulo(&self.read(indices, ty, start, count)?, len)
                    }
                };
                column.gather(&indices)
            }
            Kind::Unary(op, reading, arg) => {
                let a = take(*arg).extend(reading.storage());
                match op {
                    Op::Convert => ops::convert(*reading, node.ty, &a),
                    // The bits stay; equal bit counts share a storage.
                    Op::Bitcast => a,
                    _ => ops::unary(*op, *reading, &a),
                }
            }
            Kind::Binary(op, reading, left, right) => {
                let (a, b) = (take(*left).extend(reading.storage()), take(*right).extend(reading.storage()));
                ops::binary(*op, *reading, &a, &b)
            }
            Kind::Ternary(op, reading, a, b, c) => {
                let (y, z) = (take(*b).extend(reading.storage()), take(*c).extend(reading.storage()));
                match op {
                    Op::Fma => ops::fma(*reading, &take(*a).extend(reading.storage()), &y, &z),
                    // select: b where a is not zero, else c; a may have any type.
                    _ => ops::select(&ops::nonzero(&take(*a)), &y, &z),
                }
            }
            Kind::Table(selector, candidates) => {
                let sel = take(*selector);
                let selector_ty = e.nodes[*selector].ty;
                // Each lane's candidate index: a signed selector that is negative, or any too large, picks none,
                // which gives zero.
                let (bits, signed) = selector_ty.as_int().unwrap_or((selector_ty.bits(), false));
                let choice: Vec<Option<usize>> = (0..count)
                    .map(|i| {
                        let v = sel.get(i);
                        if signed && v.bit(u64::from(bits) - 1) {
                            return None;
                        }
                        v.to_u128().and_then(|v| usize::try_from(v).ok()).filter(|&k| k < candidates.len())
                    })
                    .collect();
                // The candidates' words, each zero-extended to the widest of them.
                let mut out = Lanes::filled(node.ty.storage(), count, &Nat::zero());
                for (k, &candidate) in candidates.iter().enumerate() {
                    let picked: Vec<u8> = choice.iter().map(|c| u8::from(*c == Some(k))).collect();
                    out = ops::select(&picked, &take(candidate).extend(node.ty.storage()), &out);
                }
                out
            }
        })
    }
}

// One combine of the tree: binary(op, type), kept in the column's storage (a truth-valued op gives 0 or 1).
fn combine(op: Op, ty: Ty, left: &Lanes, right: &Lanes) -> Lanes {
    ops::binary(op, ty, left, right).extend(ty.storage())
}

fn largest_power_of_two_at_most(n: usize) -> usize {
    1 << (usize::BITS - 1 - n.leading_zeros())
}

fn lowest_bit(n: usize) -> usize {
    n & n.wrapping_neg()
}

// Reduce a run of power-of-two length level by level: element pairs (0,1), (2,3), ... then their results pairwise.
fn reduce_run(op: Op, ty: Ty, mut values: Lanes) -> Lanes {
    while values.len() > 1 {
        let (evens, odds) = values.deinterleave();
        values = combine(op, ty, &evens, &odds);
    }
    values
}

// Completed subtrees of the reduction tree, largest (leftmost) first.
struct Stack {
    op: Op,
    ty: Ty,
    runs: Vec<(usize, Lanes)>,
}

impl Stack {
    fn new(op: Op, ty: Ty) -> Stack {
        Stack { op, ty, runs: Vec::new() }
    }
    // Push the subtree over the next `size` elements, merging with equal-sized subtrees to its left.
    fn push(&mut self, mut size: usize, mut value: Lanes) {
        while let Some((top, _)) = self.runs.last() {
            if *top != size {
                break;
            }
            let (_, left) = self.runs.pop().expect("a run");
            value = combine(self.op, self.ty, &left, &value);
            size *= 2;
        }
        self.runs.push((size, value));
    }
    // The tree over everything pushed so far: the subtrees folded from the right.
    fn fold(&self) -> Lanes {
        let mut runs = self.runs.iter().rev();
        let (_, last) = runs.next().expect("a reduction of at least one element");
        runs.fold(last.clone(), |acc, (_, left)| combine(self.op, self.ty, left, &acc))
    }
}
